from __future__ import annotations

import asyncio
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Set

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles

BASE_DIR = Path(__file__).resolve().parent
FRONTEND_DIR = BASE_DIR.parent / "frontend"
INDEX_HTML_PATH = FRONTEND_DIR / "index.html"

app = FastAPI(title="Gyro Streamer", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

if FRONTEND_DIR.exists():
    app.mount("/static", StaticFiles(directory=FRONTEND_DIR), name="static")


class ConnectionManager:
    """Tracks connected viewer sockets and handles broadcasts."""

    def __init__(self) -> None:
        self._viewers: Set[WebSocket] = set()
        self._lock = asyncio.Lock()

    @property
    def viewer_count(self) -> int:
        return len(self._viewers)

    async def add_viewer(self, websocket: WebSocket) -> None:
        async with self._lock:
            self._viewers.add(websocket)

    async def remove_viewer(self, websocket: WebSocket) -> None:
        async with self._lock:
            self._viewers.discard(websocket)

    async def broadcast(self, message: str) -> None:
        async with self._lock:
            viewers_snapshot = list(self._viewers)
        stale_sockets: list[WebSocket] = []
        for viewer in viewers_snapshot:
            try:
                await viewer.send_text(message)
            except Exception:
                stale_sockets.append(viewer)
        for socket in stale_sockets:
            await self.remove_viewer(socket)


manager = ConnectionManager()


@app.get("/", response_class=HTMLResponse)
async def index() -> str:
    if not INDEX_HTML_PATH.exists():
        return "<h1>Frontend missing</h1><p>Place index.html in frontend/.</p>"
    return INDEX_HTML_PATH.read_text(encoding="utf-8")


@app.get("/health")
async def health() -> dict[str, object]:
    return {
        "status": "ok",
        "viewers": manager.viewer_count,
    }


@app.websocket("/ws/gyro")
async def gyro_socket(websocket: WebSocket) -> None:
    role = websocket.query_params.get("role", "viewer")
    device_label = websocket.query_params.get("device", "unknown")
    await websocket.accept()

    if role.lower() == "viewer":
        await manager.add_viewer(websocket)
        try:
            await websocket.send_text(
                json.dumps(
                    {
                        "type": "status",
                        "message": "viewer-connected",
                        "timestamp": datetime.now(timezone.utc).isoformat(),
                    }
                )
            )
            while True:
                await websocket.receive_text()
        except WebSocketDisconnect:
            pass
        finally:
            await manager.remove_viewer(websocket)
    else:
        try:
            await websocket.send_text(
                json.dumps(
                    {
                        "type": "status",
                        "message": "sender-connected",
                        "timestamp": datetime.now(timezone.utc).isoformat(),
                    }
                )
            )
            while True:
                payload = await websocket.receive_text()
                try:
                    data = json.loads(payload)
                except json.JSONDecodeError:
                    continue
                data.setdefault("timestamp", datetime.now(timezone.utc).isoformat())
                data.setdefault("device", device_label)
                await manager.broadcast(json.dumps({"type": "gyro", **data}))
        except WebSocketDisconnect:
            await manager.broadcast(
                json.dumps(
                    {
                        "type": "status",
                        "message": "sender-disconnected",
                        "device": device_label,
                        "timestamp": datetime.now(timezone.utc).isoformat(),
                    }
                )
            )
