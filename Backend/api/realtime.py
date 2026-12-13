"""WebSocket: Terminals über Änderungen benachrichtigen."""
import asyncio
from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from sqlalchemy import event
from database import SessionLocal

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


# Jede gespeicherte Änderung melden, damit offene Verwaltungsseiten neu laden. An der Datenbank
# angesetzt, damit auch Terminals, Handys und Hintergrundaufgaben erfasst sind.
@event.listens_for(SessionLocal, "after_flush")
def _mark_changed(session, _context) -> None:
    if session.new or session.deleted or any(session.is_modified(o) for o in session.dirty):
        session.info["changed"] = True


@event.listens_for(SessionLocal, "after_bulk_update")
@event.listens_for(SessionLocal, "after_bulk_delete")
def _mark_bulk_changed(context) -> None:
    if context.result.rowcount:
        context.session.info["changed"] = True


@event.listens_for(SessionLocal, "after_commit")
def _announce_changes(session) -> None:
    if session.info.pop("changed", False):
        manager.broadcast_sync("data_changed")


@event.listens_for(SessionLocal, "after_rollback")
def _forget_changes(session) -> None:
    session.info.pop("changed", None)

@router.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await manager.connect(ws)
    try:
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        manager.disconnect(ws)
