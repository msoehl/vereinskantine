"""Tägliches Backup und Wiederherstellung.

Ein Backup ist eine ZIP-Datei mit Datenbank, Einstellungen und Bildern. Die .env mit den
Zugangsdaten ist bewusst nicht dabei, damit sie weder auf einem Stick noch in einer E-Mail landet.
Gespeichert wird immer auf dem Gerät, auf Wunsch zusätzlich auf einem USB-Stick und per E-Mail."""
import glob
import json
import logging
import os
import re
import shutil
import sqlite3
import tempfile
import threading
import time
import zipfile
from datetime import date

from fastapi import Depends, File, HTTPException, UploadFile
from fastapi.responses import FileResponse

import mailer
from database import SessionLocal
from models import get_local_now
from textutil import clean_text

logger = logging.getLogger(__name__)

DEFAULT_SETTINGS = {"backup_enabled": True, "backup_usb": "", "backup_mail": "off", "backup_email": "",
                    "backup_last": "", "backup_last_mail": "", "backup_error": ""}
SECRET_SETTINGS = tuple(DEFAULT_SETTINGS)

BACKUP_DIR = os.path.join("..", "backups")  # derselbe Ordner wie die Sicherungen vor Updates
USB_FOLDER = "VereinsKantine-Backup"
DB_NAME = "kantine.db"
FOLDERS = ("product-images", "voucher-templates", "branding")
_KEEP_DAILY = 14
_KEEP_SAFETY = 5
_MAX_MAIL_BYTES = 15 * 1024 * 1024
_MAX_UNPACKED_BYTES = 500 * 1024 * 1024
_NAME = re.compile(r"[A-Za-z0-9._-]+\.(zip|db)")
_EMAIL = re.compile(r"[^@\s,;<>\"]+@[^@\s,;<>\"]+\.[^@\s,;<>\"]+")
_lock = threading.Lock()


def drives() -> list:
    """Eingesteckte Datenträger, auf die geschrieben werden darf."""
    override = os.getenv("BACKUP_DRIVE_ROOTS")  # für Tests und ungewöhnliche Einhängepunkte
    patterns = override.split(os.pathsep) if override else ["/media/*/*", "/media/*", "/mnt/*"]
    found = []
    for pattern in patterns:
        for path in sorted(glob.glob(pattern)):
            if os.path.isdir(path) and (override or os.path.ismount(path)) and os.access(path, os.W_OK):
                found.append(path)
    return found


def make_zip(target: str, with_files: bool = True) -> None:
    os.makedirs(os.path.dirname(target) or ".", exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        snapshot = os.path.join(tmp, DB_NAME)
        src = sqlite3.connect(DB_NAME)
        dst = sqlite3.connect(snapshot)
        try:
            src.backup(dst)  # ein einfaches Kopieren könnte mitten in einem Schreibvorgang landen
        finally:
            dst.close()
            src.close()
        partial = target + ".tmp"
        with zipfile.ZipFile(partial, "w", zipfile.ZIP_DEFLATED) as z:
            z.write(snapshot, DB_NAME)
            if os.path.exists("settings.json"):
                z.write("settings.json", "settings.json")
            if with_files:
                for folder in FOLDERS:
                    if os.path.isdir(folder):
                        for name in sorted(os.listdir(folder)):
                            path = os.path.join(folder, name)
                            if os.path.isfile(path):
                                z.write(path, f"{folder}/{name}")
        os.replace(partial, target)  # nie eine halb geschriebene Sicherung hinterlassen


def _prune(folder: str, prefix: str, keep: int) -> None:
    for old in sorted(glob.glob(os.path.join(glob.escape(folder), f"{prefix}*.zip")))[:-keep]:
        os.remove(old)


def list_backups() -> list:
    files = []
    if os.path.isdir(BACKUP_DIR):
        for name in os.listdir(BACKUP_DIR):
            path = os.path.join(BACKUP_DIR, name)
            if _NAME.fullmatch(name) and os.path.isfile(path):
                files.append({"name": name, "size": os.path.getsize(path), "date": os.path.getmtime(path)})
    return sorted(files, key=lambda f: -f["date"])


def _unpack(source: str, tmp: str) -> dict:
    """Entpackt nur bekannte Dateien. Gibt zurück, was in der Sicherung steckt."""
    with open(source, "rb") as f:
        head = f.read(16)
    if head.startswith(b"SQLite format 3"):  # einfacher Datenbank-Download oder Sicherung vor einem Update
        shutil.copy(source, os.path.join(tmp, DB_NAME))
        return {"settings": None, "files": None}
    if not zipfile.is_zipfile(source):
        raise HTTPException(status_code=400, detail="Das ist keine Backup-Datei")
    files: list = []
    settings = None
    with zipfile.ZipFile(source) as z:
        if sum(i.file_size for i in z.infolist()) > _MAX_UNPACKED_BYTES:
            raise HTTPException(status_code=400, detail="Die Backup-Datei ist zu groß")
        if DB_NAME not in z.namelist():
            raise HTTPException(status_code=400, detail="In der Datei steckt keine Kantinen-Datenbank")
        for info in z.infolist():
            folder, _, name = info.filename.partition("/")
            if info.filename == DB_NAME:
                with z.open(info) as src, open(os.path.join(tmp, DB_NAME), "wb") as dst:
                    shutil.copyfileobj(src, dst)
            elif info.filename == "settings.json":
                try:
                    settings = json.loads(z.read(info).decode("utf-8"))
                    if not isinstance(settings, dict):
                        raise ValueError
                except ValueError:
                    raise HTTPException(status_code=400, detail="Die Einstellungen in der Datei sind beschädigt")
            elif folder in FOLDERS and name and name == os.path.basename(name) and "\\" not in name and name not in (".", ".."):
                path = os.path.join(tmp, f"{len(files)}.bin")
                with z.open(info) as src, open(path, "wb") as dst:
                    shutil.copyfileobj(src, dst)
                files.append((folder, name, path))
    return {"settings": settings, "files": files}


def _check_database(path: str) -> None:
    try:
        con = sqlite3.connect(path)
        try:
            if con.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                raise HTTPException(status_code=400, detail="Die Datenbank in der Datei ist beschädigt")
            tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if not {"users", "products", "transactions"} <= tables:
                raise HTTPException(status_code=400, detail="Das ist keine Kantinen-Datenbank")
            if not con.execute("SELECT 1 FROM users WHERE role='Administrator' AND admin_enabled=1").fetchone():
                raise HTTPException(status_code=400, detail="In diesem Backup gibt es keinen Administrator")
        finally:
            con.close()
    except sqlite3.Error:
        raise HTTPException(status_code=400, detail="Die Datenbank in der Datei ist beschädigt")


def register(app, ctx) -> None:
    def remember(**values) -> None:
        with ctx.settings_update_lock:
            settings = ctx.read_settings()
            settings.pop("demo_mode", None)
            settings.update(values)
            ctx.write_settings(settings)

    def send_mail(settings: dict, today: str) -> None:
        if not mailer.is_configured():
            raise RuntimeError("Der E-Mail-Versand ist noch nicht eingerichtet")
        club = str(settings.get("club_name") or "")
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "backup.zip")
            make_zip(path)
            note = ""
            if os.path.getsize(path) > _MAX_MAIL_BYTES:
                make_zip(path, with_files=False)
                note = "\nDie Bilder waren zu groß für eine E-Mail und fehlen hier.\n"
            if os.path.getsize(path) > _MAX_MAIL_BYTES:
                raise RuntimeError("Das Backup ist zu groß für eine E-Mail")
            with open(path, "rb") as f:
                data = f.read()
        body = ("Im Anhang liegt das Backup der Vereinskantine.\n"
                "Es enthält Mitgliederdaten und Guthaben. Bitte vertraulich aufbewahren.\n" + note +
                "\nWiederherstellen: Admin-Panel, Einstellungen, System, Backup.\n")
        mailer.send_file(settings["backup_email"], f"Backup der Vereinskantine vom {today}", body,
                         data, f"vereinskantine-backup-{today}.zip", club)

    def run() -> dict:
        """Sichert jetzt. Eine Sicherung pro Tag, spätere am selben Tag ersetzen sie."""
        with _lock:
            settings = ctx.read_settings()
            now = get_local_now()
            today = now.date().isoformat()
            name = f"sicherung_{today}.zip"
            local = os.path.join(BACKUP_DIR, name)
            errors = []
            values = {}
            try:
                make_zip(local)
                _prune(BACKUP_DIR, "sicherung_", _KEEP_DAILY)
                values["backup_last"] = now.isoformat(timespec="seconds")
            except Exception as e:
                errors.append(f"Speichern auf dem Gerät fehlgeschlagen: {e}")
            usb = settings.get("backup_usb")
            if usb and not errors:
                try:
                    # Nie in einen leeren Einhängepunkt schreiben, sonst landet alles auf der SD-Karte
                    if usb not in drives():
                        raise RuntimeError("nicht eingesteckt")
                    folder = os.path.join(usb, USB_FOLDER)
                    os.makedirs(folder, exist_ok=True)
                    shutil.copyfile(local, os.path.join(folder, name))
                    _prune(folder, "sicherung_", _KEEP_DAILY)
                except Exception as e:
                    errors.append(f"USB-Stick: {e}")
            mode = settings.get("backup_mail")
            if mode in ("daily", "weekly") and settings.get("backup_email"):
                last = str(settings.get("backup_last_mail") or "")
                due = not last or (now.date() - date.fromisoformat(last)).days >= (1 if mode == "daily" else 7)
                if due:
                    try:
                        send_mail(settings, today)
                        values["backup_last_mail"] = today
                    except Exception as e:
                        errors.append(f"E-Mail: {e}")
            values["backup_error"] = "; ".join(errors)[:500]
            remember(**values)
            if errors:
                logger.warning(f"Backup: {values['backup_error']}")
            return values

    def run_due() -> bool:
        settings = ctx.read_settings()
        if not settings.get("backup_enabled") or not settings.get("setup_complete"):
            return False
        # nach einem Fehler (Stick nicht eingesteckt, Mail abgelehnt) stündlich erneut versuchen
        if str(settings.get("backup_last") or "")[:10] >= get_local_now().date().isoformat() and not settings.get("backup_error"):
            return False
        run()
        return True

    def loop() -> None:
        while True:
            time.sleep(90)
            try:
                if not ctx.demo_mode:
                    run_due()
            except Exception as e:
                logger.warning(f"Backup fehlgeschlagen: {e}")
            time.sleep(3510)

    threading.Thread(target=loop, daemon=True, name="daily-backup").start()

    def restore(source: str, label: str, user: str) -> dict:
        if ctx.demo_mode:
            raise HTTPException(status_code=400, detail="Im Demo-Modus wird nichts wiederhergestellt")
        with _lock, tempfile.TemporaryDirectory() as tmp:
            content = _unpack(source, tmp)
            database_file = os.path.join(tmp, DB_NAME)
            _check_database(database_file)
            # Den jetzigen Stand zuerst sichern, damit ein Fehlgriff umkehrbar bleibt
            stamp = get_local_now().strftime("%Y-%m-%d_%H%M%S")
            safety = f"vor-wiederherstellung_{stamp}.zip"
            make_zip(os.path.join(BACKUP_DIR, safety))
            _prune(BACKUP_DIR, "vor-wiederherstellung_", _KEEP_SAFETY)

            src = sqlite3.connect(database_file)
            dst = sqlite3.connect(DB_NAME, timeout=30)
            try:
                src.backup(dst)
            finally:
                dst.close()
                src.close()
            ctx.migrate_database()  # ein älteres Backup kennt neue Spalten noch nicht

            if content["settings"] is not None:
                with ctx.settings_update_lock:
                    content["settings"].pop("demo_mode", None)
                    ctx.write_settings(content["settings"])
            if content["files"] is not None:
                for folder in FOLDERS:
                    os.makedirs(folder, exist_ok=True)
                    for name in os.listdir(folder):
                        path = os.path.join(folder, name)
                        if os.path.isfile(path):
                            os.remove(path)
                for folder, name, path in content["files"]:
                    shutil.copyfile(path, os.path.join(folder, name))

            db = SessionLocal()
            try:
                ctx.log_activity(db, "import", "settings", None, "backup", f'Backup "{label}" wiederhergestellt', user=user)
            finally:
                db.close()
        ctx.logout_all()  # Benutzer und Rechte können jetzt andere sein
        return {"safety": safety}

    def existing(name: str) -> str:
        if not any(f["name"] == name for f in list_backups()):
            raise HTTPException(status_code=404, detail="Backup nicht gefunden")
        return os.path.join(BACKUP_DIR, name)

    def state() -> dict:
        s = ctx.read_settings()
        available = drives()
        return {"enabled": bool(s.get("backup_enabled")), "usb": s.get("backup_usb") or "", "drives": available,
                "mail": s.get("backup_mail") or "off", "email": s.get("backup_email") or "",
                "mail_ready": mailer.is_configured(), "last": s.get("backup_last") or "",
                "error": s.get("backup_error") or "", "files": list_backups(), "demo": ctx.demo_mode}

    @app.get("/admin/backups")
    def get_backups(_: str = Depends(ctx.require_administrator)):
        return state()

    @app.post("/admin/backups")
    def save_backup_settings(body: dict, _: str = Depends(ctx.require_administrator)):
        current = ctx.read_settings()
        usb = str(body.get("usb") or "")
        if usb and usb != current.get("backup_usb") and usb not in drives():
            raise HTTPException(status_code=400, detail="Dieser USB-Stick ist nicht eingesteckt")
        mode = body.get("mail")
        if mode not in ("off", "daily", "weekly"):
            raise HTTPException(status_code=400, detail="Bitte wählen, wie oft das Backup gemailt wird")
        email = clean_text(body.get("email"), 200).strip()
        if email and not _EMAIL.fullmatch(email):
            raise HTTPException(status_code=400, detail="Bitte eine gültige E-Mail-Adresse angeben")
        if mode != "off" and not email:
            raise HTTPException(status_code=400, detail="Bitte eine E-Mail-Adresse angeben")
        remember(backup_enabled=body.get("enabled") is True, backup_usb=usb, backup_mail=mode,
                 backup_email=email, backup_error="")
        return state()

    @app.post("/admin/backups/run")
    def run_backup(_: str = Depends(ctx.require_administrator)):
        if ctx.demo_mode:
            raise HTTPException(status_code=400, detail="Im Demo-Modus gibt es keine Backups")
        run()
        return state()

    @app.get("/admin/backup-zip")
    def download_full_backup(_: str = Depends(ctx.require_administrator)):
        folder = tempfile.mkdtemp()
        path = os.path.join(folder, "backup.zip")
        make_zip(path)
        from starlette.background import BackgroundTask
        return FileResponse(path, media_type="application/zip",
                            filename=f"vereinskantine-backup-{get_local_now():%Y-%m-%d_%H%M}.zip",
                            background=BackgroundTask(shutil.rmtree, folder, ignore_errors=True))

    @app.get("/admin/backups/{name}")
    def download_backup_file(name: str, _: str = Depends(ctx.require_administrator)):
        return FileResponse(existing(name), media_type="application/octet-stream", filename=name)

    @app.post("/admin/backups/{name}/restore")
    def restore_backup_file(name: str, user: str = Depends(ctx.require_administrator)):
        path = existing(name)
        with tempfile.TemporaryDirectory() as tmp:
            copy = os.path.join(tmp, name)  # das Aufräumen alter Sicherungen darf die Quelle nicht treffen
            shutil.copyfile(path, copy)
            return restore(copy, name, user)

    @app.post("/admin/restore")
    def restore_upload(file: UploadFile = File(...), user: str = Depends(ctx.require_administrator)):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "upload")
            with open(path, "wb") as f:
                shutil.copyfileobj(file.file, f)
            return restore(path, clean_text(file.filename, 80) or "Datei", user)

    app.state.run_due_backup = run_due  # für Tests
