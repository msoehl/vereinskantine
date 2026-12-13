"""An- und Abmelden."""
import models
import schemas
import secrets
import time
from database import get_db
from fastapi import APIRouter, Depends, HTTPException, Header, Request
from sqlalchemy.orm import Session
from typing import Optional, cast
from api.core import logger, pwd_context
from api.sessions import _active_sessions, _session_key, _sessions_lock

router = APIRouter()


_login_attempts: dict[str, dict] = {}   # ip → {"count": int, "locked_until": float}

def _verify_password(password: str, stored_hash: str) -> bool:
    """Ältere Versionen haben Passwörter beim Anlegen auf 72 Byte gekürzt gehasht –
    solche Konten sollen sich weiterhin anmelden können."""
    if pwd_context.verify(password, stored_hash):
        return True
    raw = password.encode("utf-8")
    return len(raw) > 72 and pwd_context.verify(raw[:72], stored_hash)

_LOGIN_MAX_ATTEMPTS = 5

_LOGIN_LOCKOUT_S    = 60

@router.post("/login", response_model=schemas.LoginResponse)
def login(user: schemas.LoginRequest, request: Request, db: Session = Depends(get_db)):
    ip = request.client.host if request.client else "unknown"
    now = time.time()

    # Den Versuch schon vor der Passwortprüfung zählen, in einem Zug mit der Sperrabfrage –
    # sonst kämen gleichzeitige Anfragen alle durch, bevor der erste Fehlversuch gezählt ist
    with _sessions_lock:
        entry = _login_attempts.setdefault(ip, {"count": 0, "locked_until": 0.0})
        if entry["locked_until"] > now:
            secs = int(entry["locked_until"] - now)
            raise HTTPException(status_code=429, detail=f"Zu viele Fehlversuche – bitte {secs}s warten")
        entry["count"] += 1
        count = entry["count"]
        if count >= _LOGIN_MAX_ATTEMPTS:
            entry["locked_until"] = now + _LOGIN_LOCKOUT_S

    db_user = db.query(models.User).filter_by(username=user.username).first()
    stored_pw = cast(str | None, db_user.password) if db_user else None
    if db_user and stored_pw and _verify_password(user.password, stored_pw):
        if db_user.role == "Mitglied":
            raise HTTPException(status_code=403, detail="Mitglieder haben keinen Admin-Zugang")
        if not db_user.admin_enabled:
            raise HTTPException(status_code=403, detail="Admin-Zugang für diesen Benutzer deaktiviert")
        token = secrets.token_urlsafe(32)
        with _sessions_lock:
            _login_attempts.pop(ip, None)
            _active_sessions[_session_key(token)] = {"username": db_user.username, "role": db_user.role, "last_seen": now}
        return schemas.LoginResponse(
            status="ok",
            role=db_user.role,
            user_id=db_user.id,
            username=db_user.username,
            token=token,
        )

    if count >= _LOGIN_MAX_ATTEMPTS:
        logger.warning(f"Login-Sperrung für IP {ip} nach {count} Fehlversuchen")
    raise HTTPException(status_code=401, detail="Falscher Benutzername oder Passwort")

@router.post("/logout")
def logout(authorization: Optional[str] = Header(default=None)):
    if authorization and authorization.startswith("Bearer "):
        with _sessions_lock:
            _active_sessions.pop(_session_key(authorization[len("Bearer "):]), None)
    return {"status": "ok"}
