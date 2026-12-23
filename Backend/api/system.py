"""Status, Warnungen, Neustart, Updates, Protokolle und Backup-Download."""
import models
import os
import requests
import schemas
import sqlite3 as _sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from database import get_db
from datetime import datetime, timedelta, timezone
from fastapi import APIRouter, Depends, HTTPException, Header
from fastapi.responses import FileResponse
from models import ActivityLog, Transaction
from sqlalchemy import func as sql_func
from sqlalchemy.orm import Session
from starlette.background import BackgroundTask
from typing import Optional
from api.core import APP_VERSION, BACKEND_DIR, LOG_FILE, _GITHUB_REPO, _read_settings, _uptime_seconds, logger
from api.sessions import (
    _exit_for_restart,
    _get_session,
    _require_admin,
    _require_administrator,
    _save_sessions,
)

router = APIRouter()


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

@router.get("/status")
def read_status():
    return {"message": "Kantinen-Backend läuft"}

@router.get("/status/info")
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

@router.get("/status/alerts")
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
            models.Product.stock <= sql_func.coalesce(models.Product.min_stock, LOW_STOCK_THRESHOLD),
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

@router.post("/admin/stop")
def stop_backend(_: str = Depends(_require_administrator)):
    threading.Timer(0.3, lambda: os._exit(0)).start()
    return {"status": "stopping"}

@router.post("/admin/restart")
def restart_backend(_: str = Depends(_require_administrator)):
    def _restart():
        import time
        time.sleep(2)
        if sys.platform == "win32":
            # Windows: neuen Prozess spawnen (kein systemd vorhanden)
            script_dir = BACKEND_DIR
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

@router.get("/admin/check-update")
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

@router.post("/admin/trigger-update")
def trigger_update(_: str = Depends(_require_administrator)):
    """Startet kantine-autoupdate.service. Als eigener Dienst überlebt das Script den Neustart des Backends."""
    if sys.platform == "win32":
        raise HTTPException(status_code=400, detail="Updates sind nur auf Linux/Raspberry Pi verfügbar.")
    request_file = os.path.join(BACKEND_DIR, ".update-requested")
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

@router.post("/admin/restart-kiosk")
def restart_kiosk(_: str = Depends(_require_administrator)):
    if sys.platform == "win32":
        raise HTTPException(status_code=400, detail="Kiosk-Neustart nur auf Linux/Raspberry Pi verfügbar.")
    def _restart():
        subprocess.run(["pkill", "-f", "chromium"], check=False)
        # lwrespawn (Pi OS Desktop) startet den Browser selbst wieder; sonst hier von Hand
        time.sleep(4)
        if subprocess.run(["pgrep", "-f", "chromium"], capture_output=True).returncode == 0:
            return
        script_dir = BACKEND_DIR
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

@router.get("/logs/backend")
def get_backend_logs(lines: int = 150, _: str = Depends(_require_administrator)):
    try:
        with open(LOG_FILE, "r", encoding="utf-8") as f:
            content = f.readlines()
        return {"lines": [l.rstrip() for l in content[-lines:]]}
    except FileNotFoundError:
        return {"lines": ["[Noch keine Logdatei vorhanden — Backend neu starten]"]}

@router.get("/admin/backup")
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

@router.get("/logs", response_model=list[schemas.ActivityLogOut])
def get_logs(limit: int = 100, db: Session = Depends(get_db), _: str = Depends(_require_admin)):
    """Retrieve activity logs, most recent first"""
    logs = db.query(ActivityLog).order_by(ActivityLog.timestamp.desc()).limit(limit).all()
    return logs
