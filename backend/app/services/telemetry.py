"""Observation-only telemetry fan-out for WS /telemetry.

* monotonically increasing ``seq`` across all messages;
* a bounded replay buffer so a reconnecting client can resynchronise with
  ``?since_seq=N`` (or is told to refetch over REST when it fell too far behind);
* thread-safe ``publish`` (the run worker thread calls it).

Every message is marked ``"live": true``; historical inspection uses REST and
never receives these messages.
"""

from __future__ import annotations

import asyncio
import threading
import time
from collections import deque
from typing import Any, Deque, Dict, List, Optional, Set

BUFFER_SIZE = 5000
QUEUE_SIZE = 2000


class TelemetryHub:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._seq = 0
        self._buffer: Deque[Dict[str, Any]] = deque(maxlen=BUFFER_SIZE)
        self._subscribers: Set[asyncio.Queue] = set()
        self._loop: Optional[asyncio.AbstractEventLoop] = None

    def bind_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    @property
    def seq(self) -> int:
        return self._seq

    def publish(self, msg_type: str, payload: Dict[str, Any], run_id: Optional[str] = None) -> Dict[str, Any]:
        with self._lock:
            self._seq += 1
            message = {
                "type": msg_type,
                "run_id": run_id or payload.get("run_id") or "",
                "seq": self._seq,
                "event_id": payload.get("event_id") if msg_type == "event" else None,
                "live": True,
                "ts": time.time(),
                "payload": payload,
            }
            self._buffer.append(message)
            subscribers = list(self._subscribers)
        loop = self._loop
        if loop is not None and not loop.is_closed():
            for q in subscribers:
                loop.call_soon_threadsafe(self._offer, q, message)
        return message

    @staticmethod
    def _offer(q: asyncio.Queue, message: Dict[str, Any]) -> None:
        if q.full():
            # slow consumer: drop the oldest and tell it to resync over REST
            try:
                q.get_nowait()
            except asyncio.QueueEmpty:
                pass
            q.put_nowait({"type": "resync_required", "seq": message["seq"], "live": True, "payload": {"reason": "queue_overflow"}})
            return
        q.put_nowait(message)

    def subscribe(self) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=QUEUE_SIZE)
        with self._lock:
            self._subscribers.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue) -> None:
        with self._lock:
            self._subscribers.discard(q)

    def since(self, since_seq: int) -> Dict[str, Any]:
        """Buffered messages after ``since_seq`` or a resync instruction."""
        with self._lock:
            items = list(self._buffer)
            current = self._seq
        oldest = items[0]["seq"] if items else current + 1
        if since_seq < oldest - 1 and since_seq < current:
            return {"complete": False, "messages": [], "current_seq": current}
        return {"complete": True, "messages": [m for m in items if m["seq"] > since_seq], "current_seq": current}

    def recent(self, limit: int = 200) -> List[Dict[str, Any]]:
        with self._lock:
            return list(self._buffer)[-limit:]
