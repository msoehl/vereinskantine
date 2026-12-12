from fastapi import FastAPI, HTTPException, Depends, Request, BackgroundTasks, Header, UploadFile, File, WebSocket, WebSocketDisconnect
from contextlib import asynccontextmanager
from types import SimpleNamespace
import copy
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, StreamingResponse, JSONResponse, HTMLResponse
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from starlette.background import BackgroundTask
from sqlalchemy.orm import Session
import database
from database import get_db, engine, SessionLocal
import models, schemas
from models import Product, ActivityLog, get_local_now
from models import Transaction, TransactionItem
from datetime import datetime, timedelta, timezone
import os
import sys
import requests
import json
import math
import re
import hashlib
import logging
import secrets
import subprocess
import sqlite3 as _sqlite3
import tempfile
import asyncio
import threading
import time
from logging.handlers import RotatingFileHandler
from dotenv import load_dotenv
from typing import Dict, Any, Optional, cast
from sqlalchemy import func as sql_func

from passlib.context import CryptContext

# password hashing (use pbkdf2_sha256 to avoid bcrypt native backend issues in CI/tests)
pwd_context = CryptContext(schemes=["pbkdf2_sha256"], deprecated="auto")

# business modules
import gpio_lock
from vereinsflieger import get_vereinsflieger_token
from services import (
    adjust_balance,
    process_transaction,
    monthly_spent,
    refresh_stock_from_vereinsflieger,
    import_users_from_vereinsflieger,
    sync_articles_from_vereinsflieger,
)
import sumup as _sumup
import fuel
import vouchers
import report
import backup
import notify
import mailtemplates
import events
import vf_queue

load_dotenv()

# ── Logging in Datei ──────────────────────────────────────────────────────────
LOG_FILE = "kantine.log"
_log_handler = RotatingFileHandler(LOG_FILE, maxBytes=500_000, backupCount=2, encoding="utf-8")
_log_handler.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s"))
for _ln in ("kantine", "uvicorn", "uvicorn.access", "uvicorn.error"):
    _l = logging.getLogger(_ln)
    _l.setLevel(logging.INFO)
    _l.addHandler(_log_handler)
logger = logging.getLogger("kantine")

# ── Version (Release-Tag, sonst Git-Commit-Hash) ─────────────────────────────
# VERSION wird vom Updater geschrieben und hat Vorrang: der Git-Stand bleibt nach einem Update alt
try:
    with open(os.path.join(os.path.dirname(__file__), "..", "VERSION"), encoding="utf-8") as _vf:
        APP_VERSION = _vf.read().strip()
except OSError:
    try:
        APP_VERSION = subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=os.path.dirname(__file__),
            stderr=subprocess.DEVNULL,
        ).decode().strip()
    except Exception:
        APP_VERSION = "unbekannt"

_GITHUB_REPO = "msoehl/vereinskantine"

# ── Laufzeit-State ───────────────────────────────────────────────────────────
# Laufzeit über die monotone Uhr messen: Der Pi hat keine Hardware-Uhr und startet mit der
# Zeit vom letzten Herunterfahren – springt die Uhr nach dem NTP-Sync, wäre die Uptime falsch.
_app_start_monotonic = time.monotonic()


def _uptime_seconds() -> int:
    return int(time.monotonic() - _app_start_monotonic)
heartbeat_store: dict[str, dict] = {}   # name → {name, ip, last_seen}
_kasse_reload_ts: float = 0.0           # Timestamp des letzten Reload-Signals
_active_sessions: dict[str, dict] = {}  # sha256(token) → {"username": str, "role": str, "last_seen": float}
_login_attempts: dict[str, dict] = {}   # ip → {"count": int, "locked_until": float}

# RFID-Capture: Admin aktiviert Modus, Kasse liefert gescannte RFID
_rfid_capture: dict = {"active": False, "result": None, "expires": 0.0}

# Doppelkauf-Schutz: user_id → (timestamp, items_hash)
_last_transaction: dict[int, tuple[float, str]] = {}

_DEMO_MODE = os.environ.get("DEMO_MODE") == "1"
_demo_checkouts: dict[str, float] = {}  # checkout_id → created_at (für simuliertes PENDING→PAID)
# EAN-Capture: Admin aktiviert Modus, Kasse liefert gescannten Barcode
_ean_capture: dict = {"active": False, "result": None, "expires": 0.0}

# ── Thread-Locks ──────────────────────────────────────────────────────────────
_settings_lock  = threading.Lock()   # schützt settings.json Lese-/Schreibzugriffe
_settings_update_lock = threading.Lock()  # eine Änderung der Einstellungen nach der anderen
_sessions_lock  = threading.Lock()   # schützt _active_sessions + _login_attempts
_rfid_lock      = threading.Lock()   # schützt _rfid_capture
_ean_lock       = threading.Lock()   # schützt _ean_capture
_last_tx_lock   = threading.Lock()   # schützt _last_transaction (Doppelkauf-Schutz)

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

DEFAULT_SETTINGS: dict = {
    "club_name": "",
    "setup_complete": False,
    "vereinsflieger_enabled": False,
    "guest_enabled": False,
    "guest_cash_enabled": True,
    "guest_member_price_enabled": False,
    "rfid_enabled": False,
    "lock_enabled": False,
    "lock_pin": 17,
    "lock_active_high": True,
    "stock_enabled": False,
    "balance_enabled": False,
    "min_balance": 0,
    "screensaver_icon": "🍺",
    "auto_update_enabled": False,
    **fuel.DEFAULT_SETTINGS,
    **vouchers.DEFAULT_SETTINGS,
    **report.DEFAULT_SETTINGS,
    **backup.DEFAULT_SETTINGS,
    **notify.DEFAULT_SETTINGS,
    **mailtemplates.DEFAULT_SETTINGS,
    **events.DEFAULT_SETTINGS,
    **vf_queue.DEFAULT_SETTINGS,
}


models.Base.metadata.create_all(bind=engine)

def _migrate_restored_database() -> None:
    """Bringt eine wiederhergestellte, womöglich ältere Datenbank auf den jetzigen Stand."""
    engine.dispose()
    raw = engine.raw_connection()
    try:
        database._run_migrations(raw)
    finally:
        raw.close()
    models.Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        _migrate_db(db)
    finally:
        db.close()


def _logout_all() -> None:
    with _sessions_lock:
        _active_sessions.clear()
    manager.broadcast_sync("users_changed")
    manager.broadcast_sync("products_changed")


def _migrate_db(db: Session):
    """Fügt neue Spalten zur users-Tabelle hinzu (SQLite-kompatibel)."""
    from sqlalchemy import text
    migrations = [
        "ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'Mitglied'",
        "ALTER TABLE users ADD COLUMN pos_enabled BOOLEAN NOT NULL DEFAULT 1",
        "ALTER TABLE users ADD COLUMN admin_enabled BOOLEAN NOT NULL DEFAULT 0",
        "ALTER TABLE products ADD COLUMN guest_price REAL",
        "ALTER TABLE transactions ADD COLUMN comment TEXT",
        "ALTER TABLE categories ADD COLUMN sort_order INTEGER DEFAULT 0",
        "ALTER TABLE products ADD COLUMN sort_order INTEGER DEFAULT 0",
        "ALTER TABLE users ADD COLUMN kassen_pin TEXT",
        "ALTER TABLE products ADD COLUMN image_url TEXT",
        "ALTER TABLE products ADD COLUMN ean TEXT",
        "ALTER TABLE products ADD COLUMN stock INTEGER",
        "ALTER TABLE products ADD COLUMN guest_only BOOLEAN NOT NULL DEFAULT 0",
        "ALTER TABLE users ADD COLUMN balance REAL NOT NULL DEFAULT 0.0",
        "ALTER TABLE users ADD COLUMN monthly_budget_limit REAL",
        "ALTER TABLE users ADD COLUMN max_overdraft REAL",
        "ALTER TABLE products ADD COLUMN freedrink_kast_ids TEXT",
        "ALTER TABLE products ADD COLUMN deleted_at DATETIME",
        "ALTER TABLE transactions ADD COLUMN username TEXT",
        "ALTER TABLE vouchers ADD COLUMN buyer_firstname TEXT",
        "ALTER TABLE vouchers ADD COLUMN buyer_lastname TEXT",
        "ALTER TABLE vouchers ADD COLUMN vf_status INTEGER",
        "ALTER TABLE vouchers ADD COLUMN vf_error TEXT",
        "ALTER TABLE vouchers ADD COLUMN redeemed_by TEXT",
        "ALTER TABLE vouchers ADD COLUMN valid_years INTEGER",
        "ALTER TABLE vouchers ADD COLUMN zipcode TEXT",
        "ALTER TABLE vouchers ADD COLUMN town TEXT",
        "ALTER TABLE users ADD COLUMN email TEXT",
        "ALTER TABLE users ADD COLUMN mail_lowbalance BOOLEAN NOT NULL DEFAULT 1",
        "ALTER TABLE users ADD COLUMN mail_statement BOOLEAN NOT NULL DEFAULT 1",
        "ALTER TABLE users ADD COLUMN lowbalance_warned BOOLEAN NOT NULL DEFAULT 0",
        "ALTER TABLE users ADD COLUMN statement_month TEXT",
        "ALTER TABLE events ADD COLUMN track_stock BOOLEAN NOT NULL DEFAULT 0",
        "ALTER TABLE events ADD COLUMN code TEXT",
        "ALTER TABLE transactions ADD COLUMN balance_charged BOOLEAN",
        "ALTER TABLE transaction_items ADD COLUMN stock_deducted INTEGER",
        "ALTER TABLE event_items ADD COLUMN stock INTEGER",
        "ALTER TABLE event_sale_lines ADD COLUMN item_id INTEGER",
    ]
    for sql in migrations:
        try:
            db.execute(text(sql))
            db.commit()
        except Exception as e:
            db.rollback()
            msg = str(e).lower()
            if "already exists" not in msg and "duplicate column" not in msg:
                logger.warning(f"Migration fehlgeschlagen [{sql[:60]}]: {e}")
    # Benutzernamen in ältere Buchungen nachtragen (für Benutzer, die es noch gibt)
    try:
        db.execute(text(
            "UPDATE transactions SET username = (SELECT username FROM users WHERE users.id = transactions.user_id) "
            "WHERE username IS NULL"
        ))
        db.commit()
    except Exception as e:
        db.rollback()
        logger.warning(f"Benutzernamen in Buchungen nachtragen fehlgeschlagen: {e}")

@asynccontextmanager
async def lifespan(_: FastAPI):
    global _event_loop
    _event_loop = asyncio.get_running_loop()
    if not os.path.exists("settings.json"):
        with open("settings.json", "w", encoding="utf-8") as _sf:
            json.dump(DEFAULT_SETTINGS, _sf, ensure_ascii=False)
        logger.info("settings.json mit Standardwerten angelegt")
    db = SessionLocal()
    try:
        _migrate_db(db)
        if db.query(models.Category).count() == 0:
            db.add_all([
                models.Category(name="Getränke", color="#3b82f6"),
                models.Category(name="Snacks",   color="#f97316"),
                models.Category(name="Eis",      color="#a855f7"),
            ])
            db.commit()
        # Initialisiere sort_order für bestehende Kategorien (falls alle 0)
        cats_unsorted = db.query(models.Category).all()
        if cats_unsorted and all(c.sort_order == 0 for c in cats_unsorted):
            for i, cat in enumerate(cats_unsorted):
                cat.sort_order = i
            db.commit()
        # Initialisiere sort_order für bestehende Produkte (falls alle 0)
        prods_unsorted = db.query(models.Product).all()
        if prods_unsorted and all(p.sort_order == 0 for p in prods_unsorted):
            for i, p in enumerate(prods_unsorted):
                p.sort_order = i
            db.commit()
        # Ensure pool rows exist for all categories
        for cat in db.query(models.Category).all():
            if not db.query(models.FreedrinkPool).filter_by(category=cat.name).first():
                db.add(models.FreedrinkPool(category=cat.name, count=0))
        db.commit()
        # terminal_names.json → DB migrieren (einmalig)
        _tn_file = "terminal_names.json"
        if os.path.exists(_tn_file):
            try:
                with open(_tn_file, "r", encoding="utf-8") as _f:
                    _tn_data: dict = json.load(_f)
                for _tech_name, _disp_name in _tn_data.items():
                    if not db.get(models.TerminalName, _tech_name):
                        db.add(models.TerminalName(name=_tech_name, display_name=_disp_name))
                db.commit()
                os.remove(_tn_file)
                logger.info(f"terminal_names.json nach DB migriert ({len(_tn_data)} Einträge)")
            except Exception as _e:
                logger.warning(f"terminal_names.json Migration fehlgeschlagen: {_e}")
        # GPIO-Schloss initialisieren
        try:
            with open("settings.json", encoding="utf-8") as _sf:
                _s = json.load(_sf)
            if _s.get("lock_enabled") and _s.get("lock_pin"):
                gpio_lock.init(int(_s["lock_pin"]), bool(_s.get("lock_active_high", True)))
        except Exception as _e:
            logger.warning(f"GPIO-Schloss-Init fehlgeschlagen: {_e}")
        # Standard-Administrator anlegen wenn noch keiner existiert
        admin_exists = db.query(models.User).filter(
            models.User.role == "Administrator",
            models.User.admin_enabled == True,
        ).first()
        if not admin_exists:
            try:
                with open("settings.json", encoding="utf-8") as _sf:
                    _setup_done = bool(json.load(_sf).get("setup_complete"))
            except (FileNotFoundError, ValueError):
                _setup_done = False
            if os.environ.get("DEMO_MODE") == "1":
                default_pw = "admin1234"
            elif not _setup_done:
                # Erstinstallation: bekanntes Passwort, der Einrichtungsassistent ersetzt es
                default_pw = "admin"
            else:
                # Nach der Einrichtung nie wieder ein bekanntes Passwort: zufälliges Wiederherstellungs-
                # passwort, das nur lokal auf dem Pi in einer Datei steht
                default_pw = secrets.token_urlsafe(12)
                fd = os.open(ADMIN_RECOVERY_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                with os.fdopen(fd, "w", encoding="utf-8") as _rf:
                    _rf.write(f"Benutzer: admin\nPasswort: {default_pw}\n")
                logger.warning(f"Kein aktiver Administrator – Wiederherstellungspasswort für 'admin' in {os.path.abspath(ADMIN_RECOVERY_FILE)}")
            existing_admin = db.query(models.User).filter(models.User.username == "admin").first()
            if existing_admin:
                # Benutzername ist eindeutig – vorhandenen "admin" wieder freischalten statt neu anlegen
                existing_admin.role = "Administrator"
                existing_admin.admin_enabled = True
                if not existing_admin.password:
                    existing_admin.password = pwd_context.hash(default_pw)
                db.commit()
                logger.warning("Kein aktiver Administrator vorhanden – Benutzer 'admin' wieder als Administrator freigeschaltet")
            else:
                db.add(models.User(
                    username="admin",
                    password=pwd_context.hash(default_pw),
                    role="Administrator",
                    admin_enabled=True,
                    pos_enabled=False,
                ))
                db.commit()
                logger.info("Standard-Adminbenutzer 'admin' angelegt – Passwort bitte sofort nach dem ersten Login ändern")
        # setup_complete migrieren: fehlt das Feld, prüfen ob Passwort noch default ist
        try:
            with open("settings.json", encoding="utf-8") as _sf:
                _sc = json.load(_sf)
            if "setup_complete" not in _sc:
                _admin = db.query(models.User).filter(models.User.username == "admin").first()
                still_default = _admin and _admin.password and pwd_context.verify("admin", _admin.password)
                _sc["setup_complete"] = not still_default
                _write_settings(_sc)
        except Exception as _e:
            logger.warning(f"setup_complete Migration fehlgeschlagen: {_e}")
        # Kasse-Token generieren falls nicht vorhanden
        try:
            try:
                with open("settings.json", encoding="utf-8") as _sf:
                    _kt = json.load(_sf)
            except (FileNotFoundError, ValueError):
                _kt = {}
            if not _kt.get("kasse_token"):
                _kt["kasse_token"] = secrets.token_urlsafe(32)
                _write_settings(_kt)
        except Exception as _e:
            logger.warning(f"Kasse-Token-Generierung fehlgeschlagen: {_e}")
        # Kiosk-Geheimnis anlegen, bevor run-kiosk.sh es liest
        try:
            _kiosk_secret()
        except Exception as _e:
            logger.warning(f"Kiosk-Geheimnis konnte nicht angelegt werden: {_e}")
    finally:
        db.close()
    _load_sessions()
    yield
    # Geordnetes Beenden (systemd-Restart, Update) → Sitzungen für den nächsten Start sichern
    _save_sessions()
    gpio_lock.cleanup()

app = FastAPI(lifespan=lifespan)


class BodySizeLimitMiddleware:
    """Begrenzt Request-Bodies, bevor FastAPI sie puffert. FastAPI liest JSON und Uploads
    vor den Auth-Abhängigkeiten ein; ohne Limit könnte jeder im Netz den Pi mit großen
    Bodies in Speicher- oder Platznot bringen."""
    DEFAULT_LIMIT = 1 * 1024 * 1024
    UPLOAD_LIMIT = 26 * 1024 * 1024  # Bilder: 25 MB werden in den Routen nochmals geprüft
    UPLOAD_PATHS = re.compile(r"^/(admin/logo|products/\d+/image|import-users/csv|voucher-templates|mail-design/logo)$")
    RESTORE_LIMIT = 100 * 1024 * 1024  # Backup mit Bildern

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        path = scope.get("path", "")
        limit = (self.RESTORE_LIMIT if path == "/admin/restore"
                 else self.UPLOAD_LIMIT if self.UPLOAD_PATHS.match(path) else self.DEFAULT_LIMIT)
        for name, value in scope.get("headers", []):
            if name == b"content-length":
                try:
                    too_large = int(value) > limit
                except ValueError:
                    too_large = True
                if too_large:
                    return await self._reject(send)
        received = 0

        async def limited_receive():
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    raise _BodyTooLarge()
            return message

        try:
            await self.app(scope, limited_receive, send)
        except _BodyTooLarge:
            await self._reject(send)

    @staticmethod
    async def _reject(send):
        body = json.dumps({"detail": "Anfrage zu groß"}).encode()
        await send({"type": "http.response.start", "status": 413,
                    "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]})
        await send({"type": "http.response.body", "body": body})


class _BodyTooLarge(Exception):
    pass


app.add_middleware(BodySizeLimitMiddleware)


@app.exception_handler(RequestValidationError)
async def validation_error_handler(_: Request, exc: RequestValidationError):
    """Wie der FastAPI-Standard, aber ohne die abgelehnte Eingabe zurückzuschicken:
    NaN darin ließe sich nicht als JSON ausgeben (500 statt 422)."""
    errors = [{k: e[k] for k in ("type", "loc", "msg") if k in e} for e in exc.errors()]
    return JSONResponse(status_code=422, content={"detail": jsonable_encoder(errors)})


# ── Datenbank-Snapshot (für Backup-Download) ──────────────────────────

def _sqlite_snapshot(db_path: str) -> str:
    """Konsistente Kopie der laufenden DB per SQLite-Backup-API (ein einfaches Datei-Kopieren
    kann mitten in einem Schreibvorgang landen). Gibt den Pfad der Temp-Datei zurück."""
    with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as tmp:
        tmp_path = tmp.name
    src = _sqlite3.connect(db_path)
    dst = _sqlite3.connect(tmp_path)
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    return tmp_path



@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await manager.connect(ws)
    try:
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        manager.disconnect(ws)

# Webverzeichnis (gebautes Frontend)
web_path = "frontend"

# Assets mounten (CSS, JS, Bilder)
app.mount("/assets", StaticFiles(directory=os.path.join(web_path, "assets")), name="assets")

# Produktbilder
PRODUCT_IMAGES_DIR = "product-images"
os.makedirs(PRODUCT_IMAGES_DIR, exist_ok=True)
app.mount("/product-images", StaticFiles(directory=PRODUCT_IMAGES_DIR), name="product-images")

# Logging helper
def log_activity(db: Session, action_type: str, entity_type: str, entity_id: int | None, entity_name: str | None, description: str, user: str | None = None):
    log_entry = ActivityLog(
        action_type=action_type,
        entity_type=entity_type,
        entity_id=entity_id,
        entity_name=entity_name,
        description=description,
        timestamp=get_local_now(),
        user=user
    )
    db.add(log_entry)
    db.commit()

# index.html nie ungeprüft aus dem Browser-Cache nehmen – sonst lädt der Kiosk nach Updates das alte JS-Bundle
# (die Assets selbst haben Content-Hashes und dürfen gecacht werden)
_INDEX_HEADERS = {"Cache-Control": "no-cache"}

# index.html für /
@app.get("/")
async def serve_index():
    return FileResponse(os.path.join(web_path, "index.html"), headers=_INDEX_HEADERS)

# Vereinslogo liegt außerhalb von frontend/ – das wird bei jedem Update/Build überschrieben
BRANDING_DIR = "branding"
_LOGO_TYPES = {".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg"}


def _custom_logo_path() -> Optional[str]:
    for ext in _LOGO_TYPES:
        path = os.path.join(BRANDING_DIR, f"logo{ext}")
        if os.path.exists(path):
            return path
    return None


def _logo_response():
    custom = _custom_logo_path()
    if custom:
        media_type = _LOGO_TYPES[os.path.splitext(custom)[1]]
        # no-cache: ein neu hochgeladenes Logo soll ohne Browser-Cache-Leeren erscheinen
        return FileResponse(custom, media_type=media_type, headers={"Cache-Control": "no-cache"})
    logo_path = os.path.join(web_path, "logo-icon.svg")
    if os.path.exists(logo_path):
        return FileResponse(logo_path, media_type="image/svg+xml")
    return FileResponse(os.path.join(web_path, "assets", "logo-icon.svg"), media_type="image/svg+xml")

@app.get("/logo-icon.svg")
async def serve_logo():
    return _logo_response()

# PWA: "Zum Home-Bildschirm" startet die Kasse im Vollbild (z.B. iPad als Kiosk)
@app.get("/manifest.webmanifest")
async def serve_manifest():
    return FileResponse(os.path.join(web_path, "manifest.webmanifest"), media_type="application/manifest+json", headers=_INDEX_HEADERS)

_PHONE_MANIFESTS = {"/tanken": "/manifest-tanken.webmanifest", "/fest": "/manifest-fest.webmanifest"}

@app.get("/manifest-tanken.webmanifest")
async def serve_manifest_tanken():
    return FileResponse(os.path.join(web_path, "manifest-tanken.webmanifest"), media_type="application/manifest+json", headers=_INDEX_HEADERS)

@app.get("/manifest-fest.webmanifest")
async def serve_manifest_fest():
    return FileResponse(os.path.join(web_path, "manifest-fest.webmanifest"), media_type="application/manifest+json", headers=_INDEX_HEADERS)

@app.get("/icon-{page}-{size}.png")
async def serve_phone_icon(page: str, size: int):
    if page not in ("fest", "tanken") or size not in (180, 512):
        raise HTTPException(status_code=404, detail="Not found")
    return FileResponse(os.path.join(web_path, f"icon-{page}-{size}.png"), media_type="image/png")

@app.get("/apple-touch-icon.png")
async def serve_apple_touch_icon():
    return FileResponse(os.path.join(web_path, "apple-touch-icon.png"), media_type="image/png")

@app.get("/icon-512.png")
async def serve_icon_512():
    return FileResponse(os.path.join(web_path, "icon-512.png"), media_type="image/png")

@app.get("/favicon.svg")
async def serve_favicon():
    return _logo_response()

@app.get("/favicon.ico")
async def serve_favicon_ico():
    ico_path = os.path.join(web_path, "favicon.ico")
    if os.path.exists(ico_path):
        return FileResponse(ico_path, media_type="image/x-icon")
    return _logo_response()

@app.post("/admin/logo")
async def upload_logo(file: UploadFile = File(...), _: str = Depends(_require_administrator)):
    import re as _re
    ext = os.path.splitext(file.filename or "")[1].lower()
    if ext not in _LOGO_TYPES:
        raise HTTPException(status_code=400, detail="Nur SVG, PNG und JPG erlaubt.")
    contents = await file.read()
    if len(contents) > 25 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Datei zu groß (max. 25 MB).")
    if ext == ".svg":
        svg_text = contents.decode("utf-8", errors="ignore").lower()
        if _re.search(r"<script|<foreignobject|javascript:|\son[a-z]+\s*=", svg_text):
            raise HTTPException(status_code=400, detail="SVG enthält unzulässige Inhalte.")
    else:
        try:
            from PIL import Image
            import io as _io
            Image.open(_io.BytesIO(contents)).verify()
        except Exception:
            raise HTTPException(status_code=400, detail="Ungültige oder beschädigte Bilddatei.")
    os.makedirs(BRANDING_DIR, exist_ok=True)
    for old_ext in _LOGO_TYPES:  # Logo in anderem Format ersetzen
        old_path = os.path.join(BRANDING_DIR, f"logo{old_ext}")
        if old_ext != ext and os.path.exists(old_path):
            os.remove(old_path)
    with open(os.path.join(BRANDING_DIR, f"logo{ext}"), "wb") as f:
        f.write(contents)
    return {"status": "ok"}

@app.post("/products/{product_id}/image")
async def upload_product_image(product_id: int, file: UploadFile = File(...), db: Session = Depends(get_db), _: str = Depends(_require_admin)):
    product = db.query(models.Product).filter(models.Product.id == product_id, models.Product.deleted_at == None).first()
    if not product:
        raise HTTPException(status_code=404, detail="Produkt nicht gefunden")
    allowed = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tiff", ".tif"}
    ext = os.path.splitext(file.filename or "")[1].lower()
    if ext not in allowed:
        raise HTTPException(status_code=400, detail="Nur PNG, JPG, WebP, GIF und BMP erlaubt.")
    contents = await file.read()
    if len(contents) > 25 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Datei zu groß (max. 25 MB).")
    # Bild in WebP konvertieren und auf max. 1200×1200 px begrenzen
    try:
        from PIL import Image as _PILImage
        import io as _io
        img = _PILImage.open(_io.BytesIO(contents))
        if img.mode in ("P", "LA"):
            img = img.convert("RGBA")
        elif img.mode not in ("RGB", "RGBA", "L"):
            img = img.convert("RGB")
        if img.width > 1200 or img.height > 1200:
            img.thumbnail((1200, 1200), _PILImage.LANCZOS)
        buf = _io.BytesIO()
        img.save(buf, format="WEBP", quality=85)
        buf.seek(0)
        output = buf.read()
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Bild konnte nicht verarbeitet werden: {exc}")
    # Alte Datei löschen falls vorhanden
    if product.image_url:
        old_path = os.path.join(PRODUCT_IMAGES_DIR, os.path.basename(product.image_url.split("?")[0]))  # ohne ?v=-Cache-Buster
        if os.path.exists(old_path):
            os.remove(old_path)
    filename = f"{product_id}.webp"
    filepath = os.path.join(PRODUCT_IMAGES_DIR, filename)
    with open(filepath, "wb") as f:
        f.write(output)
    import time as _time
    product.image_url = f"/product-images/{filename}?v={int(_time.time())}"
    db.commit()
    await manager.broadcast("products_changed")
    return {"image_url": product.image_url}

@app.delete("/products/{product_id}/image")
def delete_product_image(product_id: int, db: Session = Depends(get_db), _: str = Depends(_require_admin)):
    product = db.query(models.Product).filter(models.Product.id == product_id, models.Product.deleted_at == None).first()
    if not product:
        raise HTTPException(status_code=404, detail="Produkt nicht gefunden")
    if product.image_url:
        old_path = os.path.join(PRODUCT_IMAGES_DIR, os.path.basename(product.image_url.split("?")[0]))  # ohne ?v=-Cache-Buster
        if os.path.exists(old_path):
            os.remove(old_path)
        product.image_url = None
        db.commit()
    manager.broadcast_sync("products_changed")
    return {"status": "ok"}

@app.get("/status")
def read_status():
    return {"message": "Kantinen-Backend läuft"}

@app.get("/status/info")
def get_status_info(db: Session = Depends(get_db), authorization: Optional[str] = Header(default=None)):
    base = {
        "uptime_start": (datetime.now(timezone.utc) - timedelta(seconds=_uptime_seconds())).isoformat(),
        "version": APP_VERSION,
    }
    # Ohne Anmeldung nur Lebenszeichen (Health-Check von start-kantine.sh),
    # Umsatz und Zählungen nur für das Admin-Panel
    if not _get_session(authorization):
        return base
    today_start = datetime.now(timezone.utc).astimezone().replace(hour=0, minute=0, second=0, microsecond=0)
    transactions_today = db.query(Transaction).filter(Transaction.timestamp >= today_start).count()
    revenue_today = db.query(sql_func.sum(Transaction.total)).filter(
        Transaction.timestamp >= today_start
    ).scalar() or 0.0
    return {
        **base,
        "products_count": db.query(models.Product).filter(models.Product.deleted_at == None).count(),
        "users_count": db.query(models.User).filter(models.User.username != "Gästeverkauf").count(),
        "transactions_today": transactions_today,
        "revenue_today": float(revenue_today),
        "has_freedrink_products": db.query(models.Product).filter(models.Product.is_freedrink == True, models.Product.deleted_at == None).count() > 0,
    }

LOW_STOCK_THRESHOLD = 5

@app.get("/status/alerts")
def get_alerts(db: Session = Depends(get_db), _: str = Depends(_require_admin)):
    alerts = []
    settings = _read_settings()

    if settings.get("balance_enabled"):
        neg_users = db.query(models.User).filter(
            models.User.balance < 0,
            models.User.pos_enabled == True,
            models.User.username != "Gästeverkauf",
        ).order_by(models.User.balance).all()
        if neg_users:
            alerts.append({
                "type": "negative_balance",
                "severity": "error",
                "title": "Negatives Guthaben",
                "message": f"{len(neg_users)} Mitglied{'er' if len(neg_users) > 1 else ''} {'haben' if len(neg_users) > 1 else 'hat'} negatives Guthaben",
                "items": [f"{u.username}: {u.balance:+.2f} €" for u in neg_users],
            })

    if settings.get("stock_enabled"):
        low_products = db.query(models.Product).filter(
            models.Product.stock != None,
            models.Product.stock <= LOW_STOCK_THRESHOLD,
            models.Product.deleted_at == None,
        ).order_by(models.Product.stock).all()
        if low_products:
            alerts.append({
                "type": "low_stock",
                "severity": "warning",
                "title": "Niedriger Lagerbestand",
                "message": f"{len(low_products)} Produkt{'e' if len(low_products) > 1 else ''} {'haben' if len(low_products) > 1 else 'hat'} niedrigen Bestand",
                "items": [f"{p.name}: noch {p.stock} Stück" for p in low_products],
            })

    return alerts

@app.post("/heartbeat")
def post_heartbeat(data: dict, request: Request, _: None = Depends(_require_kasse_or_admin)):
    name = str(data.get("name") or "KantinenUI")[:64]
    ip   = str(data.get("ip") or (request.client.host if request.client else "unbekannt"))[:45]
    heartbeat_store[name] = {
        "name": name,
        "ip": ip,
        "last_seen": datetime.now(timezone.utc).isoformat(),
    }
    return {"status": "ok"}

@app.get("/heartbeat")
def get_heartbeats(db: Session = Depends(get_db), _: str = Depends(_require_admin)):
    result = []
    for hb in heartbeat_store.values():
        entry = dict(hb)
        row = db.get(models.TerminalName, hb["name"])
        entry["display_name"] = row.display_name if row else hb["name"]
        result.append(entry)
    return result

@app.patch("/heartbeat/{name}")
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

@app.post("/kasse/reload")
def trigger_kasse_reload(_: str = Depends(_require_administrator)):
    """Sendet ein Reload-Signal an alle Kassen-Terminals."""
    global _kasse_reload_ts
    _kasse_reload_ts = time.time()
    manager.broadcast_sync("reload")
    return {"ts": _kasse_reload_ts}

@app.get("/kasse/reload-signal")
def get_kasse_reload_signal():
    """Gibt den Timestamp des letzten Reload-Signals zurück (von Kasse gepollt)."""
    return {"ts": _kasse_reload_ts}

_pin_attempts: dict[int, dict] = {}
_pin_lock = threading.Lock()


def _check_pin_with_lockout(user_id, pin: str, stored_hash: str, wrong_detail: str) -> None:
    """Prüft einen Kassen-PIN; nach 5 Fehlversuchen 60 s Sperre (gemeinsam für alle PIN-Endpunkte)."""
    now = time.time()
    with _pin_lock:
        entry = _pin_attempts.get(user_id)
        if entry and entry["locked_until"] > now:
            secs = int(entry["locked_until"] - now)
            raise HTTPException(status_code=429, detail=f"Zu viele Fehlversuche – bitte {secs}s warten")
    if not pwd_context.verify(str(pin), stored_hash):
        with _pin_lock:
            rec = _pin_attempts.setdefault(user_id, {"count": 0, "locked_until": 0})
            rec["count"] += 1
            if rec["count"] >= 5:
                rec["locked_until"] = now + 60
                rec["count"] = 0
        raise HTTPException(status_code=401, detail=wrong_detail)
    with _pin_lock:
        _pin_attempts.pop(user_id, None)


@app.post("/kasse/verify-pin")
def verify_kassen_pin(payload: dict, db: Session = Depends(get_db), _: None = Depends(_require_kasse_or_admin)):
    """Prüft den 4-stelligen Kassen-PIN eines Benutzers."""
    user_id = payload.get("user_id")
    db_user = db.get(models.User, user_id)
    if not db_user or not db_user.kassen_pin:
        raise HTTPException(status_code=401, detail="Kein PIN gesetzt")
    _check_pin_with_lockout(db_user.id, payload.get("pin", ""), db_user.kassen_pin, "Falscher PIN")
    return {"ok": True}

@app.post("/kasse/reset-pin")
def reset_kassen_pin(payload: dict, db: Session = Depends(get_db), _: str = Depends(_require_admin)):
    """Setzt den Kassen-PIN eines Benutzers zurück (nur Admin/Verwalter)."""
    user_id = payload.get("user_id")
    db_user = db.get(models.User, user_id)
    if not db_user:
        raise HTTPException(status_code=404, detail="Benutzer nicht gefunden")
    db_user.kassen_pin = None
    db.commit()
    return {"ok": True}

@app.post("/kasse/set-pin")
def set_kassen_pin(payload: dict, db: Session = Depends(get_db), _: None = Depends(_require_kasse_or_admin)):
    """Setzt den Kassen-PIN eines Benutzers (Selbstvergabe, nur von Kasse aufrufbar)."""
    user_id = payload.get("user_id")
    pin = str(payload.get("pin", ""))
    if len(pin) != 4 or not pin.isdigit():
        raise HTTPException(status_code=400, detail="PIN muss genau 4 Ziffern haben")
    db_user = db.get(models.User, user_id)
    if not db_user:
        raise HTTPException(status_code=404, detail="Benutzer nicht gefunden")
    if db_user.kassen_pin:
        raise HTTPException(status_code=409, detail="PIN bereits gesetzt – bitte Admin kontaktieren")
    db_user.kassen_pin = pwd_context.hash(pin)
    db.commit()
    return {"ok": True}

@app.post("/kasse/change-pin")
def change_kassen_pin(payload: dict, db: Session = Depends(get_db), _: None = Depends(_require_kasse_or_admin)):
    """Ändert den Kassen-PIN (Nutzer muss aktuellen PIN bestätigen)."""
    user_id = payload.get("user_id")
    current_pin = str(payload.get("current_pin", ""))
    new_pin = str(payload.get("new_pin", ""))
    if len(new_pin) != 4 or not new_pin.isdigit():
        raise HTTPException(status_code=400, detail="Neuer PIN muss genau 4 Ziffern haben")
    db_user = db.get(models.User, user_id)
    if not db_user or not db_user.kassen_pin:
        raise HTTPException(status_code=404, detail="Kein PIN gesetzt")
    _check_pin_with_lockout(db_user.id, current_pin, db_user.kassen_pin, "Aktueller PIN falsch")
    db_user.kassen_pin = pwd_context.hash(new_pin)
    db.commit()
    return {"ok": True}

@app.post("/admin/stop")
def stop_backend(_: str = Depends(_require_administrator)):
    threading.Timer(0.3, lambda: os._exit(0)).start()
    return {"status": "stopping"}

@app.post("/admin/restart")
def restart_backend(_: str = Depends(_require_administrator)):
    def _restart():
        import time
        time.sleep(2)
        if sys.platform == "win32":
            # Windows: neuen Prozess spawnen (kein systemd vorhanden)
            script_dir = os.path.dirname(os.path.abspath(__file__))
            exe = sys.executable
            cmd = [exe, "-m", "uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
            subprocess.Popen(cmd,
                cwd=script_dir,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                stdin=subprocess.DEVNULL,
                creationflags=subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP,
            )
            _exit_for_restart(0)
        else:
            # Linux: mit Exit-Code 1 beenden → systemd (Restart=on-failure) startet neu
            _exit_for_restart(1)
    threading.Thread(target=_restart, daemon=True).start()
    return {"status": "restarting"}

@app.get("/admin/check-update")
def check_update(_: str = Depends(_require_administrator)):
    """Vergleicht die laufende Version mit dem neuesten GitHub-Release."""
    try:
        res = requests.get(
            f"https://api.github.com/repos/{_GITHUB_REPO}/releases/latest",
            headers={"Accept": "application/vnd.github+json"},
            timeout=8,
        )
        if res.status_code == 404:
            return {"current": APP_VERSION, "latest": None, "update_available": False,
                    "error": "Noch kein Release veröffentlicht."}
        res.raise_for_status()
        latest = res.json()["tag_name"]
    except Exception as e:
        logger.warning(f"Update-Prüfung fehlgeschlagen: {e}")
        return {"current": APP_VERSION, "latest": None, "update_available": False,
                "error": "GitHub ist nicht erreichbar."}
    return {"current": APP_VERSION, "latest": latest, "update_available": latest != APP_VERSION}


def _systemctl(*args: str) -> None:
    """Dienst steuern: per polkit-Regel (neue Installation), sonst über die alte sudoers-Regel."""
    try:
        subprocess.run(["systemctl", "--no-ask-password", *args],
                       check=True, capture_output=True, timeout=15)
    except Exception:
        subprocess.run(["sudo", "-n", "systemctl", *args],
                       check=True, capture_output=True, timeout=15)

@app.post("/admin/trigger-update")
def trigger_update(_: str = Depends(_require_administrator)):
    """Startet kantine-autoupdate.service. Als eigener Dienst überlebt das Script den Neustart des Backends."""
    if sys.platform == "win32":
        raise HTTPException(status_code=400, detail="Updates sind nur auf Linux/Raspberry Pi verfügbar.")
    request_file = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".update-requested")
    with open(request_file, "w", encoding="utf-8"):
        pass
    # Sitzungen vorab sichern – falls der Dienst beim Neustart hart beendet wird
    _save_sessions()
    try:
        _systemctl("start", "--no-block", "kantine-autoupdate.service")
    except Exception as e:
        logger.warning(f"trigger-update fehlgeschlagen: {e}")
        try:
            os.remove(request_file)
        except OSError:
            pass
        raise HTTPException(
            status_code=500,
            detail="Update-Dienst konnte nicht gestartet werden. Führe raspi/install-rpi.sh erneut aus.",
        )
    return {"status": "started"}

@app.post("/admin/restart-kiosk")
def restart_kiosk(_: str = Depends(_require_administrator)):
    if sys.platform == "win32":
        raise HTTPException(status_code=400, detail="Kiosk-Neustart nur auf Linux/Raspberry Pi verfügbar.")
    def _restart():
        subprocess.run(["pkill", "-f", "chromium"], check=False)
        # lwrespawn (Pi OS Desktop) startet den Browser selbst wieder; sonst hier von Hand
        time.sleep(4)
        if subprocess.run(["pgrep", "-f", "chromium"], capture_output=True).returncode == 0:
            return
        script_dir = os.path.dirname(os.path.abspath(__file__))
        kiosk_script = os.path.join(script_dir, "..", "raspi", "run-kiosk.sh")
        home = os.path.expanduser("~")
        runtime = f"/run/user/{os.getuid()}"
        if os.path.exists(f"{runtime}/wayland-0"):
            env = {**os.environ, "XDG_RUNTIME_DIR": runtime, "WAYLAND_DISPLAY": "wayland-0"}
        else:
            env = {**os.environ, "DISPLAY": ":0", "XAUTHORITY": f"{home}/.Xauthority"}
        subprocess.Popen(["bash", kiosk_script], env=env, start_new_session=True,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    threading.Thread(target=_restart, daemon=True).start()
    return {"status": "restarting"}



@app.get("/logs/backend")
def get_backend_logs(lines: int = 150, _: str = Depends(_require_administrator)):
    try:
        with open(LOG_FILE, "r", encoding="utf-8") as f:
            content = f.readlines()
        return {"lines": [l.rstrip() for l in content[-lines:]]}
    except FileNotFoundError:
        return {"lines": ["[Noch keine Logdatei vorhanden — Backend neu starten]"]}


@app.get("/freigetraenke")
def get_freigetraenke(db: Session = Depends(get_db)):
    kast_products = db.query(models.Product).filter(models.Product.is_kast == True, models.Product.deleted_at == None).all()
    kast_keys = {f"kast_{p.id}" for p in kast_products}
    kast_name_map = {f"kast_{p.id}": p.name for p in kast_products}
    pools = db.query(models.FreedrinkPool).all()
    result = []
    for p in pools:
        if p.count > 0:
            result.append({
                "key": p.category,
                "name": kast_name_map.get(p.category, p.category),
                "count": p.count,
            })
    return result

@app.post("/freigetraenke/{key}/reset")
def reset_freigetraenke(key: str, db: Session = Depends(get_db), _: str = Depends(_require_admin)):
    pool = db.query(models.FreedrinkPool).filter_by(category=key).first()
    if pool:
        pool.count = 0
        db.commit()
    manager.broadcast_sync("freigetraenke_changed")
    return {"status": "ok"}

@app.get("/categories", response_model=list[schemas.CategoryOut])
def get_categories(db: Session = Depends(get_db)):
    return db.query(models.Category).order_by(models.Category.sort_order).all()

@app.post("/categories/reorder")
def reorder_categories(names: list[str], db: Session = Depends(get_db), _: str = Depends(_require_admin)):
    for i, name in enumerate(names):
        cat = db.query(models.Category).filter(models.Category.name == name).first()
        if cat:
            cat.sort_order = i
    db.commit()
    manager.broadcast_sync("products_changed")
    return {"status": "ok"}

@app.post("/categories", response_model=schemas.CategoryOut)
def create_category(cat: schemas.CategoryCreate, db: Session = Depends(get_db), _: str = Depends(_require_admin)):
    if db.query(models.Category).filter(models.Category.name == cat.name).first():
        raise HTTPException(status_code=400, detail="Kategorie existiert bereits")
    count = db.query(models.Category).count()
    db_cat = models.Category(name=cat.name, color=cat.color, sort_order=count)
    db.add(db_cat)
    if not db.query(models.FreedrinkPool).filter_by(category=cat.name).first():
        db.add(models.FreedrinkPool(category=cat.name, count=0))
    db.commit()
    db.refresh(db_cat)
    manager.broadcast_sync("products_changed")
    return db_cat

@app.put("/categories/{name}", response_model=schemas.CategoryOut)
def rename_category(name: str, body: schemas.CategoryRename, db: Session = Depends(get_db), _: str = Depends(_require_admin)):
    cat = db.query(models.Category).filter(models.Category.name == name).first()
    if not cat:
        raise HTTPException(status_code=404, detail="Kategorie nicht gefunden")
    new_name = body.name.strip()
    if not new_name:
        raise HTTPException(status_code=400, detail="Name darf nicht leer sein")
    if new_name != name and db.query(models.Category).filter(models.Category.name == new_name).first():
        raise HTTPException(status_code=400, detail="Name bereits vergeben")
    if new_name != name:
        # PK rename: create new, migrate references, delete old
        new_cat = models.Category(name=new_name, color=body.color, sort_order=cat.sort_order)
        db.add(new_cat)
        db.flush()
        db.query(models.Product).filter(models.Product.category == name).update({"category": new_name})
        pool = db.query(models.FreedrinkPool).filter_by(category=name).first()
        if pool:
            new_pool = models.FreedrinkPool(category=new_name, count=pool.count)
            db.add(new_pool)
            db.delete(pool)
        db.delete(cat)
    else:
        cat.color = body.color
        new_cat = cat
    db.commit()
    db.refresh(new_cat)
    manager.broadcast_sync("products_changed")
    return new_cat

@app.delete("/categories/{name}")
def delete_category(name: str, db: Session = Depends(get_db), _: str = Depends(_require_admin)):
    cat = db.query(models.Category).filter(models.Category.name == name).first()
    if not cat:
        raise HTTPException(status_code=404, detail="Kategorie nicht gefunden")
    pool = db.query(models.FreedrinkPool).filter_by(category=name).first()
    if pool:
        db.delete(pool)
    db.delete(cat)
    db.commit()
    manager.broadcast_sync("products_changed")
    return {"message": "Kategorie gelöscht"}


# Per API änderbare Einstellungen (= was die Einstellungsseite speichert). Alles andere –
# setup_complete, kasse_token, Server-Einstellungen – ist bewusst
# ausgenommen: darüber ließe sich sonst das Admin-Passwort zurücksetzen oder fremder Code
# auf den Pi bringen.
_EDITABLE_SETTINGS = {
    "club_name", "vereinsflieger_enabled", "guest_enabled", "rfid_enabled",
    "lock_enabled", "lock_pin", "lock_active_high", "stock_enabled", "balance_enabled",
    "leaderboard_enabled", "min_balance", "screensaver_icon",
    "sumup_enabled", "sumup_terminal_enabled", "sumup_checkout_enabled", "guest_cash_enabled",
    "guest_member_price_enabled", "auto_update_enabled",
    *fuel.EDITABLE_SETTINGS, *vouchers.EDITABLE_SETTINGS, *events.EDITABLE_SETTINGS,
    *vf_queue.EDITABLE_SETTINGS,
}


@app.post("/settings")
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


@app.get("/setup/status")
def setup_status():
    if _DEMO_MODE:
        return {"setup_needed": False}
    s = _read_settings()
    return {"setup_needed": not s.get("setup_complete", False)}


@app.post("/setup")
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


@app.post("/lock/open")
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


@app.post("/lock/close")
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

@app.post("/create_guest")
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

def _read_settings() -> dict:
    with _settings_lock:
        try:
            with open("settings.json", "r", encoding="utf-8") as f:
                data = json.load(f)
        except (FileNotFoundError, ValueError):
            data = dict(DEFAULT_SETTINGS)
            with open("settings.json", "w", encoding="utf-8") as f:
                json.dump(DEFAULT_SETTINGS, f, ensure_ascii=False)
            logger.warning("settings.json fehlte oder war korrupt – Standardwerte geschrieben")
    # Neue Keys aus DEFAULT_SETTINGS einmischen (für bestehende Installationen nach Updates)
    for key, default_val in DEFAULT_SETTINGS.items():
        if key not in data:
            data[key] = copy.deepcopy(default_val)  # Listen nicht mit den Standardwerten teilen
    data["demo_mode"] = os.environ.get("DEMO_MODE") == "1"
    return data


def _write_settings(data: dict) -> None:
    """Thread-sicher settings.json schreiben."""
    with _settings_lock:
        with open("settings.json", "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)

# Geheimnisse aus settings.json, die GET /settings nie ausliefert
_SECRET_SETTINGS_KEYS = ("kasse_tokens_extra", "fuel_phone_token", *report.SECRET_SETTINGS, *backup.SECRET_SETTINGS,
                         *notify.SECRET_SETTINGS, *mailtemplates.SECRET_SETTINGS)


def _xl_safe(value):
    """Neutralisiert Tabellen-Formeln: Texte, die mit = + - @ beginnen, würde Excel/LibreOffice
    sonst als Formel auswerten (Kommentare und Namen kommen teils von der Kasse)."""
    if isinstance(value, str) and value[:1] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + value
    return value


@app.get("/settings")
def get_settings(authorization: Optional[str] = Header(default=None)):
    data = _read_settings()
    session = _get_session(authorization)
    if not session or session["role"] != "Administrator":
        data.pop("kasse_token", None)
    if not session:
        data.pop("fuel_memberids", None)  # Mitgliedsnummern nur für angemeldete Admins
    for key in _SECRET_SETTINGS_KEYS:
        data.pop(key, None)
    return data

@app.get("/admin/kasse-token")
def get_kasse_token(_: str = Depends(_require_administrator)):
    return {"kasse_token": _read_settings().get("kasse_token", "")}


@app.post("/admin/kasse-token/rotate")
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


@app.get("/admin/kasse-tokens")
def list_kasse_tokens(_: str = Depends(_require_administrator)):
    """Zusätzliche Terminal-Tokens (ohne Klartext-Token)."""
    return [_public_terminal_token(t) for t in _read_settings().get("kasse_tokens_extra", [])]


@app.post("/admin/kasse-tokens")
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


@app.delete("/admin/kasse-tokens/{token_id}")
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


@app.get("/kasse-token-local")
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

@app.get("/env")
def get_env_config(_: str = Depends(_require_administrator)):
    raw = _read_env_file()
    return {
        k: (_MASK_SENTINEL if k in _MASKED_ENV_KEYS and v else v)
        for k, v in raw.items()
    }

@app.get("/env/reveal/{key}")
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


@app.post("/env")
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

@app.get("/vereinsflieger/test")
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

@app.post("/import-users/csv")
async def import_users_from_csv(
    request: Request,
    file: UploadFile = File(...),
    col_vorname: str = "Vorname",
    col_nachname: str = "Nachname",
    col_rfid: str = "",
    col_mitgliedsnr: str = "",
    db: Session = Depends(get_db),
    admin_user: str = Depends(_require_administrator),
):
    """CSV-Import für Mitglieder. Spaltenbezeichnungen per Query-Parameter konfigurierbar."""
    import csv
    import io

    content = await file.read()
    try:
        text = content.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = content.decode("latin-1")

    # Trennzeichen aus der Kopfzeile ablesen: deutsches Excel exportiert mit Semikolon
    header = text.split("\n", 1)[0]
    delimiter = max(",;\t", key=header.count)
    reader = csv.DictReader(io.StringIO(text), delimiter=delimiter)
    if reader.fieldnames is None:
        raise HTTPException(status_code=400, detail="CSV-Datei leer oder ohne Kopfzeile")

    created_users: list[str] = []
    skipped: list[str] = []
    mail_column = next((name for name in reader.fieldnames
                        if (name or "").strip().lower() in ("e-mail", "email", "mail", "e-mail-adresse", "emailadresse")), None)

    for row in reader:
        firstname = (row.get(col_vorname) or "").strip()
        lastname = (row.get(col_nachname) or "").strip()
        if not firstname or not lastname:
            skipped.append(str(row))
            continue
        username = f"{firstname} {lastname}"
        rfid = (row.get(col_rfid) or "").strip() if col_rfid else None
        memberid_raw = (row.get(col_mitgliedsnr) or "").strip() if col_mitgliedsnr else None
        memberid: int | None = None
        if memberid_raw:
            try:
                memberid = int(memberid_raw)
            except ValueError:
                pass

        try:
            email = _clean_email(row.get(mail_column)) if mail_column else None
        except HTTPException:
            email = None

        existing = db.query(models.User).filter_by(username=username).first()
        if existing:
            if email and not existing.email:  # fehlende Adresse nachtragen, vorhandene nie überschreiben
                existing.email = email
            skipped.append(username)
            continue
        if rfid and db.query(models.User).filter_by(rfid=rfid).first():
            rfid = None

        db.add(models.User(username=username, rfid=rfid or None, password=None, ext_memberid=memberid, email=email))
        db.flush()  # sonst sieht die Prüfung oben Doppelte innerhalb derselben Datei nicht
        created_users.append(username)

    db.commit()
    log_activity(db, "import", "user", None, None, f'{len(created_users)} Benutzer per CSV importiert', user=admin_user)
    manager.broadcast_sync("users_changed")
    return {"imported": created_users, "skipped": len(skipped)}


@app.get("/sumup/test")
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

@app.get("/products", response_model=list[schemas.ProductOut])
def get_products(db: Session = Depends(get_db)):
    return db.query(models.Product).filter(models.Product.deleted_at == None).order_by(models.Product.sort_order).all()

@app.post("/products/reorder")
def reorder_products(ids: list[int], db: Session = Depends(get_db), _: str = Depends(_require_admin)):
    for i, pid in enumerate(ids):
        prod = db.get(models.Product, pid)
        if prod:
            prod.sort_order = i
    db.commit()
    manager.broadcast_sync("products_changed")
    return {"status": "ok"}

def _claim_product_name_and_ean(db: Session, name: str, ean: Optional[str], exclude_id: Optional[int] = None) -> None:
    """name und ean sind in der DB eindeutig. Gelöschte Produkte geben beides frei (Buchungen
    speichern den Produktnamen selbst); bei aktiven Produkten → 400 statt IntegrityError."""
    from sqlalchemy import or_
    conds = [models.Product.name == name]
    if ean:
        conds.append(models.Product.ean == ean)
    query = db.query(models.Product).filter(or_(*conds))
    if exclude_id is not None:
        query = query.filter(models.Product.id != exclude_id)
    for other in query.all():
        if other.deleted_at is None:
            field = "Name" if other.name == name else "EAN"
            raise HTTPException(status_code=400, detail=f"{field} wird bereits von „{other.name}“ verwendet")
        if other.name == name:
            other.name = f"{other.name} [gelöscht #{other.id}]"
        if ean and other.ean == ean:
            other.ean = None
    db.flush()


@app.post("/products", response_model=schemas.ProductOut)
def create_product(prod: schemas.ProductCreate, request: Request, db: Session = Depends(get_db), admin_user: str = Depends(_require_admin)):
    _claim_product_name_and_ean(db, prod.name, prod.ean)
    count = db.query(models.Product).filter(models.Product.deleted_at == None).count()
    db_item = models.Product(**prod.dict(), sort_order=count)
    db.add(db_item)
    db.commit()
    db.refresh(db_item)
    log_activity(db, "add", "product", db_item.id, db_item.name, f'Produkt "{db_item.name}" mit Preis €{db_item.price:.2f} erstellt', user=admin_user)
    manager.broadcast_sync("products_changed")
    return db_item


@app.put("/products/{id}", response_model=schemas.ProductOut)
def update_product(id: int, product: schemas.ProductUpdate, request: Request, db: Session = Depends(get_db), admin_user: str = Depends(_require_admin)):
    db_product = db.get(Product, id)
    if not db_product or db_product.deleted_at is not None:
        raise HTTPException(status_code=404, detail="Produkt nicht gefunden")
    _claim_product_name_and_ean(db, product.name, product.ean, exclude_id=id)
    for attr, value in product.dict(exclude_unset=True).items():
        setattr(db_product, attr, value)
    db.commit()
    db.refresh(db_product)
    log_activity(db, "edit", "product", db_product.id, db_product.name, f'Produkt "{db_product.name}" (ID: {id}) aktualisiert', user=admin_user)
    manager.broadcast_sync("products_changed")
    return db_product

@app.get("/leaderboard")
def get_leaderboard(
    period: str = "month",
    metric: str = "revenue",
    limit: int = 10,
    db: Session = Depends(get_db),
):
    s = _read_settings()
    if not s.get("leaderboard_enabled", False):
        raise HTTPException(status_code=404, detail="Bestenliste nicht aktiviert")

    from sqlalchemy import func as _func, extract
    from models import User

    query = (
        db.query(
            Transaction.user_id,
            _func.count(Transaction.id).label("purchase_count"),
            _func.sum(Transaction.total).label("total_revenue"),
        )
        .group_by(Transaction.user_id)
    )

    if period == "month":
        now = get_local_now()
        query = query.filter(
            extract("year",  Transaction.timestamp) == now.year,
            extract("month", Transaction.timestamp) == now.month,
        )

    if metric == "revenue":
        query = query.order_by(_func.sum(Transaction.total).desc())
    else:
        query = query.order_by(_func.count(Transaction.id).desc())

    rows = query.limit(limit + 5).all()  # fetch extra to cover filtered-out users

    HIDDEN = {"Gästeverkauf", "admin"}
    result = []
    for row in rows:
        if len(result) >= limit:
            break
        user = db.get(User, row.user_id)
        if not user or user.username in HIDDEN:
            continue
        result.append({
            "username": user.username,
            "revenue": float(row.total_revenue or 0),
            "count": int(row.purchase_count or 0),
        })
    return result


@app.get("/transactions")
def get_transactions(
    month: Optional[str] = None,
    db: Session = Depends(get_db),
    _: str = Depends(_require_admin),
):
    """Liefert Transaktionen, optional gefiltert nach Monat (Format: YYYY-MM)."""
    query = db.query(Transaction).order_by(Transaction.timestamp.desc())
    if month:
        try:
            y, m = int(month[:4]), int(month[5:7])
            month_start = datetime(y, m, 1)
            month_end   = datetime(y + 1, 1, 1) if m == 12 else datetime(y, m + 1, 1)
            query = query.filter(
                Transaction.timestamp >= month_start,
                Transaction.timestamp < month_end,
            )
        except (ValueError, IndexError):
            pass
    transactions = query.all()
    result = []
    for t in transactions:
        items = db.query(TransactionItem).filter(TransactionItem.transaction_id == t.id).all()
        result.append({
            "id": t.id,
            "user_id": t.user_id,
            "username": t.username,
            "total": t.total,
            "timestamp": t.timestamp,
            "comment": t.comment or "",
            "items": [
                {
                    "product_id": item.product_id,
                    "product_name": item.product_name,
                    "price": item.price,
                    "amount": item.amount,
                } for item in items
            ]
        })
    return result


@app.get("/users/{user_id}/transactions")
def get_user_transactions(user_id: int, limit: int = 20, db: Session = Depends(get_db), _: None = Depends(_require_kasse_or_admin)):
    txns = (
        db.query(Transaction)
        .filter(Transaction.user_id == user_id)
        .order_by(Transaction.timestamp.desc())
        .limit(limit)
        .all()
    )
    result = []
    for t in txns:
        items = db.query(TransactionItem).filter(TransactionItem.transaction_id == t.id).all()
        result.append({
            "id": t.id,
            "total": t.total,
            "timestamp": t.timestamp,
            "items": [
                {"product_name": i.product_name, "price": i.price, "amount": i.amount}
                for i in items
            ],
        })
    return result


@app.get("/users/{user_id}/budget-status")
def get_budget_status(user_id: int, db: Session = Depends(get_db), _: None = Depends(_require_kasse_or_admin)):
    """Gibt das Monatsbudget und den bisherigen Verbrauch zurück."""
    user = db.get(models.User, user_id)
    if not user or user.monthly_budget_limit is None:
        return {"limit": None, "spent": 0.0, "remaining": None}
    spent = monthly_spent(db, user_id)
    remaining = round(max(0.0, user.monthly_budget_limit - spent), 2)
    return {"limit": user.monthly_budget_limit, "spent": spent, "remaining": remaining}


@app.get("/users/{user_id}/favorites")
def get_user_favorites(user_id: int, limit: int = 4, db: Session = Depends(get_db), _: None = Depends(_require_kasse_or_admin)):
    """Gibt die am häufigsten gekauften Produkte eines Mitglieds zurück."""
    from sqlalchemy import func
    rows = (
        db.query(TransactionItem.product_name, func.sum(TransactionItem.amount).label("total"))
        .join(Transaction, Transaction.id == TransactionItem.transaction_id)
        .filter(Transaction.user_id == user_id)
        .group_by(TransactionItem.product_name)
        .order_by(func.sum(TransactionItem.amount).desc())
        .limit(limit)
        .all()
    )
    # Nur Produkte zurückgeben die noch existieren
    result = []
    for product_name, _ in rows:
        prod = db.query(models.Product).filter(models.Product.name == product_name, models.Product.deleted_at == None).first()
        if prod:
            result.append({
                "id": prod.id, "name": prod.name, "price": prod.price,
                "category": prod.category, "salestax": prod.salestax,
                "is_kast": prod.is_kast, "kast_drinks": prod.kast_drinks,
                "is_freedrink": prod.is_freedrink, "guest_price": prod.guest_price,
                "image_url": prod.image_url, "ean": prod.ean, "stock": prod.stock,
            })
    return result


@app.delete("/transactions/{transaction_id}")
def delete_transaction(
    transaction_id: int,
    request: Request,
    db: Session = Depends(get_db),
    admin_user: str = Depends(_require_administrator),
):
    # Solange storniert wird, darf der Verkauf nicht gleichzeitig an Vereinsflieger gehen
    with vf_queue.locked():
        result = _cancel_transaction(transaction_id, db, admin_user)
    manager.broadcast_sync("users_changed")
    return result


def _cancel_transaction(transaction_id: int, db: Session, admin_user: str) -> dict:
    txn = db.get(Transaction, transaction_id)
    if not txn:
        raise HTTPException(status_code=404, detail="Transaktion nicht gefunden")

    items = db.query(TransactionItem).filter(TransactionItem.transaction_id == transaction_id).all()

    # Pool- und Bestandsbuchungen aus services.process_transaction umkehren
    for item in items:
        db_product = db.get(models.Product, item.product_id)
        if not db_product:
            continue
        if db_product.stock is not None:
            db_product.stock += item.amount if item.stock_deducted is None else item.stock_deducted
        if db_product.is_freedrink and item.price == 0:
            # Beim Kauf wurde aus den Kasten-Pools in Listenreihenfolge abgebucht; welcher Pool
            # wie viel beigetragen hat, ist nicht gespeichert → in den ersten vorhandenen zurück
            try:
                kast_ids = json.loads(db_product.freedrink_kast_ids or "[]")
            except ValueError:
                kast_ids = []
            for kid in kast_ids:
                pool = db.query(models.FreedrinkPool).filter_by(category=f"kast_{kid}").first()
                if pool:
                    pool.count += item.amount
                    break
        if db_product.is_kast:
            pool = db.query(models.FreedrinkPool).filter_by(category=f"kast_{db_product.id}").first()
            if pool:
                pool.count = max(0, pool.count - item.amount * db_product.kast_drinks)

    for item in items:
        db.delete(item)

    charged = txn.balance_charged
    if charged is None:  # Buchung von vor diesem Merkmal
        charged = bool(_read_settings().get("balance_enabled"))
    if txn.total and txn.total > 0 and charged:
        txn_user = db.get(models.User, txn.user_id)
        if txn_user and txn_user.username != "Gästeverkauf":
            adjust_balance(db, txn_user.id, txn.total)

    db.delete(txn)
    vf_queue.cancel(db, transaction_id)
    db.commit()

    log_activity(db, "delete", "transaction", transaction_id, str(transaction_id),
                 f'Transaktion #{transaction_id} storniert (€ {txn.total:.2f})',
                 user=admin_user)
    return {"message": f"Transaktion #{transaction_id} storniert"}


@app.get("/tagesabschluss")
def get_tagesabschluss(
    date: Optional[str] = None,
    db: Session = Depends(get_db),
    _: str = Depends(_require_admin),
):
    from datetime import date as _date, datetime as _dt
    if date:
        try:
            target_date = _date.fromisoformat(date)
        except ValueError:
            raise HTTPException(status_code=400, detail="Ungültiges Datumsformat. Erwartet: YYYY-MM-DD")
    else:
        target_date = get_local_now().date()

    local_now = get_local_now()
    tz = local_now.tzinfo
    day_start = _dt(target_date.year, target_date.month, target_date.day, 0, 0, 0, tzinfo=tz)
    day_end   = _dt(target_date.year, target_date.month, target_date.day, 23, 59, 59, 999999, tzinfo=tz)

    txns = (
        db.query(Transaction)
        .filter(Transaction.timestamp >= day_start, Transaction.timestamp <= day_end)
        .all()
    )

    settings = _read_settings()
    balance_enabled = settings.get("balance_enabled", False)

    total_revenue = 0.0
    transaction_count = len(txns)
    product_stats: dict = {}
    category_stats: dict = {}
    user_spending: dict = {}
    free_drinks_count = 0
    cash_transactions = 0
    balance_transactions = 0
    vat_stats: dict = {}  # {rate: {"gross": float, "net": float, "vat": float}}

    guest_user = db.query(models.User).filter_by(username="Gästeverkauf").first()
    guest_user_id = guest_user.id if guest_user else None

    for t in txns:
        total_revenue += t.total or 0.0

        # payment method proxy
        is_cash = (not balance_enabled) or (t.user_id == guest_user_id)
        if is_cash:
            cash_transactions += 1
        else:
            balance_transactions += 1

        # user spending
        user = db.get(models.User, t.user_id)
        uname = (user.username if user else None) or t.username or f"#{t.user_id}"
        user_spending[uname] = user_spending.get(uname, 0.0) + (t.total or 0.0)

        items = db.query(TransactionItem).filter(TransactionItem.transaction_id == t.id).all()
        for item in items:
            amt = item.amount or 1
            # check if freedrink
            prod = db.get(models.Product, item.product_id) if item.product_id else None
            if prod and prod.is_freedrink and item.price == 0:
                free_drinks_count += amt
                continue

            revenue = (item.price or 0.0) * amt
            pname = item.product_name or "Unbekannt"
            if pname not in product_stats:
                product_stats[pname] = {"count": 0, "revenue": 0.0}
            product_stats[pname]["count"] += amt
            product_stats[pname]["revenue"] += revenue

            cat = prod.category if prod else "Sonstige"
            if cat not in category_stats:
                category_stats[cat] = {"count": 0, "revenue": 0.0}
            category_stats[cat]["count"] += amt
            category_stats[cat]["revenue"] += revenue

            rate = float(prod.salestax) if prod and prod.salestax is not None else 19.0
            gross = revenue
            net = round(gross / (1 + rate / 100), 4)
            vat = round(gross - net, 4)
            if rate not in vat_stats:
                vat_stats[rate] = {"gross": 0.0, "net": 0.0, "vat": 0.0}
            vat_stats[rate]["gross"] += gross
            vat_stats[rate]["net"]   += net
            vat_stats[rate]["vat"]   += vat

    # Ø nur über bezahlte Buchungen – reine Freigetränk-Buchungen (0 €) drücken ihn sonst
    paid_count = sum(1 for t in txns if (t.total or 0) > 0)
    average_transaction = round(total_revenue / paid_count, 2) if paid_count > 0 else 0.0
    total_revenue = round(total_revenue, 2)

    by_product = sorted(
        [{"name": k, "count": v["count"], "revenue": round(v["revenue"], 2)} for k, v in product_stats.items()],
        key=lambda x: x["revenue"], reverse=True,
    )
    by_category = sorted(
        [{"category": k, "count": v["count"], "revenue": round(v["revenue"], 2)} for k, v in category_stats.items()],
        key=lambda x: x["revenue"], reverse=True,
    )

    top_user = None
    if user_spending:
        top_uname = max(user_spending, key=lambda k: user_spending[k])
        top_user = {"username": top_uname, "spent": round(user_spending[top_uname], 2)}

    vat_breakdown = sorted(
        [{"rate": k, "gross": round(v["gross"], 2), "net": round(v["net"], 2), "vat": round(v["vat"], 2)}
         for k, v in vat_stats.items()],
        key=lambda x: x["rate"],
    )

    return {
        "date": target_date.isoformat(),
        "total_revenue": total_revenue,
        "transaction_count": transaction_count,
        "average_transaction": average_transaction,
        "by_product": by_product,
        "by_category": by_category,
        "top_user": top_user,
        "free_drinks_count": free_drinks_count,
        "cash_transactions": cash_transactions,
        "balance_transactions": balance_transactions,
        "vat_breakdown": vat_breakdown,
    }


@app.get("/tagesabschluss/export")
def export_tagesabschluss(
    date: Optional[str] = None,
    db: Session = Depends(get_db),
    _: str = Depends(_require_admin),
):
    from datetime import date as _date
    import io

    # Reuse the same logic to get data
    if date:
        try:
            _date.fromisoformat(date)
        except ValueError:
            raise HTTPException(status_code=400, detail="Ungültiges Datumsformat. Erwartet: YYYY-MM-DD")

    # Call the report logic inline
    # We reproduce the query here to keep it self-contained
    from datetime import datetime as _dt
    if date:
        target_date = _date.fromisoformat(date)
    else:
        target_date = get_local_now().date()

    local_now = get_local_now()
    tz = local_now.tzinfo
    day_start = _dt(target_date.year, target_date.month, target_date.day, 0, 0, 0, tzinfo=tz)
    day_end   = _dt(target_date.year, target_date.month, target_date.day, 23, 59, 59, 999999, tzinfo=tz)

    txns = db.query(Transaction).filter(Transaction.timestamp >= day_start, Transaction.timestamp <= day_end).all()
    settings = _read_settings()
    balance_enabled = settings.get("balance_enabled", False)
    guest_user = db.query(models.User).filter_by(username="Gästeverkauf").first()
    guest_user_id = guest_user.id if guest_user else None

    total_revenue = 0.0
    product_stats: dict = {}
    category_stats: dict = {}
    user_spending: dict = {}
    free_drinks_count = 0
    cash_transactions = 0
    balance_transactions = 0

    for t in txns:
        total_revenue += t.total or 0.0
        is_cash = (not balance_enabled) or (t.user_id == guest_user_id)
        if is_cash:
            cash_transactions += 1
        else:
            balance_transactions += 1
        user = db.get(models.User, t.user_id)
        uname = (user.username if user else None) or t.username or f"#{t.user_id}"
        user_spending[uname] = user_spending.get(uname, 0.0) + (t.total or 0.0)
        items = db.query(TransactionItem).filter(TransactionItem.transaction_id == t.id).all()
        for item in items:
            amt = item.amount or 1
            prod = db.get(models.Product, item.product_id) if item.product_id else None
            if prod and prod.is_freedrink and item.price == 0:
                free_drinks_count += amt
                continue
            revenue = (item.price or 0.0) * amt
            pname = item.product_name or "Unbekannt"
            if pname not in product_stats:
                product_stats[pname] = {"count": 0, "revenue": 0.0}
            product_stats[pname]["count"] += amt
            product_stats[pname]["revenue"] += revenue
            cat = prod.category if prod else "Sonstige"
            if cat not in category_stats:
                category_stats[cat] = {"count": 0, "revenue": 0.0}
            category_stats[cat]["count"] += amt
            category_stats[cat]["revenue"] += revenue

    transaction_count = len(txns)
    # Ø nur über bezahlte Buchungen – reine Freigetränk-Buchungen (0 €) drücken ihn sonst
    paid_count = sum(1 for t in txns if (t.total or 0) > 0)
    average_transaction = round(total_revenue / paid_count, 2) if paid_count > 0 else 0.0
    total_revenue = round(total_revenue, 2)
    by_product = sorted(
        [{"name": k, "count": v["count"], "revenue": round(v["revenue"], 2)} for k, v in product_stats.items()],
        key=lambda x: x["revenue"], reverse=True,
    )
    by_category = sorted(
        [{"category": k, "count": v["count"], "revenue": round(v["revenue"], 2)} for k, v in category_stats.items()],
        key=lambda x: x["revenue"], reverse=True,
    )
    top_user = None
    if user_spending:
        top_uname = max(user_spending, key=lambda k: user_spending[k])
        top_user = {"username": top_uname, "spent": round(user_spending[top_uname], 2)}

    filename = f"tagesabschluss_{target_date.isoformat()}"

    try:
        import openpyxl
        from openpyxl import Workbook
        from openpyxl.styles import Font, PatternFill, Alignment, Border, Side

        wb = Workbook()
        ws = wb.active
        ws.title = "Tagesabschluss"

        header_fill = PatternFill("solid", fgColor="0F172A")
        header_font = Font(bold=True, color="FFFFFF", size=11)
        section_fill = PatternFill("solid", fgColor="E2E8F0")
        section_font = Font(bold=True, size=11)
        thin_border = Border(
            bottom=Side(style="thin", color="CBD5E1"),
        )
        euro_fmt = '#,##0.00 "€"'

        def add_header_row(ws, values, widths=None):
            row = ws.append
            ws.append(values)
            r = ws.max_row
            for i, v in enumerate(values, 1):
                cell = ws.cell(r, i)
                cell.font = header_font
                cell.fill = header_fill
                cell.alignment = Alignment(horizontal="center")

        def add_section_title(ws, title, cols=4):
            ws.append([])
            ws.append([title])
            r = ws.max_row
            ws.merge_cells(start_row=r, start_column=1, end_row=r, end_column=cols)
            cell = ws.cell(r, 1)
            cell.font = section_font
            cell.fill = section_fill

        # ── Zusammenfassung ──
        ws.append([f"Tagesabschluss – {target_date.isoformat()}"])
        ws.merge_cells("A1:D1")
        ws["A1"].font = Font(bold=True, size=14)
        ws["A1"].alignment = Alignment(horizontal="left")
        ws.append([])

        ws.append(["Gesamtumsatz",       total_revenue])
        ws.append(["Transaktionen",      transaction_count])
        ws.append(["Ø Transaktionswert", average_transaction])
        ws.append(["Freigetränke",       free_drinks_count])
        ws.append(["Barzahlungen",       cash_transactions])
        ws.append(["Guthabenzahlungen",  balance_transactions])
        if top_user:
            ws.append(["Top-Kunde",      _xl_safe(top_user["username"])])
            ws.append(["Top-Kunde Umsatz", top_user["spent"]])
        for r_idx in range(3, ws.max_row + 1):
            cell = ws.cell(r_idx, 1)
            cell.font = Font(bold=True)
            val_cell = ws.cell(r_idx, 2)
            if isinstance(val_cell.value, float):
                val_cell.number_format = euro_fmt

        # ── Produkte ──
        add_section_title(ws, "Nach Produkt")
        add_header_row(ws, ["Produkt", "Anzahl", "Umsatz"])
        for p in by_product:
            ws.append([_xl_safe(p["name"]), p["count"], p["revenue"]])
            ws.cell(ws.max_row, 3).number_format = euro_fmt

        # ── Kategorien ──
        add_section_title(ws, "Nach Kategorie")
        add_header_row(ws, ["Kategorie", "Anzahl", "Umsatz"])
        for c in by_category:
            ws.append([_xl_safe(c["category"]), c["count"], c["revenue"]])
            ws.cell(ws.max_row, 3).number_format = euro_fmt

        ws.column_dimensions["A"].width = 28
        ws.column_dimensions["B"].width = 12
        ws.column_dimensions["C"].width = 16
        ws.column_dimensions["D"].width = 16

        buf = io.BytesIO()
        wb.save(buf)
        buf.seek(0)
        return StreamingResponse(
            buf,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="{filename}.xlsx"'},
        )
    except ImportError:
        # Fallback: CSV
        import csv
        buf = io.StringIO()
        writer = csv.writer(buf, delimiter=";")
        writer.writerow([f"Tagesabschluss {target_date.isoformat()}"])
        writer.writerow([])
        writer.writerow(["Gesamtumsatz", f"{total_revenue:.2f} €"])
        writer.writerow(["Transaktionen", transaction_count])
        writer.writerow(["Ø Transaktionswert", f"{average_transaction:.2f} €"])
        writer.writerow(["Freigetränke", free_drinks_count])
        writer.writerow(["Barzahlungen", cash_transactions])
        writer.writerow(["Guthabenzahlungen", balance_transactions])
        if top_user:
            writer.writerow(["Top-Kunde", _xl_safe(top_user["username"]), f"{top_user['spent']:.2f} €"])
        writer.writerow([])
        writer.writerow(["Produkt", "Anzahl", "Umsatz"])
        for p in by_product:
            writer.writerow([_xl_safe(p["name"]), p["count"], f"{p['revenue']:.2f} €"])
        writer.writerow([])
        writer.writerow(["Kategorie", "Anzahl", "Umsatz"])
        for c in by_category:
            writer.writerow([_xl_safe(c["category"]), c["count"], f"{c['revenue']:.2f} €"])
        buf.seek(0)
        return StreamingResponse(
            iter([buf.getvalue()]),
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="{filename}.csv"'},
        )


@app.post("/transaction")
def create_transaction(
    trans: schemas.TransactionIn,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    _: None = Depends(_require_kasse_or_admin),
):
    # Guthaben-, Budget- und Preisprüfung: services.process_transaction
    import hashlib
    items_key = hashlib.md5(str(sorted((item.product_id, item.amount) for item in trans.items)).encode()).hexdigest()
    with _last_tx_lock:
        last = _last_transaction.get(trans.user_id)
        if last and (time.time() - last[0]) < 2.0 and last[1] == items_key:
            raise HTTPException(status_code=429, detail="Doppelter Kauf erkannt – bitte warten.")
        _last_transaction[trans.user_id] = (time.time(), items_key)
    try:
        txn_id = process_transaction(trans, db)
    except ValueError as e:
        # Abgelehnte Buchung zählt nicht als Kauf – ein sofortiger korrigierter Versuch soll durchgehen
        with _last_tx_lock:
            if _last_transaction.get(trans.user_id, (0, ""))[1] == items_key:
                _last_transaction.pop(trans.user_id, None)
        raise HTTPException(status_code=400, detail=str(e))
    background_tasks.add_task(vf_queue.send_open, _read_settings(), _DEMO_MODE)
    manager.broadcast_sync("users_changed")
    return {"message": "Transaktion gespeichert", "transaction_id": txn_id}


@app.post("/sumup/checkout")
def sumup_create_checkout(
    body: schemas.SumupCheckoutIn,
    _: None = Depends(_require_kasse_or_admin),
):
    """Create a SumUp terminal or web checkout for guest card payment."""
    import base64
    if not _read_settings().get("sumup_enabled"):
        raise HTTPException(status_code=400, detail="SumUp nicht aktiviert")
    if _DEMO_MODE:
        import uuid as _uuid
        cid = f"demo-{_uuid.uuid4().hex[:8]}"
        _demo_checkouts[cid] = time.time()
        if body.type == "terminal":
            return {"checkout_id": cid, "type": "terminal", "status": "PENDING"}
        else:
            import qrcode, io
            checkout_url = "https://example.com"
            buf = io.BytesIO()
            qrcode.make(checkout_url).save(buf, format="PNG")
            qr_b64 = base64.b64encode(buf.getvalue()).decode()
            return {"checkout_id": cid, "type": "web", "status": "PENDING",
                    "checkout_url": checkout_url, "qr_image": f"data:image/png;base64,{qr_b64}"}
    try:
        if body.type == "terminal":
            if not _read_settings().get("sumup_terminal_enabled"):
                raise HTTPException(status_code=400, detail="Terminal-Zahlung nicht aktiviert")
            data = _sumup.create_terminal_checkout(body.amount, body.description)
            return {
                "checkout_id": data.get("id"),
                "type":        "terminal",
                "status":      data.get("status", "PENDING"),
            }
        else:
            if not _read_settings().get("sumup_checkout_enabled"):
                raise HTTPException(status_code=400, detail="QR-Code-Zahlung nicht aktiviert")
            data         = _sumup.create_web_checkout(body.amount, body.description)
            checkout_url = data.get("checkout_url", "")
            qr_b64       = base64.b64encode(_sumup.make_qr_png(checkout_url)).decode()
            return {
                "checkout_id":  data.get("id"),
                "type":         "web",
                "status":       "PENDING",
                "checkout_url": checkout_url,
                "qr_image":     f"data:image/png;base64,{qr_b64}",
            }
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        logger.error(f"SumUp Checkout-Fehler: {exc}")
        raise HTTPException(status_code=502, detail=f"SumUp-Fehler: {exc}")


@app.get("/sumup/checkout/{checkout_id}/status")
def sumup_checkout_status(
    checkout_id: str,
    type: str = "web",
    _: None = Depends(_require_kasse_or_admin),
):
    """Poll normalized payment status: PENDING | PAID | FAILED | EXPIRED."""
    if not _read_settings().get("sumup_enabled"):
        raise HTTPException(status_code=400, detail="SumUp nicht aktiviert")
    if _DEMO_MODE:
        created = _demo_checkouts.get(checkout_id, time.time())
        status = "PAID" if time.time() - created >= 4 else "PENDING"
        if status == "PAID":
            _demo_checkouts.pop(checkout_id, None)
        return {"status": status}
    try:
        if type == "terminal":
            status = _sumup.get_terminal_checkout_status(checkout_id)
        else:
            status = _sumup.get_web_checkout_status(checkout_id)
        return {"status": status}
    except Exception as exc:
        logger.error(f"SumUp Status-Fehler: {exc}")
        raise HTTPException(status_code=502, detail=f"SumUp-Fehler: {exc}")


@app.post("/sumup/checkout/{checkout_id}/deactivate")
def sumup_deactivate_checkout(checkout_id: str, _: None = Depends(_require_kasse_or_admin)):
    """Sperrt den QR-Code einer abgebrochenen Zahlung.
    `paid`: Es wurde schon bezahlt, der Verkauf muss gebucht werden. `open`: Sperren hat nicht geklappt."""
    if not re.fullmatch(r"[A-Za-z0-9\-]{1,64}", checkout_id):
        raise HTTPException(status_code=400, detail="Ungültige Zahlung")
    if _DEMO_MODE:
        _demo_checkouts.pop(checkout_id, None)
        return {"paid": False, "open": False}
    try:
        if _sumup.deactivate_web_checkout(checkout_id):
            return {"paid": False, "open": False}
    except Exception as exc:
        logger.warning(f"SumUp: QR-Zahlung {checkout_id} nicht gesperrt: {exc}")
    try:
        paid = _sumup.get_web_checkout_status(checkout_id) == "PAID"
    except Exception as exc:
        logger.error(f"SumUp Status-Fehler: {exc}")
        paid = False
    return {"paid": paid, "open": not paid}


@app.post("/sumup/terminal/terminate")
def sumup_terminate_terminal(_: None = Depends(_require_kasse_or_admin)):
    """Cancel the active checkout on the SumUp terminal."""
    if _DEMO_MODE:
        return {"ok": True}
    try:
        _sumup.terminate_terminal_checkout()
        return {"ok": True}
    except Exception as exc:
        logger.error(f"SumUp Terminate-Fehler: {exc}")
        raise HTTPException(status_code=502, detail=f"SumUp-Fehler: {exc}")


@app.get("/users", response_model=list[schemas.UserOut])
def get_users(db: Session = Depends(get_db), _: None = Depends(_require_kasse_or_admin)):
    return db.query(models.User).all()

def _check_user_unique(db: Session, username: str, rfid: Optional[str], exclude_id: Optional[int] = None) -> None:
    """username und rfid sind in der DB eindeutig → verständliche 400 statt IntegrityError."""
    if not username or not username.strip():
        raise HTTPException(status_code=400, detail="Benutzername darf nicht leer sein")
    query = db.query(models.User)
    if exclude_id is not None:
        query = query.filter(models.User.id != exclude_id)
    if query.filter(models.User.username == username).first():
        raise HTTPException(status_code=400, detail=f"Benutzername „{username}“ ist bereits vergeben")
    if rfid:
        other = query.filter(models.User.rfid == rfid).first()
        if other:
            raise HTTPException(status_code=400, detail=f"RFID ist bereits „{other.username}“ zugeordnet")


def _clean_email(value: Optional[str]) -> Optional[str]:
    address = (value or "").strip()
    if not address:
        return None
    if len(address) > 200 or not re.fullmatch(r"[^@\s,;<>\"]+@[^@\s,;<>\"]+\.[^@\s,;<>\"]+", address):
        raise HTTPException(status_code=400, detail="Bitte eine gültige E-Mail-Adresse angeben")
    return address


@app.post("/users", response_model=schemas.UserOut)
def create_user(user: schemas.UserCreate, request: Request, db: Session = Depends(get_db), admin_user: str = Depends(_require_administrator)):
    _check_user_unique(db, user.username, user.rfid)
    user.email = _clean_email(user.email)
    if user.password:
        hashed = pwd_context.hash(user.password)
    else:
        hashed = None
    db_user = models.User(**{**user.dict(), "password": hashed})
    db.add(db_user)
    db.commit()
    db.refresh(db_user)
    log_activity(db, "add", "user", db_user.id, db_user.username, f'Benutzer "{db_user.username}" mit RFID "{db_user.rfid}" erstellt', user=admin_user)
    manager.broadcast_sync("users_changed")
    return db_user

def _ensure_other_active_admin(db: Session, user_id: int) -> None:
    """Verhindert, dass der letzte aktive Administrator gelöscht, deaktiviert oder herabgestuft wird."""
    other = db.query(models.User).filter(
        models.User.role == "Administrator",
        models.User.admin_enabled == True,
        models.User.id != user_id,
    ).first()
    if not other:
        raise HTTPException(status_code=400, detail="Der letzte aktive Administrator kann nicht entfernt werden")


@app.put("/users/{id}", response_model=schemas.UserOut)
def update_user(id: int, user: schemas.UserUpdate, request: Request, db: Session = Depends(get_db), admin_user: str = Depends(_require_administrator)):
    db_user = db.get(models.User, id)
    if not db_user:
        raise HTTPException(status_code=404, detail="Benutzer nicht gefunden")
    update_data = user.dict(exclude_unset=True)
    if "email" in update_data:
        update_data["email"] = _clean_email(update_data["email"])
        if update_data["email"] != db_user.email:
            db_user.lowbalance_warned = False  # die neue Adresse hat noch keine Warnung bekommen
    for flag in ("mail_lowbalance", "mail_statement"):
        if update_data.get(flag, False) is None:
            del update_data[flag]
    if db_user.role == "Administrator" and db_user.admin_enabled and (
        update_data.get("role", db_user.role) != "Administrator"
        or not update_data.get("admin_enabled", db_user.admin_enabled)
    ):
        _ensure_other_active_admin(db, id)
    _check_user_unique(db, update_data.get("username", db_user.username), update_data.get("rfid"), exclude_id=id)
    old_username = db_user.username
    # Diese Änderungen betreffen die Anmeldung → bestehende Sitzungen beenden
    logout_needed = bool(update_data.get("password")) or any(
        k in update_data and update_data[k] != getattr(db_user, k)
        for k in ("username", "role", "admin_enabled")
    )
    if "password" in update_data:
        raw_pw = update_data["password"]
        if raw_pw:
            update_data["password"] = pwd_context.hash(raw_pw)
        else:
            del update_data["password"]
    if "kassen_pin" in update_data:
        # null → PIN zurücksetzen; anderer Wert wird ignoriert (PIN nur per /kasse/set-pin setzen)
        if update_data["kassen_pin"] is not None:
            del update_data["kassen_pin"]
    for attr, value in update_data.items():
        setattr(db_user, attr, value)
    db.commit()
    db.refresh(db_user)
    if logout_needed:
        _drop_sessions(old_username)
    log_activity(db, "edit", "user", db_user.id, db_user.username, f'Benutzer "{db_user.username}" (ID: {id}) aktualisiert', user=admin_user)
    manager.broadcast_sync("users_changed")
    return db_user


# Passt zu den Protokolleinträgen aus update_balance() und _settle_topup()
_BALANCE_LOG_RE = re.compile(r"^Guthaben (aufgeladen|abgebucht): \+?(\d+(?:\.\d+)?) €")


@app.get("/users/{user_id}/kontoauszug")
def get_kontoauszug(
    user_id: int,
    month: Optional[str] = None,
    db: Session = Depends(get_db),
    _: str = Depends(_require_admin),
):
    """Gibt alle Transaktionen eines Benutzers für einen Monat zurück (YYYY-MM)."""
    from datetime import date as _date, datetime as _dt
    db_user = db.get(models.User, user_id)
    if not db_user:
        raise HTTPException(status_code=404, detail="Benutzer nicht gefunden")

    if month:
        try:
            year, mon = int(month[:4]), int(month[5:7])
            datetime(year, mon, 1)  # lehnt z. B. Monat 13 ab
        except Exception:
            raise HTTPException(status_code=400, detail="Ungültiges Format. Erwartet: YYYY-MM")
    else:
        now = get_local_now()
        year, mon = now.year, now.month

    tz = get_local_now().tzinfo
    import calendar
    last_day = calendar.monthrange(year, mon)[1]
    month_start = _dt(year, mon, 1, 0, 0, 0, tzinfo=tz)
    month_end   = _dt(year, mon, last_day, 23, 59, 59, 999999, tzinfo=tz)

    txns = (
        db.query(Transaction)
        .filter(Transaction.user_id == user_id,
                Transaction.timestamp >= month_start,
                Transaction.timestamp <= month_end)
        .order_by(Transaction.timestamp)
        .all()
    )

    # Guthaben rückwärts berechnen: vom aktuellen Stand alle späteren Änderungen abziehen.
    # Änderungen sind Käufe sowie Aufladungen/Abbuchungen (nur im Aktivitätsprotokoll erfasst).
    changes = [
        (t.timestamp, -t.total) for t in db.query(Transaction)
        .filter(Transaction.user_id == user_id,
                Transaction.timestamp >= month_start,
                Transaction.total > 0)
        .all()
    ]
    for entry in db.query(ActivityLog).filter(ActivityLog.entity_type == "user",
                                              ActivityLog.entity_id == user_id,
                                              ActivityLog.timestamp >= month_start).all():
        found = _BALANCE_LOG_RE.match(entry.description or "")
        if found:
            amount = float(found.group(2))
            changes.append((entry.timestamp, amount if found.group(1) == "aufgeladen" else -amount))

    rows = []
    current = float(db_user.balance or 0.0)
    for t in txns:
        balance_after  = round(current - sum(delta for ts, delta in changes if ts > t.timestamp), 2)
        balance_before = round(balance_after + (t.total or 0.0), 2)
        items_str = ", ".join(
            f"{i.product_name} x{i.amount}" for i in
            db.query(TransactionItem).filter(TransactionItem.transaction_id == t.id).all()
        )
        rows.append({
            "id": t.id,
            "timestamp": t.timestamp.isoformat(),
            "total": t.total,
            "comment": t.comment or "",
            "items": items_str,
            "balance_before": balance_before,
            "balance_after": balance_after,
        })

    total_spent = round(sum(t["total"] for t in rows if t["total"] > 0), 2)
    return {
        "user_id": user_id,
        "username": db_user.username,
        "month": f"{year:04d}-{mon:02d}",
        "transactions": rows,
        "total_spent": total_spent,
        "current_balance": float(db_user.balance or 0.0),
    }


@app.get("/users/{user_id}/kontoauszug/export")
def export_kontoauszug(
    user_id: int,
    month: Optional[str] = None,
    db: Session = Depends(get_db),
    _: str = Depends(_require_admin),
):
    import io
    import calendar
    from datetime import datetime as _dt
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill, Alignment, Border, Side

    db_user = db.get(models.User, user_id)
    if not db_user:
        raise HTTPException(status_code=404, detail="Benutzer nicht gefunden")

    if month:
        try:
            year, mon = int(month[:4]), int(month[5:7])
            datetime(year, mon, 1)  # lehnt z. B. Monat 13 ab
        except Exception:
            raise HTTPException(status_code=400, detail="Ungültiges Format. Erwartet: YYYY-MM")
    else:
        now = get_local_now()
        year, mon = now.year, now.month

    # Reuse JSON endpoint logic via direct call
    data = get_kontoauszug(user_id=user_id, month=f"{year:04d}-{mon:02d}", db=db, _=_)

    wb = Workbook()
    ws = wb.active
    ws.title = "Kontoauszug"

    header_fill = PatternFill("solid", fgColor="1E293B")
    header_font = Font(bold=True, color="FFFFFF", size=11)
    thin = Border(bottom=Side(style="thin", color="CBD5E1"))

    ws.append([_xl_safe(f"Kontoauszug – {db_user.username}"), f"{year:04d}-{mon:02d}"])
    ws["A1"].font = Font(bold=True, size=13)
    ws.append([])
    ws.append(["Datum", "Transaktions-ID", "Artikel", "Betrag (€)", "Guthaben vorher (€)", "Guthaben nachher (€)", "Kommentar"])
    for cell in ws[3]:
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="center")

    for row in data["transactions"]:
        ws.append([
            row["timestamp"][:16].replace("T", " "),
            row["id"],
            _xl_safe(row["items"]),
            row["total"],
            row["balance_before"],
            row["balance_after"],
            _xl_safe(row["comment"]),
        ])
        for cell in ws[ws.max_row]:
            cell.border = thin

    ws.append([])
    ws.append(["Gesamt ausgegeben:", data["total_spent"], "", "", "Aktuelles Guthaben:", data["current_balance"]])
    ws[ws.max_row][0].font = Font(bold=True)

    col_widths = [20, 16, 45, 14, 20, 22, 30]
    for i, w in enumerate(col_widths, 1):
        ws.column_dimensions[ws.cell(row=1, column=i).column_letter].width = w

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    filename = f"kontoauszug_{re.sub(r'[^A-Za-z0-9_-]', '_', db_user.username)}_{year:04d}-{mon:02d}.xlsx"
    return StreamingResponse(
        buf,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@app.post("/users/{user_id}/balance")
def update_balance(
    user_id: int,
    body: schemas.BalanceUpdate,
    request: Request,
    db: Session = Depends(get_db),
    admin_user: str = Depends(_require_admin),
):
    """Guthaben aufladen (positiver Betrag) oder abbuchen (negativer Betrag)."""
    db_user = db.get(models.User, user_id)
    if not db_user:
        raise HTTPException(status_code=404, detail="Benutzer nicht gefunden")
    if not db_user.pos_enabled:
        raise HTTPException(status_code=400, detail="Nur Benutzer mit Kassenzugang können Guthaben haben")
    if db_user.username == "Gästeverkauf":
        raise HTTPException(status_code=400, detail="Gästeverkauf-Benutzer können kein Guthaben haben")
    amount = body.amount
    if not math.isfinite(amount) or abs(amount) > 10000:
        raise HTTPException(status_code=400, detail="Ungültiger Betrag")
    floor = None
    if amount < 0:
        if db_user.max_overdraft is not None:
            floor = -float(db_user.max_overdraft)
        else:
            floor = float(_read_settings().get("min_balance", 0))
    if not adjust_balance(db, db_user.id, amount, floor=floor):
        db.rollback()
        raise HTTPException(status_code=400, detail=f"Guthaben kann nicht unter {floor:.2f} € sinken")
    db.commit()
    db.refresh(db_user)
    action = "aufgeladen" if amount >= 0 else "abgebucht"
    log_activity(db, "edit", "user", db_user.id, db_user.username,
                 f'Guthaben {action}: {abs(amount):.2f} € (neu: {db_user.balance:.2f} €)',
                 user=admin_user)
    manager.broadcast_sync("users_changed")
    return {"balance": db_user.balance}


def _verify_password(password: str, stored_hash: str) -> bool:
    """Ältere Versionen haben Passwörter beim Anlegen auf 72 Byte gekürzt gehasht –
    solche Konten sollen sich weiterhin anmelden können."""
    if pwd_context.verify(password, stored_hash):
        return True
    raw = password.encode("utf-8")
    return len(raw) > 72 and pwd_context.verify(raw[:72], stored_hash)


_LOGIN_MAX_ATTEMPTS = 5
_LOGIN_LOCKOUT_S    = 60

@app.post("/login", response_model=schemas.LoginResponse)
def login(user: schemas.LoginRequest, request: Request, db: Session = Depends(get_db)):
    ip = request.client.host if request.client else "unknown"
    now = time.time()

    with _sessions_lock:
        entry = _login_attempts.get(ip)
        if entry and entry["locked_until"] > now:
            secs = int(entry["locked_until"] - now)
            raise HTTPException(status_code=429, detail=f"Zu viele Fehlversuche – bitte {secs}s warten")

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

    # Fehlversuch zählen
    count = (_login_attempts.get(ip, {}).get("count", 0)) + 1
    locked_until = now + _LOGIN_LOCKOUT_S if count >= _LOGIN_MAX_ATTEMPTS else 0.0
    with _sessions_lock:
        _login_attempts[ip] = {"count": count, "locked_until": locked_until}
    if locked_until:
        logger.warning(f"Login-Sperrung für IP {ip} nach {count} Fehlversuchen")
    raise HTTPException(status_code=401, detail="Falscher Benutzername oder Passwort")

@app.post("/logout")
def logout(authorization: Optional[str] = Header(default=None)):
    if authorization and authorization.startswith("Bearer "):
        with _sessions_lock:
            _active_sessions.pop(_session_key(authorization[len("Bearer "):]), None)
    return {"status": "ok"}

@app.delete("/products/{product_id}")
def delete_product(product_id: int, request: Request, db: Session = Depends(get_db), admin_user: str = Depends(_require_admin)):
    product = db.query(models.Product).filter(models.Product.id == product_id, models.Product.deleted_at == None).first()
    if product:
        product_name = product.name
        product.deleted_at = datetime.utcnow()
        db.commit()
        log_activity(db, "delete", "product", product_id, product_name, f'Produkt "{product_name}" (ID: {product_id}) gelöscht', user=admin_user)
        manager.broadcast_sync("products_changed")
        return {"message": "Produkt gelöscht"}
    else:
        raise HTTPException(status_code=404, detail="Produkt nicht gefunden")

@app.delete("/users/{user_id}")
def delete_user(user_id: int, request: Request, db: Session = Depends(get_db), admin_user: str = Depends(_require_administrator)):
    user = db.query(models.User).filter(models.User.id == user_id).first()
    if user and db.query(Transaction).filter(Transaction.user_id == user_id).first():
        # Buchungen verweisen per Fremdschlüssel auf den Benutzer und sollen für die
        # Abrechnung erhalten bleiben
        raise HTTPException(
            status_code=400,
            detail=f"„{user.username}“ hat bereits Buchungen und kann nicht gelöscht werden. "
                   "Stattdessen den Kassenzugang deaktivieren.",
        )
    if user and user.role == "Administrator" and user.admin_enabled:
        _ensure_other_active_admin(db, user_id)
    if user and db.query(models.PendingTopup).filter(
        models.PendingTopup.user_id == user_id, models.PendingTopup.credited == False,
        models.PendingTopup.created_at >= get_local_now() - timedelta(hours=24),
    ).first():
        # Offene Aufladung würde sonst später einem neuen Benutzer mit derselben ID gutgeschrieben
        raise HTTPException(
            status_code=400,
            detail=f"„{user.username}“ hat eine offene Kartenaufladung und kann gerade nicht gelöscht werden.",
        )
    if user:
        username = user.username
        db.delete(user)
        db.commit()
        _drop_sessions(username)
        log_activity(db, "delete", "user", user_id, username, f'Benutzer "{username}" (ID: {user_id}) gelöscht', user=admin_user)
        manager.broadcast_sync("users_changed")
        return {"message": "Benutzer gelöscht"}
    else:
        raise HTTPException(status_code=404, detail="Benutzer nicht gefunden")

_DEMO_VFL_USERS = [
    {"id": 1001, "firstname": "Max",    "lastname": "Mustermann", "email": "max@demo.de",    "memberid": "1001"},
    {"id": 1002, "firstname": "Anna",   "lastname": "Beispiel",   "email": "anna@demo.de",   "memberid": "1002"},
    {"id": 1003, "firstname": "Klaus",  "lastname": "Demo",       "email": "klaus@demo.de",  "memberid": "1003"},
    {"id": 1004, "firstname": "Sophie", "lastname": "Muster",     "email": "sophie@demo.de", "memberid": "1004"},
    {"id": 1005, "firstname": "Felix",  "lastname": "Test",       "email": "felix@demo.de",  "memberid": "1005"},
]

@app.post("/import-users/vereinsflieger")
def import_users_from_vereinsflieger_endpoint(request: Request, db: Session = Depends(get_db), admin_user: str = Depends(_require_administrator)):
    if _DEMO_MODE:
        imported = []
        for u in _DEMO_VFL_USERS:
            username = f"{u['firstname']} {u['lastname']}"
            exists = db.query(models.User).filter(models.User.username == username).first()
            if not exists:
                db.add(models.User(username=username, role="Mitglied", pos_enabled=True,
                                   rfid=f"DEMO{u['memberid']}", admin_enabled=False))
                imported.append(username)
        db.commit()
        if imported:
            manager.broadcast_sync("users_changed")
        log_activity(db, "import", "user", None, None, f'{len(imported)} Demo-Benutzer importiert', user=admin_user)
        return {"imported": imported}
    try:
        result = import_users_from_vereinsflieger(db)
        summary = (f'Vereinsflieger-Abgleich: {len(result["created"])} neu, {len(result["updated"])} aktualisiert, '
                   f'{len(result["deactivated"])} deaktiviert')
        if result["deactivated"]:
            summary += f' ({", ".join(result["deactivated"])})'
        log_activity(db, "import", "user", None, None, summary[:500], user=admin_user)
        manager.broadcast_sync("users_changed")
        return {"imported": result["created"], "updated": result["updated"], "deactivated": result["deactivated"]}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/sync/articles/vereinsflieger")
def sync_articles_from_vereinsflieger_endpoint(request: Request, db: Session = Depends(get_db), admin_user: str = Depends(_require_administrator)):
    if _DEMO_MODE:
        return {"message": "0 Artikel synchronisiert (Demo-Modus)."}
    try:
        count = sync_articles_from_vereinsflieger(db)
        log_activity(db, "import", "product", None, None, f'{count} Artikel von Vereinsflieger synchronisiert', user=admin_user)
        manager.broadcast_sync("products_changed")
        return {"message": f"{count} Artikel synchronisiert."}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/admin/backup")
def download_backup(_: str = Depends(_require_administrator)):
    """Streamt die SQLite-Datenbank als Download."""
    db_path = os.path.abspath("kantine.db")
    if not os.path.exists(db_path):
        raise HTTPException(status_code=404, detail="Datenbank nicht gefunden")
    filename = f"kantine_backup_{datetime.now().strftime('%Y%m%d_%H%M%S')}.db"
    snapshot = _sqlite_snapshot(db_path)
    return FileResponse(
        snapshot,
        media_type="application/octet-stream",
        filename=filename,
        background=BackgroundTask(os.unlink, snapshot),  # Temp-Datei nach dem Senden löschen
    )

# ── RFID-Capture (Admin liest RFID von der Kasse ein) ────────────────────────

@app.post("/rfid/start-capture")
def rfid_start_capture(_: str = Depends(_require_admin)):
    """Admin aktiviert Capture-Modus: nächste gescannte RFID an der Kasse wird gespeichert."""
    with _rfid_lock:
        _rfid_capture["active"] = True
        _rfid_capture["result"] = None
        _rfid_capture["expires"] = time.time() + 90
    return {"ok": True}

@app.post("/rfid/cancel-capture")
def rfid_cancel_capture(_: str = Depends(_require_admin)):
    with _rfid_lock:
        _rfid_capture["active"] = False
        _rfid_capture["result"] = None
    return {"ok": True}

@app.get("/rfid/capture-poll")
def rfid_capture_poll(_: str = Depends(_require_admin)):
    """Admin pollt ob eine RFID eingescannt wurde."""
    with _rfid_lock:
        if time.time() > _rfid_capture["expires"]:
            _rfid_capture["active"] = False
            _rfid_capture["result"] = None
        return {"active": _rfid_capture["active"], "result": _rfid_capture["result"]}

@app.post("/rfid/submit")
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

@app.post("/ean/start-capture")
def ean_start_capture(_: str = Depends(_require_admin)):
    with _ean_lock:
        _ean_capture["active"] = True
        _ean_capture["result"] = None
        _ean_capture["expires"] = time.time() + 90
    return {"ok": True}

@app.post("/ean/cancel-capture")
def ean_cancel_capture(_: str = Depends(_require_admin)):
    with _ean_lock:
        _ean_capture["active"] = False
        _ean_capture["result"] = None
    return {"ok": True}

@app.get("/ean/capture-poll")
def ean_capture_poll(_: str = Depends(_require_admin)):
    with _ean_lock:
        if time.time() > _ean_capture["expires"]:
            _ean_capture["active"] = False
            _ean_capture["result"] = None
        return {"active": _ean_capture["active"], "result": _ean_capture["result"]}

@app.post("/ean/submit")
def ean_submit(body: dict, _: None = Depends(_require_kasse_or_admin)):
    """Kasse sendet gescannten Barcode wenn Capture-Modus aktiv ist."""
    code = str(body.get("code", "")).strip()
    if not code:
        raise HTTPException(status_code=400, detail="No code")
    with _ean_lock:
        if _ean_capture["active"] and time.time() <= _ean_capture["expires"]:
            _ean_capture["result"] = code
            _ean_capture["active"] = False
            return {"captured": True}
    return {"captured": False}


@app.get("/logs", response_model=list[schemas.ActivityLogOut])
def get_logs(limit: int = 100, db: Session = Depends(get_db), _: str = Depends(_require_admin)):
    """Retrieve activity logs, most recent first"""
    logs = db.query(ActivityLog).order_by(ActivityLog.timestamp.desc()).limit(limit).all()
    return logs

# ── SumUp Guthaben-Aufladen ────────────────────────────

def _settle_topup(checkout_id: str, status: str, db: Session) -> None:
    """Wendet einen SumUp-Status auf eine offene Aufladung an. Gutschrift genau einmal:
    das bedingte UPDATE auf credited=0 gewinnt nur einmal, auch bei parallelen Abfragen."""
    if status == "PAID":
        claimed = db.query(models.PendingTopup).filter(
            models.PendingTopup.checkout_id == checkout_id,
            models.PendingTopup.credited == False,
        ).update({"credited": True}, synchronize_session=False)
        if claimed:
            topup = db.get(models.PendingTopup, checkout_id)
            user = db.get(models.User, topup.user_id)
            if user:
                adjust_balance(db, user.id, topup.amount)
                db.add(ActivityLog(
                    action_type="balance_topup",
                    entity_type="user",
                    entity_id=user.id,
                    entity_name=user.username,
                    description=f"Guthaben aufgeladen: +{topup.amount:.2f} € via SumUp",
                ))
            else:
                logger.error(f"SumUp-Aufladung {checkout_id} bezahlt, aber Benutzer {topup.user_id} existiert nicht mehr")
            db.commit()
            manager.broadcast_sync("balance_changed")
        _demo_checkouts.pop(checkout_id, None)
    elif status in ("FAILED", "EXPIRED"):
        db.query(models.PendingTopup).filter(
            models.PendingTopup.checkout_id == checkout_id,
            models.PendingTopup.credited == False,
        ).delete(synchronize_session=False)
        db.commit()


@app.post("/sumup/topup/create")
def sumup_topup_create(body: dict, db: Session = Depends(get_db), _: str = Depends(_require_kasse_or_admin)):
    """Erstellt einen SumUp Web-Checkout zum Aufladen des Guthabens."""
    import base64
    if not _read_settings().get("sumup_enabled"):
        raise HTTPException(status_code=400, detail="SumUp nicht aktiviert")

    amount_eur = round(float(body.get("amount", 0)), 2)
    user_id    = int(body.get("user_id", 0))
    if not math.isfinite(amount_eur) or amount_eur < 1 or amount_eur > 500:
        raise HTTPException(status_code=400, detail="Betrag muss zwischen 1 € und 500 € liegen")
    user = db.get(models.User, user_id)
    if not user or not user.pos_enabled or user.username == "Gästeverkauf":
        raise HTTPException(status_code=400, detail="Für diesen Benutzer ist keine Aufladung möglich")

    if _DEMO_MODE:
        import uuid as _uuid
        cid = f"demo-topup-{_uuid.uuid4().hex[:8]}"
        db.add(models.PendingTopup(checkout_id=cid, user_id=user_id, amount=amount_eur))
        db.commit()
        _demo_checkouts[cid] = time.time()
        import qrcode as _qr, io as _io
        buf = _io.BytesIO()
        _qr.make("https://example.com").save(buf, format="PNG")
        qr_b64 = base64.b64encode(buf.getvalue()).decode()
        return {"checkout_id": cid, "qr_image": f"data:image/png;base64,{qr_b64}"}

    try:
        data         = _sumup.create_web_checkout(amount_eur, "Guthaben aufladen")
        checkout_id  = data.get("id", "")
        checkout_url = data.get("checkout_url", "")
        if not checkout_id:
            raise ValueError("SumUp hat keine Checkout-ID geliefert")
        qr_b64       = base64.b64encode(_sumup.make_qr_png(checkout_url)).decode()
    except Exception as exc:
        logger.error(f"SumUp Topup-Fehler: {exc}")
        raise HTTPException(status_code=502, detail=f"SumUp-Fehler: {exc}")
    db.add(models.PendingTopup(checkout_id=checkout_id, user_id=user_id, amount=amount_eur))
    db.commit()
    return {"checkout_id": checkout_id, "qr_image": f"data:image/png;base64,{qr_b64}"}


# Synchron (nicht async): der SumUp-Aufruf blockiert, FastAPI führt ihn so im Threadpool aus
@app.get("/sumup/topup/{checkout_id}/status")
def sumup_topup_status(
    checkout_id: str,
    _: None = Depends(_require_kasse_or_admin),
    db: Session = Depends(get_db),
):
    """Pollt Topup-Zahlungsstatus; schreibt Guthaben genau einmal bei PAID gut."""
    if _DEMO_MODE:
        created = _demo_checkouts.get(checkout_id, time.time())
        status  = "PAID" if time.time() - created >= 4 else "PENDING"
    else:
        try:
            status = _sumup.get_web_checkout_status(checkout_id)
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"SumUp-Fehler: {exc}")
    _settle_topup(checkout_id, status, db)
    return {"status": status}


def _topup_reconcile_loop() -> None:
    """Schreibt bezahlte Aufladungen auch gut, wenn die Kasse nicht mehr nachfragt
    (Neustart, Kunde ist weggegangen). Offene Checkouts der letzten 24 h, alle 5 Minuten."""
    while True:
        time.sleep(300)
        if _DEMO_MODE or not os.getenv("SUMUP_API_KEY"):
            continue
        db = SessionLocal()
        try:
            cutoff = get_local_now() - timedelta(hours=24)
            open_ids = [t.checkout_id for t in db.query(models.PendingTopup).filter(
                models.PendingTopup.credited == False,
                models.PendingTopup.created_at >= cutoff,
            ).all()]
            for cid in open_ids:
                try:
                    _settle_topup(cid, _sumup.get_web_checkout_status(cid), db)
                except Exception as e:
                    db.rollback()  # sonst scheitern alle weiteren Abgleiche dieses Durchlaufs
                    logger.debug(f"SumUp-Abgleich für {cid} fehlgeschlagen: {e}")
        except Exception as e:
            logger.warning(f"SumUp-Abgleich fehlgeschlagen: {e}")
        finally:
            db.close()

threading.Thread(target=_topup_reconcile_loop, daemon=True, name="topup-reconcile").start()


# ── Tankstelle und Gutscheine ─────────────────────────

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


_feature_context = SimpleNamespace(
    require_admin=_require_admin,
    require_administrator=_require_administrator,
    require_kasse_or_admin=_require_kasse_or_admin,
    get_session=_get_session,
    read_settings=_read_settings,
    write_settings=_write_settings,
    settings_update_lock=_settings_update_lock,
    verify_member=_verify_member,
    log_activity=log_activity,
    xl_safe=_xl_safe,
    demo_mode=_DEMO_MODE,
    sumup_create=lambda body: sumup_create_checkout(body, None),
    sumup_status=lambda checkout_id, ptype: sumup_checkout_status(checkout_id, ptype, None)["status"],
    sumup_terminate=lambda: sumup_terminate_terminal(None),
    sumup_deactivate=lambda checkout_id: True if _DEMO_MODE else _sumup.deactivate_web_checkout(checkout_id),
    migrate_database=_migrate_restored_database,
    logout_all=_logout_all,
    kontoauszug=lambda user_id, month, db: get_kontoauszug(user_id=user_id, month=month, db=db, _=""),
    balance_log_pattern=_BALANCE_LOG_RE,
)
fuel.register(app, _feature_context)
vouchers.register(app, _feature_context)
report.register(app, _feature_context)
backup.register(app, _feature_context)
notify.register(app, _feature_context)
mailtemplates.register(app, _feature_context)
events.register(app, _feature_context)


def _refresh_vf_stock() -> None:
    db = SessionLocal()
    try:
        if refresh_stock_from_vereinsflieger(db):
            manager.broadcast_sync("products_changed")
    finally:
        db.close()


vf_queue.register(app, _feature_context, _refresh_vf_stock)


# SPA-Fallback: alle unbekannten GET-Routen liefern index.html (React Router)
@app.get("/{full_path:path}")
async def serve_spa(full_path: str):
    index_path = os.path.join(web_path, "index.html")
    if os.path.exists(index_path):
        # Handy-Seiten brauchen ihr Manifest schon im ausgelieferten HTML, sonst startet "Zum Home-Bildschirm" die Kasse
        manifest = _PHONE_MANIFESTS.get("/" + full_path.strip("/"))
        if manifest:
            with open(index_path, encoding="utf-8") as f:
                html = f.read().replace('href="/manifest.webmanifest"', f'href="{manifest}"')
            html = html.replace('href="/apple-touch-icon.png"', f'href="/icon-{full_path.strip("/")}-180.png"')
            html = html.replace('name="apple-mobile-web-app-title" content="Kantine"', f'name="apple-mobile-web-app-title" content="{"Fest" if manifest.endswith("fest.webmanifest") else "Tanken"}"')
            # "black" statt "black-translucent": Die Seite beginnt unter der Statusleiste und läuft nicht darunter
            html = html.replace('name="apple-mobile-web-app-status-bar-style" content="black-translucent"', 'name="apple-mobile-web-app-status-bar-style" content="black"')
            return HTMLResponse(html, headers=_INDEX_HEADERS)
        return FileResponse(index_path, headers=_INDEX_HEADERS)
    raise HTTPException(status_code=404, detail="Not found")