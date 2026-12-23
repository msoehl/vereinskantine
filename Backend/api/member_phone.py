"""Handy-Ansicht für Mitglieder (/konto): Guthaben und Verlauf, beanstanden, aufladen, PIN ändern.

Zwei Schlüssel: Der QR-Code im Vereinsheim erlaubt nur die Namenssuche und die Anmeldung. Die eigenen
Daten gibt es erst nach dem Kassen-PIN, über eine kurzlebige Sitzung nur für dieses Mitglied."""
import hashlib
import models
import secrets
import threading
import time
from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Request
from sqlalchemy.orm import Session
from typing import Optional
from database import get_db
from models import ActivityLog, Dispute, PendingTopup, Transaction, TransactionItem, get_local_now
from datetime import timedelta
from phonelink import qr_link
from textutil import clean_text
from api.core import _read_settings, _settings_update_lock, _write_settings, log_activity, pwd_context
from api.kasse import _check_pin_with_lockout
from api.payments import _check_topup, _create_topup
from api.sessions import _require_administrator
from api.users import _BALANCE_LOG_RE, get_kontoauszug

router = APIRouter()

_IDLE_S = 10 * 60
# Die PIN-Sperre gilt je Mitglied. Zusätzlich je Gerät, damit niemand reihum alle Namen durchprobiert.
_MAX_FAILS = 20
_FAIL_WINDOW_S = 15 * 60
_MAX_OPEN_TOPUPS = 5  # je Stunde; jeder Versuch legt bei SumUp einen Checkout an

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


def _check_device(request: Request) -> str:
    """Bricht ab, wenn von diesem Gerät zu oft ein falscher PIN kam. Rückgabe: Kennung des Geräts."""
    ip = request.client.host if request.client else "unknown"
    now = time.time()
    with _lock:
        recent = [t for t in _fails.get(ip, []) if now - t < _FAIL_WINDOW_S]
        _fails[ip] = recent
        if len(recent) >= _MAX_FAILS:
            raise HTTPException(status_code=429, detail="Zu viele Fehlversuche – bitte später erneut versuchen")
    return ip


def _note_fail(ip: str) -> None:
    with _lock:
        _fails.setdefault(ip, []).append(time.time())


def _check_pin(ip: str, user: models.User, pin: str, wrong: str) -> None:
    try:
        _check_pin_with_lockout(user.id, pin, user.kassen_pin, wrong)
    except HTTPException as e:
        if e.status_code == 401:
            _note_fail(ip)
        raise


def _topup_possible(cfg: dict) -> bool:
    return bool(cfg.get("balance_enabled") and cfg.get("sumup_enabled"))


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
    ip = _check_device(request)
    now = time.time()
    try:
        user_id = int(str(body.get("user_id")))
    except ValueError:
        user_id = 0
    user = db.get(models.User, user_id) if 0 < user_id < 2 ** 31 else None
    if not user or not user.pos_enabled or user.username == "Gästeverkauf" or not user.kassen_pin:
        raise HTTPException(status_code=401, detail="Anmeldung nicht möglich")
    _check_pin(ip, user, str(body.get("pin") or ""), "Falscher PIN")
    token = secrets.token_urlsafe(32)
    with _lock:
        for key in [k for k, s in _member_sessions.items() if now - s["last_seen"] > _IDLE_S]:
            del _member_sessions[key]
        _member_sessions[_key(token)] = {"user_id": user.id, "pin_hash": user.kassen_pin, "last_seen": now}
    return {"session": token}


@router.get("/konto-api/statement")
def statement(month: Optional[str] = None, user: models.User = Depends(_member), db: Session = Depends(get_db)):
    data = get_kontoauszug(user_id=user.id, month=month, db=db, _="")
    disputes = {(d.transaction_id, d.txn_time): d.status
                for d in db.query(Dispute).filter(Dispute.user_id == user.id).all()}
    entries = [{"id": t["id"], "timestamp": t["timestamp"], "text": t["items"] or t["comment"],
                "amount": round(-t["total"], 2), "dispute": disputes.get((t["id"], t["timestamp"]))}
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
        "topup": _topup_possible(cfg),
        "entries": sorted(entries, key=lambda e: e["timestamp"], reverse=True),
    }


@router.post("/konto-api/disputes")
def dispute(body: dict, request: Request, background: BackgroundTasks,
            user: models.User = Depends(_member), db: Session = Depends(get_db)):
    try:
        txn_id = int(str(body.get("transaction_id")))
    except ValueError:
        txn_id = 0
    txn = db.get(Transaction, txn_id) if 0 < txn_id < 2 ** 31 else None
    if not txn or txn.user_id != user.id:
        raise HTTPException(status_code=404, detail="Buchung nicht gefunden")
    when = txn.timestamp.isoformat()
    if db.query(Dispute).filter_by(transaction_id=txn.id, txn_time=when, user_id=user.id).first():
        raise HTTPException(status_code=409, detail="Diese Buchung hast du schon beanstandet")
    reason = clean_text(str(body.get("reason") or ""), 200)
    if not reason:
        raise HTTPException(status_code=400, detail="Bitte kurz beschreiben, was nicht stimmt")
    db.add(Dispute(transaction_id=txn.id, txn_time=when, user_id=user.id, reason=reason))
    db.commit()
    items = db.query(TransactionItem).filter(TransactionItem.transaction_id == txn.id).all()
    background.add_task(request.app.state.notify_dispute, user.username, txn.timestamp, txn.total,
                        ", ".join(f"{i.product_name} x{i.amount}" for i in items), reason)
    return {"status": "ok"}


@router.post("/konto-api/pin")
def change_pin(body: dict, request: Request, x_konto_session: Optional[str] = Header(default=None),
               user: models.User = Depends(_member), db: Session = Depends(get_db)):
    new_pin = str(body.get("new_pin") or "")
    if len(new_pin) != 4 or not (new_pin.isascii() and new_pin.isdigit()):
        raise HTTPException(status_code=400, detail="Neuer PIN muss genau 4 Ziffern haben")
    ip = _check_device(request)
    try:
        _check_pin(ip, user, str(body.get("current_pin") or ""), "Alter PIN ist falsch")
    except HTTPException as e:
        # 401 heißt auf dieser Seite "QR-Code ungültig"
        raise HTTPException(status_code=400 if e.status_code == 401 else e.status_code, detail=e.detail)
    user.kassen_pin = pwd_context.hash(new_pin)
    log_activity(db, "edit", "user", user.id, user.username, "Kassen-PIN am Handy geändert", user.username)
    db.commit()
    # Diese Sitzung läuft weiter, alle anderen des Mitglieds enden durch den neuen PIN
    with _lock:
        session = _member_sessions.get(_key(x_konto_session or ""))
        if session:
            session["pin_hash"] = user.kassen_pin
    return {"status": "ok"}


@router.post("/konto-api/topup")
def start_topup(body: dict, user: models.User = Depends(_member), db: Session = Depends(get_db)):
    if not _topup_possible(_read_settings()):
        raise HTTPException(status_code=400, detail="Aufladen ist nicht eingerichtet")
    since = get_local_now() - timedelta(hours=1)
    open_count = db.query(PendingTopup).filter(PendingTopup.user_id == user.id, PendingTopup.credited.is_(False),
                                               PendingTopup.created_at >= since).count()
    if open_count >= _MAX_OPEN_TOPUPS:
        raise HTTPException(status_code=429, detail="Zu viele offene Aufladungen – bitte später erneut versuchen")
    checkout_id, url = _create_topup(user.id, body.get("amount"), db)
    return {"checkout_id": checkout_id, "url": url}


@router.get("/konto-api/topup/{checkout_id}")
def topup_status(checkout_id: str, user: models.User = Depends(_member), db: Session = Depends(get_db)):
    topup = db.get(PendingTopup, checkout_id)
    if not topup or topup.user_id != user.id:
        raise HTTPException(status_code=404, detail="Aufladung nicht gefunden")
    return {"status": "PAID" if topup.credited else _check_topup(checkout_id, db)}


@router.post("/konto-api/logout")
def member_logout(x_konto_session: Optional[str] = Header(default=None)):
    with _lock:
        _member_sessions.pop(_key(x_konto_session or ""), None)
    return {"status": "ok"}
