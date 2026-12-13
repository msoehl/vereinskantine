"""Sitzungen und Zugriffsschutz."""
import hashlib
import json
import os
import secrets
import threading
import time
from fastapi import HTTPException, Header
from typing import Optional
from api.core import _read_settings, logger
from api.realtime import manager


_active_sessions: dict[str, dict] = {}  # sha256(token) → {"username": str, "role": str, "last_seen": float}

_sessions_lock  = threading.Lock()   # schützt _active_sessions + _login_attempts

_SESSION_IDLE_TIMEOUT_S = 8 * 3600  # Admin-Sitzung läuft nach 8 h Inaktivität ab

_SESSIONS_FILE = "sessions.json"     # Sitzungen über einen Backend-Neustart hinweg

ADMIN_RECOVERY_FILE = "admin-recovery.txt"  # Wiederherstellungspasswort, falls kein Administrator mehr aktiv ist

_SESSIONS_FILE_MAX_AGE_S = 15 * 60   # ältere Sicherungen beim Start verwerfen

def _session_key(token: str) -> str:
    """Sitzungen werden nur als Hash gespeichert – auch in der Neustart-Datei kein Klartext-Token."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()

def _save_sessions() -> None:
    """Aktive Sitzungen vor einem Neustart sichern, damit Admins eingeloggt bleiben."""
    with _sessions_lock:
        data = dict(_active_sessions)
    try:
        with open(_SESSIONS_FILE, "w", encoding="utf-8") as f:
            json.dump(data, f)
        os.chmod(_SESSIONS_FILE, 0o600)
    except Exception as e:
        logger.warning(f"Sitzungen sichern fehlgeschlagen: {e}")

def _load_sessions() -> None:
    """Beim Start gesicherte Sitzungen übernehmen (abgelaufene verwerfen) und Datei löschen."""
    if not os.path.exists(_SESSIONS_FILE):
        return
    try:
        # Veraltete Sicherung (z. B. Update ohne Neustart) nicht übernehmen – sonst lebten
        # inzwischen abgemeldete Sitzungen wieder auf
        if time.time() - os.path.getmtime(_SESSIONS_FILE) > _SESSIONS_FILE_MAX_AGE_S:
            return
        with open(_SESSIONS_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        now = time.time()
        with _sessions_lock:
            for key, s in data.items():
                if now - s.get("last_seen", 0) <= _SESSION_IDLE_TIMEOUT_S:
                    _active_sessions[key] = s
        logger.info(f"{len(_active_sessions)} Sitzung(en) nach Neustart wiederhergestellt")
    except Exception as e:
        logger.warning(f"Sitzungen wiederherstellen fehlgeschlagen: {e}")
    finally:
        try:
            os.remove(_SESSIONS_FILE)
        except OSError:
            pass

def _exit_for_restart(code: int) -> None:
    """Prozess für einen Neustart beenden – vorher Sitzungen sichern."""
    _save_sessions()
    os._exit(code)

def _get_session(authorization: Optional[str]) -> Optional[dict]:
    """Gültige Sitzung zum Bearer-Token oder None; verlängert die Sitzung bei Benutzung."""
    if not authorization or not authorization.startswith("Bearer "):
        return None
    key = _session_key(authorization[len("Bearer "):])
    now = time.time()
    with _sessions_lock:
        session = _active_sessions.get(key)
        if not session:
            return None
        if now - session.get("last_seen", 0) > _SESSION_IDLE_TIMEOUT_S:
            del _active_sessions[key]
            return None
        session["last_seen"] = now
        return session

def _drop_sessions(username: str) -> None:
    """Meldet alle Sitzungen eines Benutzers ab (nach Löschen, Rollen- oder Passwortänderung)."""
    with _sessions_lock:
        for token in [t for t, s in _active_sessions.items() if s["username"] == username]:
            del _active_sessions[token]

def _require_admin(authorization: Optional[str] = Header(default=None)) -> str:
    """Dependency: prüft Bearer-Token (Verwalter + Administrator), gibt username zurück."""
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Nicht autorisiert – bitte anmelden")
    session = _get_session(authorization)
    if not session:
        raise HTTPException(status_code=401, detail="Sitzung abgelaufen – bitte neu anmelden")
    return session["username"]

def _require_administrator(authorization: Optional[str] = Header(default=None)) -> str:
    """Dependency: nur für Administratoren."""
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Nicht autorisiert – bitte anmelden")
    session = _get_session(authorization)
    if not session:
        raise HTTPException(status_code=401, detail="Sitzung abgelaufen – bitte neu anmelden")
    if session["role"] != "Administrator":
        raise HTTPException(status_code=403, detail="Keine Berechtigung – nur für Administratoren")
    return session["username"]

def _require_kasse_or_admin(
    authorization: Optional[str] = Header(default=None),
    x_kasse_token: Optional[str] = Header(default=None),
) -> None:
    """Akzeptiert Admin-Bearer-Token oder Kassen-Token (X-Kasse-Token Header)."""
    if _get_session(authorization):
        return
    if x_kasse_token and _is_valid_kasse_token(x_kasse_token):
        return
    raise HTTPException(status_code=401, detail="Nicht autorisiert")

def _is_valid_kasse_token(token: str) -> bool:
    """Prüft Haupt-Kassen-Token und zusätzliche Terminal-Tokens (zeitkonstant)."""
    settings = _read_settings()
    candidates = [settings.get("kasse_token") or ""]
    candidates += [t.get("token", "") for t in settings.get("kasse_tokens_extra", [])]
    return any(c and secrets.compare_digest(c, token) for c in candidates)

def _logout_all() -> None:
    with _sessions_lock:
        _active_sessions.clear()
    manager.broadcast_sync("users_changed")
    manager.broadcast_sync("products_changed")
