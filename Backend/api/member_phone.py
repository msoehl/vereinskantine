"""Handy-Ansicht für Mitglieder (/konto): Guthaben und Verlauf, nur lesend.

Zwei Schlüssel: Der QR-Code im Vereinsheim erlaubt nur die Namenssuche und die Anmeldung. Die eigenen
Daten gibt es erst nach dem Kassen-PIN, über eine kurzlebige Sitzung nur für dieses Mitglied."""
import hashlib
import models
import secrets
import threading
import time
from fastapi import APIRouter, Depends, Header, HTTPException, Request
from sqlalchemy.orm import Session
from typing import Optional
from database import get_db
from models import ActivityLog
from phonelink import qr_link
from textutil import clean_text
from api.core import _read_settings, _settings_update_lock, _write_settings, log_activity
from api.kasse import _check_pin_with_lockout
from api.sessions import _require_administrator
from api.users import _BALANCE_LOG_RE, get_kontoauszug

router = APIRouter()

_IDLE_S = 10 * 60
# Die PIN-Sperre gilt je Mitglied. Zusätzlich je Gerät, damit niemand reihum alle Namen durchprobiert.
_MAX_FAILS = 20
_FAIL_WINDOW_S = 15 * 60

_member_sessions: dict[str, dict] = {}  # sha256(Sitzung) → {"user_id", "pin_hash", "last_seen"}
_fails: dict[str, list] = {}            # IP → Zeitpunkte falscher PINs
_lock = threading.Lock()


def _key(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _phone_access(x_konto_token: Optional[str] = Header(default=None)) -> None:
    token = str(_read_settings().get("member_phone_token") or "")
    if not (token and x_konto_token and secrets.compare_digest(token.encode(), x_konto_token.encode())):
        raise HTTPException(status_code=401, detail="Dieser QR-Code ist nicht mehr gültig")


def _member(x_konto_session: Optional[str] = Header(default=None), db: Session = Depends(get_db),
            _: None = Depends(_phone_access)) -> models.User:
    key = _key(x_konto_session or "")
    now = time.time()
    with _lock:
        session = _member_sessions.get(key)
        if session and now - session["last_seen"] > _IDLE_S:
            del _member_sessions[key]
            session = None
    user = db.get(models.User, session["user_id"]) if session else None
    # Gesperrt, gelöscht oder PIN zurückgesetzt: Die Sitzung gilt nicht mehr
    if not user or not user.pos_enabled or user.kassen_pin != session["pin_hash"]:
        raise HTTPException(status_code=403, detail="Bitte neu anmelden")
    session["last_seen"] = now
    return user


def _set_token(token: str) -> None:
    with _settings_update_lock:
        cfg = _read_settings()
        cfg.pop("demo_mode", None)  # wird bei jedem Lesen neu gesetzt, nicht speichern
        cfg["member_phone_token"] = token
        _write_settings(cfg)
    with _lock:
        _member_sessions.clear()


@router.get("/member-phone")
def phone_link(origin: str, _: str = Depends(_require_administrator)):
    token = _read_settings().get("member_phone_token")
    if not token:
        return {"active": False}
    return {"active": True, **qr_link(origin, f"/konto#{token}")}


@router.post("/member-phone")
def new_phone_link(db: Session = Depends(get_db), user: str = Depends(_require_administrator)):
    _set_token(secrets.token_urlsafe(18))
    log_activity(db, "edit", "member_phone", None, None, "Handy-Ansicht für Mitglieder: neuer QR-Code", user)
    return {"status": "ok"}


@router.delete("/member-phone")
def remove_phone_link(db: Session = Depends(get_db), user: str = Depends(_require_administrator)):
    _set_token("")
    log_activity(db, "delete", "member_phone", None, None, "Handy-Ansicht für Mitglieder abgeschaltet", user)
    return {"status": "ok"}


@router.get("/konto-api/members")
def search_members(q: str, db: Session = Depends(get_db), _: None = Depends(_phone_access)):
    """Namenssuche statt Mitgliederliste: wer den QR-Code hat, soll nicht alle Namen abrufen."""
    query = clean_text(q, 60).lower()
    if len(query) < 2:
        return []
    users = db.query(models.User).filter(models.User.pos_enabled.is_(True)).order_by(models.User.username).all()
    return [{"id": u.id, "username": u.username, "pin_set": bool(u.kassen_pin)}
            for u in users if u.username != "Gästeverkauf" and query in u.username.lower()][:8]


@router.post("/konto-api/login")
def member_login(body: dict, request: Request, db: Session = Depends(get_db), _: None = Depends(_phone_access)):
    ip = request.client.host if request.client else "unknown"
    now = time.time()
    with _lock:
        recent = [t for t in _fails.get(ip, []) if now - t < _FAIL_WINDOW_S]
        _fails[ip] = recent
        if len(recent) >= _MAX_FAILS:
            raise HTTPException(status_code=429, detail="Zu viele Fehlversuche – bitte später erneut versuchen")
    try:
        user_id = int(str(body.get("user_id")))
    except ValueError:
        user_id = 0
    user = db.get(models.User, user_id) if 0 < user_id < 2 ** 31 else None
    if not user or not user.pos_enabled or user.username == "Gästeverkauf" or not user.kassen_pin:
        raise HTTPException(status_code=401, detail="Anmeldung nicht möglich")
    try:
        _check_pin_with_lockout(user.id, str(body.get("pin") or ""), user.kassen_pin, "Falscher PIN")
    except HTTPException as e:
        if e.status_code == 401:
            with _lock:
                _fails.setdefault(ip, []).append(now)
        raise
    token = secrets.token_urlsafe(32)
    with _lock:
        for key in [k for k, s in _member_sessions.items() if now - s["last_seen"] > _IDLE_S]:
            del _member_sessions[key]
        _member_sessions[_key(token)] = {"user_id": user.id, "pin_hash": user.kassen_pin, "last_seen": now}
    return {"session": token}


@router.get("/konto-api/statement")
def statement(month: Optional[str] = None, user: models.User = Depends(_member), db: Session = Depends(get_db)):
    data = get_kontoauszug(user_id=user.id, month=month, db=db, _="")
    entries = [{"timestamp": t["timestamp"], "text": t["items"] or t["comment"], "amount": round(-t["total"], 2)}
               for t in data["transactions"]]
    # Aufladungen und Abbuchungen stehen nur im Aktivitätsprotokoll
    for log in db.query(ActivityLog).filter(ActivityLog.entity_type == "user", ActivityLog.entity_id == user.id).all():
        found = _BALANCE_LOG_RE.match(log.description or "")
        if found and log.timestamp.strftime("%Y-%m") == data["month"]:
            charged = found.group(1) == "aufgeladen"
            entries.append({"timestamp": log.timestamp.isoformat(),
                            "text": "Guthaben aufgeladen" if charged else "Guthaben abgebucht",
                            "amount": float(found.group(2)) * (1 if charged else -1)})
    cfg = _read_settings()
    return {
        "club": str(cfg.get("club_name") or ""),
        "username": user.username,
        "month": data["month"],
        "balance": data["current_balance"] if cfg.get("balance_enabled") else None,
        "spent": data["total_spent"],
        "entries": sorted(entries, key=lambda e: e["timestamp"], reverse=True),
    }


@router.post("/konto-api/logout")
def member_logout(x_konto_session: Optional[str] = Header(default=None)):
    with _lock:
        _member_sessions.pop(_key(x_konto_session or ""), None)
    return {"status": "ok"}
