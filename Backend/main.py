import asyncio
import backup
import events
import fuel
import gpio_lock
import json
import mailtemplates
import models
import notify
import os
import re
import report
import secrets
import sumup as _sumup
import vf_queue
import vouchers
from contextlib import asynccontextmanager
from database import SessionLocal
from fastapi import FastAPI, HTTPException, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from services import refresh_stock_from_vereinsflieger
from types import SimpleNamespace
from api import demo, maintenance
from api.config import _kiosk_secret
from api.core import (
    DEFAULT_SETTINGS,
    PRODUCT_IMAGES_DIR,
    _DEMO_MODE,
    _read_settings,
    _settings_update_lock,
    _write_settings,
    _xl_safe,
    log_activity,
    logger,
    pwd_context,
    web_path,
)
from api.db_setup import _migrate_db, _migrate_restored_database
from api.kasse import _verify_member
from api.pages import _INDEX_HEADERS, _PHONE_MANIFESTS, branded_index
from api.payments import sumup_checkout_status, sumup_create_checkout, sumup_terminate_terminal
from api.realtime import manager
from api.sessions import (
    ADMIN_RECOVERY_FILE,
    _get_session,
    _load_sessions,
    _logout_all,
    _require_admin,
    _require_administrator,
    _require_kasse_or_admin,
    _save_sessions,
)
from api.users import _BALANCE_LOG_RE, get_kontoauszug
from api import auth, config, disputes, kasse, member_phone, pages, payments, products, realtime, sessions, system, transactions, users


@asynccontextmanager
async def lifespan(_: FastAPI):
    realtime._event_loop = asyncio.get_running_loop()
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
    UPLOAD_PATHS = re.compile(r"^/(admin/logo|products/\d+/image|import-users/csv|voucher-templates(/image)?|mail-design/logo)$")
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
app.middleware("http")(maintenance.block_during_maintenance)
app.middleware("http")(demo.block_in_demo)

@app.exception_handler(RequestValidationError)
async def validation_error_handler(_: Request, exc: RequestValidationError):
    """Wie der FastAPI-Standard, aber ohne die abgelehnte Eingabe zurückzuschicken:
    NaN darin ließe sich nicht als JSON ausgeben (500 statt 422)."""
    errors = [{k: e[k] for k in ("type", "loc", "msg") if k in e} for e in exc.errors()]
    return JSONResponse(status_code=422, content={"detail": jsonable_encoder(errors)})

# Assets mounten (CSS, JS, Bilder)
app.mount("/assets", StaticFiles(directory=os.path.join(web_path, "assets")), name="assets")

os.makedirs(PRODUCT_IMAGES_DIR, exist_ok=True)

app.mount("/product-images", StaticFiles(directory=PRODUCT_IMAGES_DIR), name="product-images")

# Reihenfolge ist unkritisch, solange der SPA-Fallback ganz unten in dieser Datei bleibt
for _module in (realtime, pages, system, kasse, products, users, auth, transactions, payments, config, member_phone, disputes):
    app.include_router(_module.router)

_feature_context = SimpleNamespace(
    require_admin=_require_admin,
    require_administrator=_require_administrator,
    require_kasse_or_admin=_require_kasse_or_admin,
    get_session=_get_session,
    read_settings=_read_settings,
    write_settings=_write_settings,
    settings_update_lock=_settings_update_lock,
    verify_member=_verify_member,
    check_device=member_phone._check_device,
    note_fail=member_phone._note_fail,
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
async def serve_spa(full_path: str, request: Request):
    index_path = os.path.join(web_path, "index.html")
    if os.path.exists(index_path):
        # Handy-Seiten brauchen ihr Manifest schon im ausgelieferten HTML, sonst startet "Zum Home-Bildschirm" die Kasse
        manifest = _PHONE_MANIFESTS.get("/" + full_path.strip("/"))
        if manifest:
            with open(index_path, encoding="utf-8") as f:
                html = f.read().replace('href="/manifest.webmanifest"', f'href="{manifest}"')
            html = html.replace('href="/apple-touch-icon.png"', f'href="/icon-{full_path.strip("/")}-180.png"')
            html = html.replace('name="apple-mobile-web-app-title" content="Kantine"', f'name="apple-mobile-web-app-title" content="{full_path.strip("/").capitalize()}"')
            # "black" statt "black-translucent": Die Seite beginnt unter der Statusleiste und läuft nicht darunter
            html = html.replace('name="apple-mobile-web-app-status-bar-style" content="black-translucent"', 'name="apple-mobile-web-app-status-bar-style" content="black"')
            # iPhone/iPad: Mit Manifest startet die Home-Bildschirm-App bei start_url und verliert das Token aus
            # der Adresse. Ohne Manifest merkt sich iOS die Adresse samt Token.
            if re.search(r"iPhone|iPad|Macintosh", request.headers.get("user-agent", "")):
                html = html.replace(f'<link rel="manifest" href="{manifest}" />', "")
            return HTMLResponse(branded_index(html), headers=_INDEX_HEADERS)
        with open(index_path, encoding="utf-8") as f:
            return HTMLResponse(branded_index(f.read()), headers=_INDEX_HEADERS)
    raise HTTPException(status_code=404, detail="Not found")
