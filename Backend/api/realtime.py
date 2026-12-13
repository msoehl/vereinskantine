"""WebSocket: Terminals über Änderungen benachrichtigen."""
import asyncio
from fastapi import APIRouter, WebSocket, WebSocketDisconnect

router = APIRouter()


# ── WebSocket ─────────────────────────────────────────────────────────────────
_event_loop: asyncio.AbstractEventLoop | None = None

class ConnectionManager:
    def __init__(self) -> None:
        self.active: list[WebSocket] = []

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        self.active.append(ws)

    def disconnect(self, ws: WebSocket) -> None:
        if ws in self.active:
            self.active.remove(ws)

    async def broadcast(self, message: str) -> None:
        dead = []
        for ws in self.active:
            try:
                await ws.send_text(message)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.disconnect(ws)

    def broadcast_sync(self, message: str) -> None:
        """Thread-sicher aufrufbar aus synchronen Route-Handlern."""
        if _event_loop and _event_loop.is_running():
            asyncio.run_coroutine_threadsafe(self.broadcast(message), _event_loop)

manager = ConnectionManager()

@router.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await manager.connect(ws)
    try:
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        manager.disconnect(ws)
