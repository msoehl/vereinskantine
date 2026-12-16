"""Einstellungen, Ersteinrichtung, Kassen-Tokens, Zugangsdaten und Verbindungstests."""
import backup
import events
import fuel
import gpio_lock
import mailtemplates
import math
import notify
import os
import re
import report
import requests
import schemas
import secrets
import vf_queue
import vouchers
from database import get_db
from datetime import datetime
from dotenv import load_dotenv
from fastapi import APIRouter, Depends, HTTPException, Header, Request
from models import Transaction
from sqlalchemy.orm import Session
from typing import Optional
from vereinsflieger import get_vereinsflieger_token
from api.core import (
    _DEMO_MODE,
    _read_settings,
    _settings_update_lock,
    _write_settings,
    log_activity,
    logger,
    pwd_context,
)
from api.realtime import manager
from api.sessions import _drop_sessions, _get_session, _require_administrator

router = APIRouter()


# Per API änderbare Einstellungen (= was die Einstellungsseite speichert). Alles andere –
# setup_complete, kasse_token, Server-Einstellungen – ist bewusst
# ausgenommen: darüber ließe sich sonst das Admin-Passwort zurücksetzen oder fremder Code
# auf den Pi bringen.
_EDITABLE_SETTINGS = {
    "club_name", "vereinsflieger_enabled", "guest_enabled", "rfid_enabled",
    "lock_enabled", "lock_pin", "lock_active_high", "stock_enabled", "balance_enabled",
    "leaderboard_enabled", "min_balance", "screensaver_icon",
    "sumup_enabled", "sumup_terminal_enabled", "sumup_checkout_enabled", "guest_cash_enabled",
    "guest_member_price_enabled", "auto_update_enabled", "maintenance_enabled", "maintenance_text",
    *fuel.EDITABLE_SETTINGS, *vouchers.EDITABLE_SETTINGS, *events.EDITABLE_SETTINGS,
    *vf_queue.EDITABLE_SETTINGS,
}

@router.post("/settings")
def update_settings(setting: dict, db: Session = Depends(get_db), _: str = Depends(_require_administrator)):
    ignored = set(setting) - _EDITABLE_SETTINGS
    if ignored:
        logger.warning(f"POST /settings: nicht änderbare Schlüssel ignoriert: {sorted(ignored)}")
    setting = {k: v for k, v in setting.items() if k in _EDITABLE_SETTINGS}
    # Zahlenwerte vor dem Speichern prüfen – ein ungültiger Wert ließe jedes weitere Speichern scheitern
    try:
        if "lock_pin" in setting:
            setting["lock_pin"] = int(setting["lock_pin"])
            if not 0 <= setting["lock_pin"] <= 27:
                raise ValueError
        if "min_balance" in setting:
            setting["min_balance"] = float(setting["min_balance"])
            if not math.isfinite(setting["min_balance"]):
                raise ValueError
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Ungültiger Wert für GPIO-Pin (0–27) oder Mindestguthaben")
    fuel.validate_settings(setting)
    vouchers.validate_settings(setting)
    # Lesen, ändern, schreiben am Stück: zwei kurz nacheinander geklickte Schalter überschrieben sich sonst
    with _settings_update_lock:
        existing = _read_settings()
        existing.pop("demo_mode", None)  # wird bei jedem Lesen neu gesetzt, nicht speichern
        existing.update(setting)
        _write_settings(existing)
    # GPIO-Schloss bei Einstellungsänderung neu initialisieren
    if existing.get("lock_enabled") and existing.get("lock_pin"):
        gpio_lock.reinit(int(existing["lock_pin"]), bool(existing.get("lock_active_high", True)))
    else:
        gpio_lock.cleanup()
    # Gästeverkauf-Benutzer automatisch erstellen/löschen (nur wenn guest_enabled explizit gesetzt)
    if "guest_enabled" in setting:
        from models import User
        guest = db.query(User).filter(User.username == "Gästeverkauf").first()
        if setting["guest_enabled"]:
            if not guest:
                db.add(User(username="Gästeverkauf", password=None, rfid=None, ext_memberid=0,
                            role="Mitglied", pos_enabled=True, admin_enabled=False))
                db.commit()
        else:
            # Mit Buchungen bleibt der Benutzer bestehen (Fremdschlüssel, Abrechnung) – die Kasse
            # blendet den Gästeverkauf über guest_enabled aus
            if guest and not db.query(Transaction).filter(Transaction.user_id == guest.id).first():
                db.delete(guest)
                db.commit()
    manager.broadcast_sync("settings_changed")
    return {"status": "ok"}

@router.get("/setup/status")
def setup_status():
    if _DEMO_MODE:
        return {"setup_needed": False}
    s = _read_settings()
    return {"setup_needed": not s.get("setup_complete", False)}

@router.post("/setup")
def complete_setup(data: dict, db: Session = Depends(get_db)):
    if _DEMO_MODE:
        raise HTTPException(status_code=403, detail="Kiosk-Aktivierung ist in der Demo nicht verfügbar")
    s = _read_settings()
    if s.get("setup_complete"):
        raise HTTPException(status_code=403, detail="Setup bereits abgeschlossen")
    club_name = str(data.get("club_name", "")).strip()
    password  = str(data.get("password", ""))
    if not club_name:
        raise HTTPException(status_code=400, detail="Vereinsname darf nicht leer sein")
    if len(password) < 6:
        raise HTTPException(status_code=400, detail="Passwort mindestens 6 Zeichen")
    from models import User
    admin = db.query(User).filter(User.username == "admin").first()
    if admin:
        admin.password = pwd_context.hash(password)
        db.commit()
        _drop_sessions(admin.username)
    s["club_name"]       = club_name
    s["setup_complete"]  = True
    s.setdefault("guest_enabled",    False)
    s.setdefault("rfid_enabled",     False)
    s.setdefault("balance_enabled",  False)
    s.setdefault("lock_enabled",     False)
    s.setdefault("stock_enabled",    False)
    s.setdefault("vereinsflieger_enabled", False)
    _write_settings(s)
    manager.broadcast_sync("settings_changed")
    import socket as _socket
    try:
        _s = _socket.socket(_socket.AF_INET, _socket.SOCK_DGRAM)
        _s.connect(("8.8.8.8", 80))
        local_ip = _s.getsockname()[0]
        _s.close()
    except Exception:
        local_ip = "localhost"
    return {"status": "ok", "local_ip": local_ip}

# Geheimnisse aus settings.json, die GET /settings nie ausliefert
_SECRET_SETTINGS_KEYS = ("kasse_tokens_extra", "fuel_phone_token", "member_phone_token", *report.SECRET_SETTINGS, *backup.SECRET_SETTINGS,
                         *notify.SECRET_SETTINGS, *mailtemplates.SECRET_SETTINGS)

@router.get("/settings")
def get_settings(authorization: Optional[str] = Header(default=None)):
    data = _read_settings()
    # Bereinigt ausliefern, damit ältere Gutscheinarten im Terminal schon das heutige Format haben
    data["voucher_types"] = [c for c in map(vouchers.clean_voucher_type, data.get("voucher_types") or []) if c]
    session = _get_session(authorization)
    if not session or session["role"] != "Administrator":
        data.pop("kasse_token", None)
    if not session:
        data.pop("fuel_memberids", None)  # Mitgliedsnummern nur für angemeldete Admins
    for key in _SECRET_SETTINGS_KEYS:
        data.pop(key, None)
    return data

@router.get("/admin/kasse-token")
def get_kasse_token(_: str = Depends(_require_administrator)):
    return {"kasse_token": _read_settings().get("kasse_token", "")}

@router.post("/admin/kasse-token/rotate")
def rotate_kasse_token(db: Session = Depends(get_db), username: str = Depends(_require_administrator)):
    """Erzeugt einen neuen Haupt-Kassen-Token; der alte wird sofort ungültig.
    Der lokale Kiosk holt sich den neuen Token automatisch über /kasse-token-local."""
    settings = _read_settings()
    settings["kasse_token"] = secrets.token_urlsafe(32)
    _write_settings(settings)
    log_activity(db, "edit", "settings", None, "kasse_token", "Haupt-Kassen-Token erneuert", user=username)
    return {"kasse_token": settings["kasse_token"]}

def _public_terminal_token(t: dict) -> dict:
    return {"id": t["id"], "name": t["name"], "created_at": t.get("created_at"),
            "token_hint": t["token"][-6:]}

@router.get("/admin/kasse-tokens")
def list_kasse_tokens(_: str = Depends(_require_administrator)):
    """Zusätzliche Terminal-Tokens (ohne Klartext-Token)."""
    return [_public_terminal_token(t) for t in _read_settings().get("kasse_tokens_extra", [])]

@router.post("/admin/kasse-tokens")
def create_kasse_token(body: schemas.KasseTokenCreate, username: str = Depends(_require_administrator)):
    """Erzeugt einen neuen Kassen-Token für ein weiteres Terminal. Klartext wird nur einmal zurückgegeben."""
    name = body.name.strip()[:40]
    if not name:
        raise HTTPException(status_code=400, detail="Name des Terminals fehlt")
    settings = _read_settings()
    tokens = settings.get("kasse_tokens_extra", [])
    if any(t["name"].lower() == name.lower() for t in tokens):
        raise HTTPException(status_code=400, detail="Ein Terminal mit diesem Namen existiert bereits")
    entry = {
        "id": secrets.token_hex(8),
        "name": name,
        "token": secrets.token_urlsafe(32),
        "created_at": datetime.now().isoformat(timespec="seconds"),
    }
    tokens.append(entry)
    settings["kasse_tokens_extra"] = tokens
    _write_settings(settings)
    logger.info(f"Kassen-Token für Terminal '{name}' erstellt von {username}")
    return {**_public_terminal_token(entry), "kasse_token": entry["token"]}

@router.delete("/admin/kasse-tokens/{token_id}")
def delete_kasse_token(token_id: str, username: str = Depends(_require_administrator)):
    settings = _read_settings()
    tokens = settings.get("kasse_tokens_extra", [])
    remaining = [t for t in tokens if t["id"] != token_id]
    if len(remaining) == len(tokens):
        raise HTTPException(status_code=404, detail="Terminal-Token nicht gefunden")
    settings["kasse_tokens_extra"] = remaining
    _write_settings(settings)
    logger.info(f"Kassen-Token {token_id} widerrufen von {username}")
    return {"ok": True}

KIOSK_SECRET_FILE = ".kiosk_secret"

def _kiosk_secret() -> str:
    """Lokales Geheimnis für den Kiosk-Autosetup. run-kiosk.sh liest die Datei und übergibt
    den Wert im URL-Fragment; über Tunnel oder Proxy eintreffende Anfragen kennen ihn nicht."""
    try:
        with open(KIOSK_SECRET_FILE, encoding="utf-8") as f:
            secret = f.read().strip()
        if secret:
            return secret
    except FileNotFoundError:
        pass
    secret = secrets.token_urlsafe(32)
    fd = os.open(KIOSK_SECRET_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(secret)
    return secret

@router.get("/kasse-token-local")
def get_kasse_token_local(request: Request, x_kiosk_secret: Optional[str] = Header(default=None)):
    """Gibt den Kassen-Token nur an den lokalen Kiosk zurück (für Kiosk-Autosetup).
    Loopback allein reicht nicht: auch Tunnel- und Proxy-Verbindungen kommen von 127.0.0.1."""
    if request.client.host not in ("127.0.0.1", "::1"):
        raise HTTPException(status_code=403, detail="Nur von localhost erlaubt")
    if not x_kiosk_secret or not secrets.compare_digest(x_kiosk_secret, _kiosk_secret()):
        raise HTTPException(status_code=403, detail="Kiosk-Geheimnis fehlt oder ist falsch")
    token = _read_settings().get("kasse_token", "")
    if not token:
        raise HTTPException(status_code=404, detail="Kein Kassen-Token konfiguriert")
    return {"kasse_token": token}

# Geheimnisse gehen nur maskiert ans Frontend; POST /env ignoriert den Platzhalter beim Speichern
_MASKED_ENV_KEYS: set = {
    "VEREINSFLIEGER_PASSWORD", "VEREINSFLIEGER_APPKEY", "SUMUP_API_KEY",
    "SMTP_PASSWORD",
}

_MASK_SENTINEL = "***"

_VFL_ENV_RENAMES = {
    "VFL_USERNAME": "VEREINSFLIEGER_USERNAME",
    "VFL_PASSWORD": "VEREINSFLIEGER_PASSWORD",
    "VFL_APPKEY":   "VEREINSFLIEGER_APPKEY",
    "VFL_CID":      "VEREINSFLIEGER_CID",
    "VFL_ACC":      "VEREINSFLIEGER_ACC",
    "VFL_SPHERE":   "VEREINSFLIEGER_SPHERE",
}

def _migrate_env_file() -> None:
    """Benennt VFL_*-Keys in .env einmalig zu VEREINSFLIEGER_* um."""
    try:
        with open(".env", "r", encoding="utf-8") as f:
            content = f.read()
    except FileNotFoundError:
        return
    new_content = content
    changed = False
    for old, new in _VFL_ENV_RENAMES.items():
        if f"{old}=" in new_content and f"{new}=" not in new_content:
            new_content = new_content.replace(f"{old}=", f"{new}=")
            changed = True
    if changed:
        with open(".env", "w", encoding="utf-8") as f:
            f.write(new_content)
        load_dotenv(override=True)

_migrate_env_file()

def _read_env_file() -> dict[str, str]:
    result: dict[str, str] = {}
    try:
        with open(".env", "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    key, _, val = line.partition("=")
                    result[key.strip()] = val.strip()
    except FileNotFoundError:
        pass
    return result

@router.get("/env")
def get_env_config(_: str = Depends(_require_administrator)):
    raw = _read_env_file()
    return {
        k: (_MASK_SENTINEL if k in _MASKED_ENV_KEYS and v else v)
        for k, v in raw.items()
    }

@router.get("/env/reveal/{key}")
def reveal_env_secret(key: str, db: Session = Depends(get_db), username: str = Depends(_require_administrator)):
    """Klartext eines maskierten Werts – nur auf ausdrücklichen Klick („Anzeigen“), protokolliert."""
    if key not in _MASKED_ENV_KEYS:
        raise HTTPException(status_code=404, detail="Unbekannter Schlüssel")
    log_activity(db, "reveal", "settings", None, key, f"Zugangsdaten angezeigt: {key}", user=username)
    return {"value": _read_env_file().get(key, "")}

# Nur diese Schlüssel sind über das Admin-Panel änderbar. .env wird auch von systemd
# (EnvironmentFile) und von Shell-Skripten gelesen; beliebige Schlüssel wie BASH_ENV,
# LD_PRELOAD, PATH oder SERVICE_NAME würden sonst Code auf dem Pi ausführen lassen.
_EDITABLE_ENV_KEYS: set = {
    "VEREINSFLIEGER_USERNAME", "VEREINSFLIEGER_PASSWORD", "VEREINSFLIEGER_APPKEY",
    "VEREINSFLIEGER_CID", "VEREINSFLIEGER_ACC", "VEREINSFLIEGER_SPHERE",
    "SUMUP_API_KEY", "SUMUP_MERCHANT_CODE", "SUMUP_TERMINAL_ID",
    "KIOSK_SCALE",
    "SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM", "SMTP_SECURITY",
}

# Werte, die Shell-Skripte weiterverarbeiten, bekommen ein festes Format
_ENV_VALUE_PATTERNS: dict = {
    "KIOSK_SCALE": r"(\d+(\.\d+)?)?",
    "SMTP_PORT": r"\d{0,5}",
    "SMTP_SECURITY": r"(starttls|ssl|none)?",
}

@router.post("/env")
def update_env_config(data: dict, _: str = Depends(_require_administrator)):
    merged = _read_env_file()
    for key, val in data.items():
        key = str(key).strip().upper()
        val = str(val).strip()
        if val == _MASK_SENTINEL:
            continue
        if key not in _EDITABLE_ENV_KEYS:
            raise HTTPException(status_code=400, detail=f"Schlüssel nicht erlaubt: {key[:40]}")
        pattern = _ENV_VALUE_PATTERNS.get(key)
        if not val.isprintable() or (pattern and not re.fullmatch(pattern, val)):
            raise HTTPException(status_code=400, detail=f"Ungültiger Wert für {key}")
        merged[key] = val
    lines = ["# Vereinsflieger & Integrationen Zugangsdaten"]
    for key, val in merged.items():
        lines.append(f"{key}={val}")
    with open(".env", "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    for key in _EDITABLE_ENV_KEYS:
        if key in merged:
            os.environ[key] = merged[key]
    return {"status": "ok"}

@router.get("/vereinsflieger/test")
def test_vereinsflieger_connection(_: str = Depends(_require_administrator)):
    if _DEMO_MODE:
        return {"ok": True}
    try:
        token = get_vereinsflieger_token()
        if not token:
            raise HTTPException(status_code=502, detail="Kein Token erhalten")
        return {"ok": True}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=502, detail=str(e))

@router.get("/sumup/test")
def test_sumup_connection(_: str = Depends(_require_administrator)):
    if _DEMO_MODE:
        return {"ok": True, "merchant_code": "DEMO123", "email": "demo@vereinskantine.de"}
    import sumup as su
    key = os.getenv("SUMUP_API_KEY", "")
    if not key:
        raise HTTPException(status_code=400, detail="SUMUP_API_KEY nicht konfiguriert")
    try:
        resp = requests.get(
            f"{su.SUMUP_API}/v0.1/me",
            headers={"Authorization": f"Bearer {key}"},
            timeout=8,
        )
        resp.raise_for_status()
        data = resp.json()
        return {"ok": True, "merchant_code": data.get("merchant_profile", {}).get("merchant_code", ""), "email": data.get("email", "")}
    except Exception as e:
        raise HTTPException(status_code=502, detail=str(e))
