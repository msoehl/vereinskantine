"""Terminals an der Kasse: Lebenszeichen, PIN, Türschloss, Chip- und Barcode-Erfassung."""
import gpio_lock
import json
import models
import threading
import time
from typing import Optional
from database import get_db
from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.orm import Session
from api.core import pwd_context
from api.realtime import manager
from api.sessions import _require_admin, _require_administrator, _require_kasse_or_admin
from api.users import _members_only, _staff
from textutil import int_id

router = APIRouter()


heartbeat_store: dict[str, dict] = {}   # name → {name, ip, last_seen}

_kasse_reload_ts: float = 0.0           # Timestamp des letzten Reload-Signals

# RFID-Capture: Admin aktiviert Modus, Kasse liefert gescannte RFID
_rfid_capture: dict = {"active": False, "result": None, "expires": 0.0}

# EAN-Capture: Admin aktiviert Modus, Kasse liefert gescannten Barcode
_ean_capture: dict = {"active": False, "result": None, "expires": 0.0, "multi": False, "codes": []}

_rfid_lock      = threading.Lock()   # schützt _rfid_capture

_ean_lock       = threading.Lock()   # schützt _ean_capture

@router.post("/heartbeat")
def post_heartbeat(data: dict, request: Request, _: None = Depends(_require_kasse_or_admin)):
    name = str(data.get("name") or "KantinenUI")[:64]
    ip   = str(data.get("ip") or (request.client.host if request.client else "unbekannt"))[:45]
    heartbeat_store[name] = {
        "name": name,
        "ip": ip,
        "last_seen": datetime.now(timezone.utc).isoformat(),
    }
    return {"status": "ok"}

@router.get("/heartbeat")
def get_heartbeats(db: Session = Depends(get_db), _: str = Depends(_require_admin)):
    result = []
    for hb in heartbeat_store.values():
        entry = dict(hb)
        row = db.get(models.TerminalName, hb["name"])
        entry["display_name"] = row.display_name if row else hb["name"]
        result.append(entry)
    return result

@router.patch("/heartbeat/{name}")
def rename_terminal(name: str, data: dict, db: Session = Depends(get_db), _: str = Depends(_require_administrator)):
    display_name = str(data.get("display_name") or "").strip()[:64]
    if not display_name:
        raise HTTPException(status_code=400, detail="Name darf nicht leer sein")
    row = db.get(models.TerminalName, name)
    if row:
        row.display_name = display_name
    else:
        db.add(models.TerminalName(name=name, display_name=display_name))
    db.commit()
    return {"status": "ok"}

@router.post("/kasse/reload")
def trigger_kasse_reload(_: str = Depends(_require_administrator)):
    """Sendet ein Reload-Signal an alle Kassen-Terminals."""
    global _kasse_reload_ts
    _kasse_reload_ts = time.time()
    manager.broadcast_sync("reload")
    return {"ts": _kasse_reload_ts}

@router.get("/kasse/reload-signal")
def get_kasse_reload_signal():
    """Gibt den Timestamp des letzten Reload-Signals zurück (von Kasse gepollt)."""
    return {"ts": _kasse_reload_ts}

_pin_attempts: dict[int, dict] = {}

_pin_lock = threading.Lock()

# Fehlversuche in Folge → Wartezeit in Sekunden. Eine gleichbleibende Sperre ließe alle 10.000 PINs in gut einem Tag zu.
_PIN_PAUSES = {5: 60, 10: 5 * 60, 15: 15 * 60}
_PIN_MAX_FAILS = 20  # danach gilt der PIN erst wieder, wenn er zurückgesetzt wurde (oder nach einem Neustart)

def _check_pin_with_lockout(user_id, pin: str, stored_hash: str, wrong_detail: str) -> None:
    """Prüft einen Kassen-PIN mit steigender Sperre (gemeinsam für alle PIN-Endpunkte)."""
    now = time.time()
    # Den Versuch schon vor der Prüfung zählen, sonst kommen gleichzeitige Anfragen an der Sperre vorbei
    with _pin_lock:
        entry = _pin_attempts.get(user_id)
        if not entry or entry["pin_hash"] != stored_hash:  # neuer oder zurückgesetzter PIN zählt neu
            entry = _pin_attempts[user_id] = {"count": 0, "locked_until": 0, "pin_hash": stored_hash}
        if entry["count"] >= _PIN_MAX_FAILS:
            raise HTTPException(status_code=429, detail="PIN gesperrt – bitte beim Verwalter zurücksetzen lassen")
        if entry["locked_until"] > now:
            secs = int(entry["locked_until"] - now)
            raise HTTPException(status_code=429, detail=f"Zu viele Fehlversuche – bitte {secs}s warten")
        entry["count"] += 1
        entry["locked_until"] = now + _PIN_PAUSES.get(entry["count"], 0)
    if not pwd_context.verify(str(pin), stored_hash):
        raise HTTPException(status_code=401, detail=wrong_detail)
    with _pin_lock:
        _pin_attempts.pop(user_id, None)

def _find_user(db: Session, user_id) -> Optional[models.User]:
    """Benutzer zur ID aus einem freien JSON-Body; None bei allem, was keine ID ist."""
    uid = int_id(user_id)
    return db.get(models.User, uid) if uid else None

@router.post("/kasse/verify-pin")
def verify_kassen_pin(payload: dict, db: Session = Depends(get_db), _: None = Depends(_require_kasse_or_admin)):
    """Prüft den 4-stelligen Kassen-PIN eines Benutzers."""
    user_id = payload.get("user_id")
    db_user = _find_user(db, user_id)
    if not db_user or not db_user.kassen_pin:
        raise HTTPException(status_code=401, detail="Kein PIN gesetzt")
    _check_pin_with_lockout(db_user.id, payload.get("pin", ""), db_user.kassen_pin, "Falscher PIN")
    return {"ok": True}

@router.post("/kasse/reset-pin")
def reset_kassen_pin(payload: dict, db: Session = Depends(get_db), actor: dict = Depends(_staff)):
    """Setzt den Kassen-PIN zurück. Verwalter nur bei Mitgliedern."""
    user_id = payload.get("user_id")
    db_user = _find_user(db, user_id)
    if not db_user:
        raise HTTPException(status_code=404, detail="Benutzer nicht gefunden")
    _members_only(actor, db_user)
    db_user.kassen_pin = None
    db.commit()
    return {"ok": True}

@router.post("/kasse/set-pin")
def set_kassen_pin(payload: dict, db: Session = Depends(get_db), _: None = Depends(_require_kasse_or_admin)):
    """Setzt den Kassen-PIN eines Benutzers (Selbstvergabe, nur von Kasse aufrufbar)."""
    user_id = payload.get("user_id")
    pin = str(payload.get("pin", ""))
    if len(pin) != 4 or not pin.isdigit():
        raise HTTPException(status_code=400, detail="PIN muss genau 4 Ziffern haben")
    db_user = _find_user(db, user_id)
    if not db_user:
        raise HTTPException(status_code=404, detail="Benutzer nicht gefunden")
    if db_user.kassen_pin:
        raise HTTPException(status_code=409, detail="PIN bereits gesetzt – bitte Admin kontaktieren")
    db_user.kassen_pin = pwd_context.hash(pin)
    db.commit()
    return {"ok": True}

@router.post("/kasse/change-pin")
def change_kassen_pin(payload: dict, db: Session = Depends(get_db), _: None = Depends(_require_kasse_or_admin)):
    """Ändert den Kassen-PIN (Nutzer muss aktuellen PIN bestätigen)."""
    user_id = payload.get("user_id")
    current_pin = str(payload.get("current_pin", ""))
    new_pin = str(payload.get("new_pin", ""))
    if len(new_pin) != 4 or not new_pin.isdigit():
        raise HTTPException(status_code=400, detail="Neuer PIN muss genau 4 Ziffern haben")
    db_user = _find_user(db, user_id)
    if not db_user or not db_user.kassen_pin:
        raise HTTPException(status_code=404, detail="Kein PIN gesetzt")
    _check_pin_with_lockout(db_user.id, current_pin, db_user.kassen_pin, "Aktueller PIN falsch")
    db_user.kassen_pin = pwd_context.hash(new_pin)
    db.commit()
    return {"ok": True}

@router.post("/lock/open")
def lock_open(_: None = Depends(_require_kasse_or_admin)):
    try:
        with open("settings.json", encoding="utf-8") as f:
            s = json.load(f)
    except Exception:
        s = {}
    if not s.get("lock_enabled"):
        return {"status": "disabled"}
    gpio_lock.open_lock()
    return {"status": "open"}

@router.post("/lock/close")
def lock_close(_: None = Depends(_require_kasse_or_admin)):
    try:
        with open("settings.json", encoding="utf-8") as f:
            s = json.load(f)
    except Exception:
        s = {}
    if not s.get("lock_enabled"):
        return {"status": "disabled"}
    gpio_lock.close_lock()
    return {"status": "closed"}

@router.post("/create_guest")
def create_guest_user(db: Session = Depends(get_db), _: None = Depends(_require_kasse_or_admin)):
    from models import User
    existing_guest = db.query(User).filter(User.username == "Gästeverkauf").first()
    if existing_guest:
        return {"message": "Gästeverkauf-Benutzer existiert bereits"}

    guest_user = User(username="Gästeverkauf", password=None, rfid=None, ext_memberid=None,
                     role="Mitglied", pos_enabled=True, admin_enabled=False)
    db.add(guest_user)
    db.commit()
    db.refresh(guest_user)
    return {"message": "Gästeverkauf-Benutzer erstellt", "user_id": guest_user.id}

# ── RFID-Capture (Admin liest RFID von der Kasse ein) ────────────────────────

@router.post("/rfid/start-capture")
def rfid_start_capture(_: str = Depends(_require_admin)):
    """Admin aktiviert Capture-Modus: nächste gescannte RFID an der Kasse wird gespeichert."""
    with _rfid_lock:
        _rfid_capture["active"] = True
        _rfid_capture["result"] = None
        _rfid_capture["expires"] = time.time() + 90
    return {"ok": True}

@router.post("/rfid/cancel-capture")
def rfid_cancel_capture(_: str = Depends(_require_admin)):
    with _rfid_lock:
        _rfid_capture["active"] = False
        _rfid_capture["result"] = None
    return {"ok": True}

@router.get("/rfid/capture-poll")
def rfid_capture_poll(_: str = Depends(_require_admin)):
    """Admin pollt ob eine RFID eingescannt wurde."""
    with _rfid_lock:
        if time.time() > _rfid_capture["expires"]:
            _rfid_capture["active"] = False
            _rfid_capture["result"] = None
        return {"active": _rfid_capture["active"], "result": _rfid_capture["result"]}

@router.post("/rfid/submit")
def rfid_submit(body: dict, _: None = Depends(_require_kasse_or_admin)):
    """Kasse sendet gescannte RFID wenn Capture-Modus aktiv ist."""
    code = str(body.get("code", "")).strip()
    if not code:
        raise HTTPException(status_code=400, detail="No code")
    with _rfid_lock:
        if _rfid_capture["active"] and time.time() <= _rfid_capture["expires"]:
            _rfid_capture["result"] = code
            _rfid_capture["active"] = False
            return {"captured": True}
    return {"captured": False}

# ── EAN-Capture (Admin liest Barcode von der Kasse ein) ───────────────────────

@router.post("/ean/start-capture")
def ean_start_capture(body: Optional[dict] = None, _: str = Depends(_require_admin)):
    """multi=true (Inventur): bleibt aktiv und sammelt jeden Scan, bis der Admin abbricht."""
    with _ean_lock:
        multi = bool(body and body.get("multi") is True)
        keep = multi and _ean_capture["active"] and _ean_capture["multi"] and time.time() <= _ean_capture["expires"]
        _ean_capture["active"] = True
        _ean_capture["result"] = None
        _ean_capture["multi"] = multi
        if not keep:   # läuft die Dauererfassung schon, gehen schon gesammelte Scans nicht verloren
            _ean_capture["codes"] = []
        _ean_capture["expires"] = time.time() + 90
    return {"ok": True}

@router.post("/ean/cancel-capture")
def ean_cancel_capture(_: str = Depends(_require_admin)):
    with _ean_lock:
        _ean_capture["active"] = False
        _ean_capture["result"] = None
        _ean_capture["multi"] = False
        _ean_capture["codes"] = []
    return {"ok": True}

@router.get("/ean/capture-poll")
def ean_capture_poll(_: str = Depends(_require_admin)):
    with _ean_lock:
        if time.time() > _ean_capture["expires"]:
            _ean_capture["active"] = False
            _ean_capture["result"] = None
            _ean_capture["multi"] = False
        codes, _ean_capture["codes"] = _ean_capture["codes"], []
        if _ean_capture["active"] and _ean_capture["multi"]:
            _ean_capture["expires"] = time.time() + 90   # solange der Dialog offen ist und fragt
        return {"active": _ean_capture["active"], "result": _ean_capture["result"], "codes": codes}

@router.post("/ean/submit")
def ean_submit(body: dict, _: None = Depends(_require_kasse_or_admin)):
    """Kasse sendet gescannten Barcode wenn Capture-Modus aktiv ist."""
    code = str(body.get("code", "")).strip()
    if not code:
        raise HTTPException(status_code=400, detail="No code")
    with _ean_lock:
        if _ean_capture["active"] and time.time() <= _ean_capture["expires"]:
            if _ean_capture["multi"]:
                _ean_capture["codes"].append(code)
                return {"captured": True}
            _ean_capture["result"] = code
            _ean_capture["active"] = False
            return {"captured": True}
    return {"captured": False}

# ── Mitglied am Terminal ausweisen (Tankstelle, Gutscheine) ──────────────────

def _verify_member(db: Session, user_id, pin, rfid) -> models.User:
    """Mitglied am Terminal ausweisen: entweder per Chip oder per Benutzer + Kassen-PIN."""
    if rfid:
        user = db.query(models.User).filter(models.User.rfid == str(rfid).strip()[:64]).first()
        if not user or not user.pos_enabled or user.username == "Gästeverkauf":
            raise HTTPException(status_code=401, detail="Chip nicht bekannt")
        return user
    try:
        uid = int(str(user_id))
    except ValueError:
        uid = 0
    user = db.get(models.User, uid) if 0 < uid < 2 ** 31 else None
    if not user or not user.pos_enabled or user.username == "Gästeverkauf":
        raise HTTPException(status_code=401, detail="Bitte als Mitglied ausweisen")
    if not user.kassen_pin:
        raise HTTPException(status_code=401, detail="Für dich ist noch kein PIN festgelegt – bitte zuerst an der Kasse einen PIN anlegen")
    if not pin:
        raise HTTPException(status_code=401, detail="PIN fehlt")
    _check_pin_with_lockout(user.id, str(pin), user.kassen_pin, "Falscher PIN")
    return user
