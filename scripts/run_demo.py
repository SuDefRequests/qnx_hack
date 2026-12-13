#!/usr/bin/env python3
"""Drive the AION demo workflow through the REST API.

    compile -> runtime status -> nominal run -> fault run -> causal chain
    -> replay -> counterfactual fork -> comparison

Uses only the public API (no direct file or database access) and the Python
standard library. Start the backend first:

    cd backend && .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000

Then:

    python3 scripts/run_demo.py                 # SIMULATED (labelled as such)
    python3 scripts/run_demo.py --mode LIVE_QNX # needs a built, deployed, connected guest

LIVE_QNX never falls back to the Python reference: if the guest is not
connected or its hash differs, the backend returns 503 and this script stops.
"""

from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, Optional

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_SPEC = ROOT / "compiler" / "specifications" / "warehouse_bot.yaml"


class ApiError(RuntimeError):
    pass


def call(base: str, method: str, path: str, body: Optional[Dict[str, Any]] = None, timeout: float = 120.0) -> Any:
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(base.rstrip("/") + path, data=data, method=method)
    req.add_header("Accept", "application/json")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        try:
            err = json.loads(exc.read().decode("utf-8")).get("error", {})
        except Exception:  # noqa: BLE001 - body may not be JSON
            err = {}
        raise ApiError(f"{method} {path} -> {exc.code} {err.get('code', '')}: {err.get('message', exc.reason)}") from None
    except urllib.error.URLError as exc:
        raise ApiError(f"cannot reach {base}: {exc.reason}") from None


def section(title: str) -> None:
    print(f"\n== {title} ==")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--api", default="http://127.0.0.1:8000", help="backend base URL (default: %(default)s)")
    ap.add_argument("--mode", choices=["SIMULATED", "LIVE_QNX"], default="SIMULATED")
    ap.add_argument("--spec", type=Path, default=DEFAULT_SPEC, help="machine YAML to compile")
    ap.add_argument("--scenario", default="E02", choices=["E02", "E03", "E04", "E05"], help="fault preset")
    ap.add_argument("--fork-end", type=int, default=230, help="end tick of the shortened fault in the fork")
    args = ap.parse_args()
    api = args.api

    try:
        section("Health")
        print(call(api, "GET", "/health"))

        section("Compile")
        out = call(api, "POST", "/compile", {"yaml": args.spec.read_text(encoding="utf-8")})
        if not out.get("ok", True) or out.get("status") == "failed":
            print(json.dumps(out.get("diagnostics", out), indent=2))
            return 1
        spec_hash = out.get("spec_hash") or out.get("specHash")
        print(f"spec_hash={spec_hash}")
        print("artifacts:", ", ".join(sorted((out.get("artifacts") or {}).keys())) or "(see /compile/artifacts)")

        section("Runtime")
        rt = call(api, "GET", "/runtime/status")
        print(f"connected={rt.get('connected')} pipeline={rt.get('pipeline')} "
              f"live_execution_available={rt.get('live_execution_available')} "
              f"hash_match={rt.get('hash_match')}")
        if args.mode == "LIVE_QNX" and not rt.get("live_execution_available"):
            print("LIVE_QNX requested but the guest is not ready. Build, deploy and connect first:")
            print("  POST /runtime/build {kind: qnx} -> POST /runtime/deploy {action: deploy|start} -> POST /runtime/connect")
            return 2

        section("Nominal run (E01)")
        nominal = call(api, "POST", "/runs", {"scenario": "E01", "mode": args.mode, "wait": True})
        nm = call(api, "GET", f"/runs/{nominal['run_id']}/metrics")["metrics"]
        print(f"run={nominal['run_id']} goalReached={nm['goalReached']} durationMs={nm['durationMs']} "
              f"evalSource={nm['evalSource']}")

        section(f"Fault run ({args.scenario})")
        fault = call(api, "POST", "/runs", {"scenario": args.scenario, "mode": args.mode, "wait": True})
        rid = fault["run_id"]
        fm = call(api, "GET", f"/runs/{rid}/metrics")["metrics"]
        print(f"run={rid} injection={fm['injectionTick']} firstRevocation={fm['firstRevocationTick']} "
              f"detectionDelayMs={fm['detectionDelayMs']} plantStopMs={fm['plantStopMs']} "
              f"policyViolations={fm['policyViolations']}")

        section("Causal chain")
        cg = call(api, "GET", f"/runs/{rid}/causal-graph")
        print(cg.get("summary"))
        for step in cg.get("chain", []):
            print("  ->", step.get("type"), step.get("node") or "", f"@{step.get('tick')}")

        section("Replay")
        rep = call(api, "POST", f"/runs/{rid}/replay", {"wait": True})
        r = rep.get("replay") or {}
        print(f"replay_run={rep['run_id']} status={r.get('status')} "
              f"matching={r.get('matching_ticks')}/{r.get('total_ticks')}")

        section(f"Fork (fault ends at tick {args.fork_end})")
        fk = call(api, "POST", f"/runs/{rid}/fork",
                  {"patch": {"op": "modify", "end_tick": args.fork_end}, "wait": True})
        print(f"experiment={fk['experiment_id']} fork_run={fk['run_id']} status={fk.get('status')}")

        section("Comparison")
        cmp_ = call(api, "GET", f"/experiments/{fk['experiment_id']}/compare")
        print(f"divergence_tick={cmp_.get('divergence_tick')} mode={cmp_.get('mode')}")
        for finding in cmp_.get("findings", []):
            print("  -", finding if isinstance(finding, str) else finding.get("text", finding))
    except ApiError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1

    if args.mode == "SIMULATED":
        print("\nAll results above are SIMULATED (host Python reference evaluator), not QNX measurements.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
