"""Immutable run traces: data/runs/<run_id>/{meta.json, *.jsonl, metrics.json}.

Run ids are server-generated UUIDs; nothing here accepts a path from a client.
Trace files are append-only while the run executes and are made read-only
when the run is finalised.
"""

from __future__ import annotations

import json
import os
import re
import stat
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional

TRACE_FILES = ("inputs.jsonl", "outputs.jsonl", "states.jsonl", "events.jsonl", "checkpoints.jsonl")
RUN_ID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
SCHEMA_VERSION = 1


class TraceWriteError(Exception):
    pass


class TraceNotFound(Exception):
    pass


def run_dir_for(runs_root: Path, run_id: str) -> Path:
    if not RUN_ID_RE.match(run_id):
        raise TraceNotFound(f"invalid run id {run_id!r}")
    path = (runs_root / run_id).resolve()
    if path.parent != runs_root.resolve():
        raise TraceNotFound("invalid run path")
    return path


def _dumps(obj: Any) -> str:
    return json.dumps(obj, separators=(",", ":"), sort_keys=True)


def write_json_atomic(path: Path, obj: Any) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    if path.exists():
        os.chmod(path, stat.S_IRUSR | stat.S_IWUSR)
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, indent=2, sort_keys=True)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)


class TraceRecorder:
    def __init__(self, runs_root: Path, run_id: str):
        self.run_id = run_id
        self.dir = run_dir_for(runs_root, run_id)
        try:
            self.dir.mkdir(parents=True, exist_ok=False)  # never reuse a run directory
            self._files = {name: open(self.dir / name, "x", encoding="utf-8") for name in TRACE_FILES}
        except OSError as exc:
            raise TraceWriteError(f"cannot create trace for {run_id}: {exc}") from exc
        self.event_count = 0
        self.closed = False

    def _append(self, name: str, record: Dict[str, Any]) -> None:
        try:
            self._files[name].write(_dumps(record) + "\n")
        except (OSError, ValueError) as exc:
            raise TraceWriteError(f"failed writing {name}: {exc}") from exc

    def write_meta(self, meta: Dict[str, Any]) -> None:
        try:
            write_json_atomic(self.dir / "meta.json", meta)
        except OSError as exc:
            raise TraceWriteError(f"failed writing meta.json: {exc}") from exc

    def input(self, record: Dict[str, Any]) -> None:
        self._append("inputs.jsonl", record)

    def output(self, record: Dict[str, Any]) -> None:
        self._append("outputs.jsonl", record)

    def state(self, record: Dict[str, Any]) -> None:
        self._append("states.jsonl", record)

    def event(self, record: Dict[str, Any]) -> None:
        self.event_count += 1
        self._append("events.jsonl", record)

    def checkpoint(self, record: Dict[str, Any]) -> None:
        self._append("checkpoints.jsonl", record)

    def flush(self) -> None:
        try:
            for fh in self._files.values():
                fh.flush()
        except OSError as exc:
            raise TraceWriteError(f"flush failed: {exc}") from exc

    def finalize(self, meta: Dict[str, Any], metrics: Optional[Dict[str, Any]]) -> None:
        """Close files, write metrics + final meta, then make everything read-only."""
        if self.closed:
            return
        self.closed = True
        errors = []
        for fh in self._files.values():
            try:
                fh.flush()
                os.fsync(fh.fileno())
                fh.close()
            except OSError as exc:
                errors.append(str(exc))
        if metrics is not None:
            try:
                write_json_atomic(self.dir / "metrics.json", metrics)
            except OSError as exc:
                errors.append(str(exc))
        try:
            write_json_atomic(self.dir / "meta.json", meta)
        except OSError as exc:
            errors.append(str(exc))
        for p in self.dir.iterdir():
            try:
                os.chmod(p, stat.S_IRUSR | stat.S_IRGRP)
            except OSError:
                pass
        if errors:
            raise TraceWriteError("; ".join(errors))

    def abort(self) -> None:
        for fh in self._files.values():
            try:
                fh.close()
            except OSError:
                pass
        self.closed = True


class TraceReader:
    def __init__(self, runs_root: Path, run_id: str):
        self.run_id = run_id
        self.dir = run_dir_for(runs_root, run_id)
        if not (self.dir / "meta.json").exists():
            raise TraceNotFound(f"run {run_id} has no trace")

    def meta(self) -> Dict[str, Any]:
        return json.loads((self.dir / "meta.json").read_text(encoding="utf-8"))

    def metrics(self) -> Optional[Dict[str, Any]]:
        p = self.dir / "metrics.json"
        return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None

    def iter(self, name: str) -> Iterator[Dict[str, Any]]:
        if name not in TRACE_FILES:
            raise TraceNotFound(name)
        p = self.dir / name
        if not p.exists():
            return
        with open(p, "r", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    yield json.loads(line)
                except json.JSONDecodeError:
                    # a torn final line from an interrupted run; stop here
                    return

    def all(self, name: str) -> List[Dict[str, Any]]:
        return list(self.iter(name))

    def by_tick(self, name: str, from_tick: int, to_tick: int) -> List[Dict[str, Any]]:
        return [r for r in self.iter(name) if from_tick <= r["tick"] <= to_tick]

    def completeness(self) -> Dict[str, Any]:
        """Trace completeness: aligned inputs/outputs/states and a run_ended event."""
        inputs = self.all("inputs.jsonl")
        outputs = self.all("outputs.jsonl")
        states = self.all("states.jsonl")
        events = self.all("events.jsonl")
        meta = self.meta()
        problems = []
        if len(inputs) != len(outputs):
            problems.append(f"{len(inputs)} inputs vs {len(outputs)} outputs")
        ok_outputs = [o for o in outputs if o.get("transport_status") == "OK"]
        if len(states) != len(ok_outputs):
            problems.append(f"{len(states)} states vs {len(ok_outputs)} accepted outputs")
        for a, b in zip(inputs, outputs):
            if a["tick"] != b["tick"] or a["request_id"] != b["request_id"]:
                problems.append(f"input/output mismatch at tick {a['tick']}")
                break
        ticks = [r["tick"] for r in inputs]
        if ticks and ticks != list(range(ticks[0], ticks[0] + len(ticks))):
            problems.append("input ticks are not contiguous")
        ids = [e["event_id"] for e in events]
        if ids != list(range(1, len(ids) + 1)):
            problems.append("event ids are not a contiguous sequence")
        if not any(e["type"] == "run_ended" for e in events):
            problems.append("no run_ended event")
        if not meta.get("trace_complete", False):
            problems.append("meta marks the trace incomplete")
        return {"complete": not problems, "problems": problems, "ticks": len(inputs), "events": len(events)}
