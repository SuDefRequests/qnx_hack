"""WS /telemetry - observation only. Commands go through REST."""

from __future__ import annotations

import asyncio
import contextlib

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

router = APIRouter()


@router.websocket("/telemetry")
async def telemetry(ws: WebSocket):
    origin = ws.headers.get("origin")
    container = ws.app.state.container
    if origin is not None and origin not in container.settings.cors_origins:
        await ws.close(code=1008)
        return
    if container.settings.auth_require and container.auth.authenticate(ws.query_params.get("token")) is None:
        await ws.close(code=1008)
        return
    await ws.accept()
    hub = container.telemetry
    queue = hub.subscribe()
    try:
        try:
            since = int(ws.query_params.get("since_seq", "-1"))
        except ValueError:
            since = -1
        await ws.send_json({"type": "hello", "seq": hub.seq, "live": True, "run_id": "",
                            "payload": {"runtime": dict(container.runtime.connection), "observation_only": True}})
        if since >= 0:
            backlog = hub.since(since)
            if not backlog["complete"]:
                await ws.send_json({"type": "resync_required", "seq": backlog["current_seq"], "live": True, "run_id": "",
                                    "payload": {"reason": "requested sequence no longer buffered; refetch over REST"}})
            for m in backlog["messages"]:
                await ws.send_json(m)

        async def drain_client():
            while True:
                msg = await ws.receive_text()
                if msg == "ping":
                    await ws.send_json({"type": "pong", "seq": hub.seq, "live": True, "run_id": "", "payload": {}})
                # anything else is ignored: telemetry never accepts commands

        reader = asyncio.ensure_future(drain_client())
        try:
            while True:
                getter = asyncio.ensure_future(queue.get())
                done, _ = await asyncio.wait({getter, reader}, return_when=asyncio.FIRST_COMPLETED)
                if reader in done:
                    getter.cancel()
                    break
                await ws.send_json(getter.result())
        finally:
            reader.cancel()
            with contextlib.suppress(Exception):
                await reader
    except WebSocketDisconnect:
        pass
    finally:
        hub.unsubscribe(queue)
