"""Gemeinsame Grundlagen: Logging, Version, Einstellungen, Aktivitätsprotokoll."""
import backup
import copy
import events
import fuel
import json
import logging
import mailtemplates
import notify
import os
import report
import subprocess
import threading
import time
import vf_queue
import vouchers
from dotenv import load_dotenv
from logging.handlers import RotatingFileHandler
from models import ActivityLog, get_local_now
from passlib.context import CryptContext
from sqlalchemy.orm import Session

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


# password hashing (use pbkdf2_sha256 to avoid bcrypt native backend issues in CI/tests)
pwd_context = CryptContext(schemes=["pbkdf2_sha256"], deprecated="auto")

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
    with open(os.path.join(BACKEND_DIR, "..", "VERSION"), encoding="utf-8") as _vf:
        APP_VERSION = _vf.read().strip()
except OSError:
    try:
        APP_VERSION = subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=BACKEND_DIR,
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

_DEMO_MODE = os.environ.get("DEMO_MODE") == "1"

# ── Thread-Locks ──────────────────────────────────────────────────────────────
_settings_lock  = threading.Lock()   # schützt settings.json Lese-/Schreibzugriffe

_settings_update_lock = threading.Lock()  # eine Änderung der Einstellungen nach der anderen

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

# Webverzeichnis (gebautes Frontend)
web_path = "frontend"

# Produktbilder
PRODUCT_IMAGES_DIR = "product-images"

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

def _xl_safe(value):
    """Neutralisiert Tabellen-Formeln: Texte, die mit = + - @ beginnen, würde Excel/LibreOffice
    sonst als Formel auswerten (Kommentare und Namen kommen teils von der Kasse)."""
    if isinstance(value, str) and value[:1] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + value
    return value
