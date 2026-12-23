"""Tankstelle: Flugzeuge, Tankbelege, Export nach Excel und Abgleich mit Vereinsflieger.

Die Routen werden über register() an die App gehängt; Anmeldung, Einstellungen und
PIN-Prüfung kommen aus main.py.
"""
import secrets
import hashlib
import io
import json
import os
import time
import logging
import math
import re
import threading
from collections import Counter
from datetime import datetime, timedelta
from typing import Optional

from fastapi import BackgroundTasks, Depends, Header, HTTPException, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from sqlalchemy import func
from sqlalchemy.orm import Session

import fuel_invoice
import models
import schemas
import vereinsflieger
from database import SessionLocal, get_db
from models import get_local_now
from phonelink import qr_link
from textutil import clean_text, int_id, number

logger = logging.getLogger(__name__)

CUSTOMER_TYPES = ("club", "private", "foreign")
_CUSTOMER_LABELS = {"club": "Verein", "private": "Privat", "foreign": "Fremd"}

# Ein Beleg nach dem anderen (Belegnummer eindeutig) und nie zwei Exporte gleichzeitig (Doppelbuchung)
_receipt_lock = threading.RLock()
_export_lock = threading.Lock()

DEFAULT_SETTINGS = {
    "fuel_enabled": False,
    "fuel_types": [{"name": "AVGAS 100LL", "price": 0}, {"name": "JET A-1", "price": 0}, {"name": "MoGas", "price": 0}],
    "fuel_memberids": {"club": "", "private": "", "foreign": ""},  # Käufer-Mitgliedsnr. in Vereinsflieger je Kundenart
    "fuel_spid": 0,                          # Sphäre der Tankbuchungen
    "fuel_comment_format": "#{nr} {pilot}",  # Bemerkung der Buchung; Platzhalter {nr} {pilot} {registration}
    "fuel_export_enabled": False,            # Tankbelege nach Vereinsflieger buchen
}
DEFAULT_SETTINGS.update(fuel_invoice.DEFAULT_SETTINGS)
EDITABLE_SETTINGS = set(DEFAULT_SETTINGS)


def validate_settings(setting: dict) -> None:
    """Prüft und bereinigt die Tankstellen-Einstellungen, bevor sie gespeichert werden."""
    def fail(msg: str):
        raise HTTPException(status_code=400, detail=msg)

    fuel_invoice.validate_settings(setting)
    for key in ("fuel_enabled", "fuel_export_enabled"):
        if key in setting:
            setting[key] = bool(setting[key])
    if "fuel_types" in setting:
        raw = setting["fuel_types"]
        if not isinstance(raw, list) or len(raw) > 20:
            fail("Ungültige Liste der Kraftstoffsorten")
        types, names = [], set()
        for t in raw:
            if not isinstance(t, dict):
                fail("Ungültige Kraftstoffsorte")
            name = clean_text(t.get("name"), 40)
            if not name:
                fail("Jede Kraftstoffsorte braucht einen Namen")
            if name.lower() in names:
                fail(f"Kraftstoffsorte doppelt: {name}")
            names.add(name.lower())
            price = number(t.get("price") or 0)
            if price is None or not 0 <= price < 100:
                fail(f"Ungültiger Preis für {name}")
            entry = {"name": name, "price": round(price, 3)}
            for c in CUSTOMER_TYPES:  # leer: kein fester Preis, der Pilot gibt ihn ein; 0: kostenlos
                raw_price = t.get(f"price_{c}")
                if raw_price is None or str(raw_price).strip() == "":
                    entry[f"price_{c}"] = None
                    continue
                special = number(raw_price)
                if special is None or not 0 <= special < 100:
                    fail(f"Ungültiger Preis für {name} ({c})")
                entry[f"price_{c}"] = round(special, 3)
            for key in ("articleid", *(f"articleid_{c}" for c in CUSTOMER_TYPES)):
                if key in t:
                    entry[key] = clean_text(t.get(key), 20)
            last_no = clean_text(t.get("last_receipt_no"), 9)  # zuletzt vergebene Belegnummer dieser Sorte
            if last_no and not (last_no.isascii() and last_no.isdigit()):
                fail(f"Die letzte Belegnummer von {name} besteht nur aus Ziffern")
            entry["last_receipt_no"] = str(int(last_no)) if last_no else ""
            types.append(entry)
        setting["fuel_types"] = types
    if "fuel_memberids" in setting:
        raw = setting["fuel_memberids"]
        if not isinstance(raw, dict):
            fail("Ungültige Käufer-Mitgliedsnummern")
        ids = {}
        for c in CUSTOMER_TYPES:
            value = clean_text(raw.get(c), 12)
            if value and not (value.isascii() and value.isalnum()):
                fail("Mitgliedsnummern bestehen nur aus Buchstaben und Ziffern")
            ids[c] = value
        setting["fuel_memberids"] = ids
    if "fuel_spid" in setting:
        value = number(setting["fuel_spid"] or 0)
        if value is None or not 0 <= value < 10 ** 9 or value != int(value):
            fail("Ungültige Sphäre")
        setting["fuel_spid"] = int(value)
    if "fuel_comment_format" in setting:
        setting["fuel_comment_format"] = clean_text(setting["fuel_comment_format"], 100) or "#{nr} {pilot}"


# ── Bemerkung der Vereinsflieger-Buchung ──────────────────────────────────────

_LEGACY_COMMENT_RE = re.compile(r"\s*(?:#|beleg(?:\s*nr\.?)?[\s:]*)\s*(\d+)[\s,;:-]*(.*)", re.IGNORECASE)
_COMMENT_PLACEHOLDERS = {"{nr}": r"(?P<nr>\d+)", "{pilot}": r"(?P<pilot>.*?)", "{registration}": r"(?P<reg>\S+)"}


def _comment_regex(fmt: str):
    """Macht aus einem Bemerkungsformat wie "#{nr} {pilot}" einen Regex; None bei ungültigem Format."""
    parts = re.split(r"(\{nr\}|\{pilot\}|\{registration\})", fmt or "")
    pat = "".join(_COMMENT_PLACEHOLDERS.get(p, re.escape(p).replace(r"\ ", r"\s*")) for p in parts)
    try:
        return re.compile(r"^\s*" + pat + r"\s*$", re.IGNORECASE)
    except re.error:  # z.B. Platzhalter doppelt verwendet
        return None


def _parse_comment(comment: str, fmt: Optional[str]):
    """Belegnummer und Pilot aus der Vereinsflieger-Bemerkung: erst nach dem eingestellten Format,
    sonst nach gängigen Mustern (#12 Name, Beleg 12 Name, Beleg Nr.: 12 - Name)."""
    rx = _comment_regex(fmt) if fmt else None
    m = rx.match(comment) if rx else None
    if m and "nr" in rx.groupindex:
        return m.group("nr"), (m.group("pilot").strip(" ,;:-")[:100] if "pilot" in rx.groupindex else "")
    m = _LEGACY_COMMENT_RE.match(comment)
    if m:
        return m.group(1), m.group(2).strip()[:100]
    return None, comment.strip()[:100]


def _format_comment(fmt: Optional[str], nr, pilot: str, registration: str) -> str:
    text = (fmt or "#{nr} {pilot}").replace("{nr}", str(nr)).replace("{pilot}", pilot or "").replace("{registration}", registration or "")
    return re.sub(r"\s+", " ", text).strip(" ,;:-")


# ── Hilfen ────────────────────────────────────────────────────────────────────

def _clean_ctype(value, default: str = "club") -> str:
    return value if value in CUSTOMER_TYPES else default


def _positive(value) -> Optional[float]:
    v = number(value)
    return v if v is not None and 0 < v < 1e9 else None


def _aircraft_out(a: models.Aircraft) -> dict:
    return {"id": a.id, "registration": a.registration, "type": a.type or "",
            "customer_type": a.customer_type, "fuel_type": a.fuel_type or "", "active": bool(a.active),
            "tank_capacity": a.tank_capacity}


def _receipt_out(r: models.FuelReceipt) -> dict:
    return {"id": r.id, "aircraft_id": r.aircraft_id, "registration": r.registration,
            "customer_type": r.customer_type, "fuel_type": r.fuel_type, "liters": r.liters,
            "price_per_liter": r.price_per_liter, "total": r.total,
            "pilot_user_id": r.pilot_user_id, "pilot_name": r.pilot_name or "",
            "comment": r.comment or "", "timestamp": r.timestamp, "exported": bool(r.exported),
            "receipt_no": r.receipt_no or "", "counter": r.counter}


def _last_counter(db: Session, fuel_type: str) -> Optional[float]:
    """Letzter Zählerstand der Tankuhr dieser Sorte (die Uhr gilt für alle Kundenarten gemeinsam)."""
    r = (db.query(models.FuelReceipt.counter)
         .filter(models.FuelReceipt.fuel_type == fuel_type, models.FuelReceipt.counter.isnot(None))
         .order_by(models.FuelReceipt.timestamp.desc(), models.FuelReceipt.id.desc()).first())
    return r[0] if r else None


def _counter_gaps(db: Session) -> dict:
    """Belege, deren Zählerstand nicht zum vorherigen passt: id -> Liter, die die Uhr mehr (+) oder weniger (-)
    anzeigt als erfasst wurden. Belege ohne Zählerstand zählen mit ihren Litern zum nächsten mit Stand."""
    R = models.FuelReceipt
    gaps, last, since = {}, {}, {}
    for rid, fuel, liters, counter in (db.query(R.id, R.fuel_type, R.liters, R.counter)
                                       .order_by(R.timestamp, R.id)):
        since[fuel] = since.get(fuel, 0) + liters
        if counter is None:
            continue
        if fuel in last:
            diff = counter - last[fuel] - since[fuel]
            if abs(diff) > 1.0:   # gleiche Toleranz wie die Warnung beim Erfassen
                gaps[rid] = round(diff, 2)
        last[fuel], since[fuel] = counter, 0
    return gaps


def _receipts_in_month(db: Session, month: Optional[str], fuel_type: Optional[str] = None):
    q = db.query(models.FuelReceipt).order_by(models.FuelReceipt.timestamp.desc(), models.FuelReceipt.id.desc())
    if fuel_type:
        q = q.filter(models.FuelReceipt.fuel_type == fuel_type)
    if month:
        try:
            if not re.fullmatch(r"\d{4}-\d{2}", month):
                raise ValueError
            start = datetime.strptime(month, "%Y-%m")
            end = datetime(start.year + 1, 1, 1) if start.month == 12 else datetime(start.year, start.month + 1, 1)
        except ValueError:
            raise HTTPException(status_code=400, detail="Monat im Format JJJJ-MM angeben")
        q = q.filter(models.FuelReceipt.timestamp >= start, models.FuelReceipt.timestamp < end)
    return q.all()


def _item_price(item: dict) -> Optional[float]:
    """Preis eines Artikels aus der Auswahl; None, wenn Vereinsflieger keinen hinterlegt hat."""
    price = number(item.get("price"))
    return price if price is not None and 0 <= price < 100 else None


def _fuel_counts(db: Session) -> dict:
    """Anzahl der Tankbelege je Kennzeichen in den letzten 12 Monaten."""
    since = get_local_now().replace(tzinfo=None) - timedelta(days=365)
    rows = (db.query(models.FuelReceipt.registration, func.count(models.FuelReceipt.id))
            .filter(models.FuelReceipt.timestamp >= since).group_by(models.FuelReceipt.registration).all())
    return {reg: n for reg, n in rows}


def _article_price(article: dict) -> Optional[float]:
    """Aktuell gültiger Preis pro Einheit eines Vereinsflieger-Artikels; 0 heißt kostenlos, None: kein Preis hinterlegt."""
    try:
        return number((vereinsflieger.current_price(article.get("prices")) or {}).get("unitprice"))
    except (AttributeError, IndexError, KeyError, TypeError):
        return None


def _price(fuel_type: dict, ctype: str) -> Optional[float]:
    """Fester Literpreis der Sorte für die Kundenart (0 = kostenlos), None ohne Preis. Ein früher
    hinterlegter allgemeiner Preis gilt weiter, solange die Kundenart keinen eigenen hat."""
    own = number(fuel_type.get(f"price_{ctype}"))
    if own is not None:
        return own
    general = number(fuel_type.get("price")) or 0
    return general if general > 0 else None


def _article_id(fuel_type: dict, ctype: str) -> str:
    return str(fuel_type.get(f"articleid_{ctype}") or fuel_type.get("articleid") or "").strip()


# ── Routen ────────────────────────────────────────────────────────────────────

def register(app, ctx) -> None:
    def require_enabled() -> None:
        if not ctx.read_settings().get("fuel_enabled"):
            raise HTTPException(status_code=404, detail="Die Tankstelle ist nicht aktiviert")

    def require_vereinsflieger() -> dict:
        cfg = ctx.read_settings()
        if not cfg.get("vereinsflieger_enabled"):
            raise HTTPException(status_code=400, detail="Vereinsflieger ist nicht aktiviert")
        if ctx.demo_mode:
            raise HTTPException(status_code=400, detail="Im Demo-Modus gibt es keine Verbindung zu Vereinsflieger")
        return cfg

    def advance_receipt_number(fuel_type: str, receipt_no: Optional[str]) -> None:
        """Die gespeicherte letzte Belegnummer der Sorte rückt nach, wenn ein Beleg eine höhere Nummer trägt."""
        if not receipt_no or not (receipt_no.isascii() and receipt_no.isdigit()) or len(receipt_no) > 9:
            return
        with ctx.settings_update_lock:
            cfg = ctx.read_settings()
            for t in cfg.get("fuel_types", []):
                last = str(t.get("last_receipt_no") or "")
                if t.get("name") == fuel_type and last.isdigit() and int(receipt_no) > int(last):
                    t["last_receipt_no"] = str(int(receipt_no))
                    cfg.pop("demo_mode", None)
                    ctx.write_settings(cfg)
                    break

    def export_receipts(ids: Optional[list] = None, manual: bool = False) -> dict:
        """Bucht offene Tankbelege nach Vereinsflieger. Gebucht wird auf die feste Käufer-Nummer der
        Kundenart, sonst auf den Piloten. Ohne Mitgliedsnummer oder Artikel-ID bleibt der Beleg offen.
        Von Hand (manual) geht es auch bei ausgeschalteter automatischer Buchung."""
        result = {"exported": 0, "skipped": 0, "failed": 0}
        cfg = ctx.read_settings()
        if ctx.demo_mode or not cfg.get("vereinsflieger_enabled") or not (manual or cfg.get("fuel_export_enabled")):
            return result
        types = {t.get("name"): t for t in cfg.get("fuel_types", [])}
        buyers = cfg.get("fuel_memberids") or {}
        with _export_lock:
            db = SessionLocal()
            try:
                q = db.query(models.FuelReceipt).filter(models.FuelReceipt.exported.is_(False))
                if ids is not None:
                    q = q.filter(models.FuelReceipt.id.in_(ids))
                receipts = q.order_by(models.FuelReceipt.id).all()
                token = None
                for index, r in enumerate(receipts):
                    articleid = _article_id(types.get(r.fuel_type) or {}, r.customer_type)
                    pilot = db.get(models.User, r.pilot_user_id) if r.pilot_user_id else None
                    fixed = str(buyers.get(r.customer_type) or "").strip()
                    memberid = fixed or (pilot.ext_memberid if pilot else None)
                    if not articleid or not memberid:
                        result["skipped"] += 1
                        continue
                    if token is None:
                        try:
                            token = vereinsflieger.get_vereinsflieger_token()
                        except Exception as e:
                            logger.error(f"Vereinsflieger-Login für Tankbeleg-Export fehlgeschlagen: {e}")
                        if not token:
                            result["failed"] += len(receipts) - index
                            return result
                    comment = _format_comment(cfg.get("fuel_comment_format"), r.receipt_no or r.id,
                                              r.pilot_name or "", r.registration)
                    error = vereinsflieger.export_fuel_sale(
                        token, articleid, r.liters, memberid, comment, r.registration,
                        int(cfg.get("fuel_spid") or 0), r.counter,
                        r.timestamp.date().isoformat() if r.timestamp else None)
                    if error is None:
                        r.exported = True
                        result["exported"] += 1
                    else:
                        result["failed"] += 1
                        logger.error(f"Vereinsflieger-Export Tankbeleg {r.id} fehlgeschlagen: {error}")
                        db.add(models.ActivityLog(
                            action_type="export_error", entity_type="fuel_receipt", entity_id=r.id,
                            entity_name=r.registration, timestamp=get_local_now(),
                            description=f"Vereinsflieger-Export Tankbeleg {r.id} fehlgeschlagen: {error}"))
                    db.commit()
            finally:
                db.close()
        return result

    # ── Flugzeuge ──

    @app.get("/aircraft")
    def get_aircraft(db: Session = Depends(get_db), _: None = Depends(ctx.require_kasse_or_admin)):
        counts = _fuel_counts(db)
        return [{**_aircraft_out(a), "fuel_count": counts.get(a.registration, 0)}
                for a in db.query(models.Aircraft).order_by(models.Aircraft.registration).all()]

    def apply_aircraft(a: models.Aircraft, body: dict, db: Session) -> None:
        reg = clean_text(body.get("registration", a.registration), 20).upper()
        if not reg:
            raise HTTPException(status_code=400, detail="Kennzeichen fehlt")
        query = db.query(models.Aircraft).filter(models.Aircraft.registration == reg)
        if a.id:
            query = query.filter(models.Aircraft.id != a.id)
        if query.first():
            raise HTTPException(status_code=400, detail="Kennzeichen existiert bereits")
        capacity = a.tank_capacity
        if "tank_capacity" in body:
            raw = body.get("tank_capacity")
            capacity = _positive(raw)
            if raw not in (None, "", 0) and capacity is None:
                raise HTTPException(status_code=400, detail="Ungültiger Tankinhalt")
        a.registration = reg
        a.type = clean_text(body.get("type", a.type), 40) or None
        a.customer_type = _clean_ctype(body.get("customer_type"), a.customer_type or "club")
        a.fuel_type = clean_text(body.get("fuel_type", a.fuel_type), 40) or None
        a.active = bool(body.get("active", True if a.active is None else a.active))
        a.tank_capacity = capacity

    @app.post("/aircraft")
    def create_aircraft(body: dict, db: Session = Depends(get_db), user: str = Depends(ctx.require_admin)):
        a = models.Aircraft()
        apply_aircraft(a, {"registration": "", **body}, db)
        db.add(a)
        db.commit()
        db.refresh(a)
        ctx.log_activity(db, "add", "aircraft", a.id, a.registration, f"Flugzeug {a.registration} angelegt", user)
        return _aircraft_out(a)

    @app.put("/aircraft/{aircraft_id}")
    def update_aircraft(aircraft_id: int, body: dict, db: Session = Depends(get_db),
                        user: str = Depends(ctx.require_admin)):
        a = db.get(models.Aircraft, aircraft_id) if int_id(aircraft_id) else None
        if not a:
            raise HTTPException(status_code=404, detail="Flugzeug nicht gefunden")
        apply_aircraft(a, body, db)
        db.commit()
        ctx.log_activity(db, "edit", "aircraft", a.id, a.registration, f"Flugzeug {a.registration} geändert", user)
        return _aircraft_out(a)

    @app.delete("/aircraft/{aircraft_id}")
    def delete_aircraft(aircraft_id: int, db: Session = Depends(get_db), user: str = Depends(ctx.require_admin)):
        a = db.get(models.Aircraft, aircraft_id) if int_id(aircraft_id) else None
        if not a:
            raise HTTPException(status_code=404, detail="Flugzeug nicht gefunden")
        reg = a.registration
        db.delete(a)  # Belege behalten das Kennzeichen als Text
        db.commit()
        ctx.log_activity(db, "delete", "aircraft", aircraft_id, reg, f"Flugzeug {reg} gelöscht", user)
        return {"message": "Flugzeug gelöscht"}

    @app.post("/aircraft/from-receipts")
    def aircraft_from_receipts(body: dict, db: Session = Depends(get_db), user: str = Depends(ctx.require_admin)):
        """Legt Flugzeuge aus den Kennzeichen der Tankbelege an (Kundenart und Kraftstoff = häufigste je
        Kennzeichen) und verknüpft die Belege. {"preview": true} liefert nur die Liste."""
        existing = {a.registration: a for a in db.query(models.Aircraft).all()}
        stats: dict = {}
        for r in db.query(models.FuelReceipt).all():
            reg = (r.registration or "").strip().upper()
            if not reg or reg == "?":
                continue
            st = stats.setdefault(reg, {"ctype": Counter(), "fuel": Counter()})
            st["ctype"][r.customer_type] += 1
            st["fuel"][r.fuel_type] += 1
        result = [{"registration": reg, "customer_type": st["ctype"].most_common(1)[0][0],
                   "fuel_type": st["fuel"].most_common(1)[0][0]}
                  for reg, st in sorted(stats.items()) if reg not in existing]
        if body.get("preview"):
            return {"aircraft": result}
        for it in result:
            a = models.Aircraft(registration=it["registration"], customer_type=it["customer_type"],
                                fuel_type=it["fuel_type"], active=True)
            db.add(a)
            existing[it["registration"]] = a
        db.flush()
        linked = 0
        for r in db.query(models.FuelReceipt).filter(models.FuelReceipt.aircraft_id.is_(None)).all():
            a = existing.get((r.registration or "").strip().upper())
            if a:
                r.aircraft_id = a.id
                linked += 1
        db.commit()
        if result:
            ctx.log_activity(db, "import", "aircraft", None, None,
                             f"{len(result)} Flugzeuge aus Tankbelegen angelegt", user)
        return {"created": [it["registration"] for it in result], "linked": linked}

    # ── Tanken mit dem eigenen Handy ──
    #
    # An der Tanksäule hängt ein QR-Code. Sein Zugang erlaubt nur, einen Tankbeleg für ein
    # Mitglied anzulegen, das sich mit seinem PIN ausweist – sonst nichts.

    def phone_access(x_fuel_token: Optional[str] = Header(default=None)) -> None:
        cfg = ctx.read_settings()
        token = str(cfg.get("fuel_phone_token") or "")
        if not (cfg.get("fuel_enabled") and token and x_fuel_token
                and secrets.compare_digest(token.encode(), x_fuel_token.encode())):
            raise HTTPException(status_code=401, detail="Dieser QR-Code ist nicht mehr gültig")

    def set_phone_token(token: str) -> None:
        with ctx.settings_update_lock:
            cfg = ctx.read_settings()
            cfg.pop("demo_mode", None)  # wird bei jedem Lesen neu gesetzt, nicht speichern
            cfg["fuel_phone_token"] = token
            ctx.write_settings(cfg)

    @app.get("/fuel-phone")
    def phone_link(origin: str, _: str = Depends(ctx.require_administrator)):
        require_enabled()
        token = ctx.read_settings().get("fuel_phone_token")
        if not token:
            return {"active": False}
        return {"active": True, **qr_link(origin, f"/tanken#{token}")}

    @app.post("/fuel-phone")
    def new_phone_link(db: Session = Depends(get_db), user: str = Depends(ctx.require_administrator)):
        require_enabled()
        set_phone_token(secrets.token_urlsafe(18))
        ctx.log_activity(db, "edit", "fuel_phone", None, None, "Tankstelle: neuer QR-Code für Handys", user)
        return {"status": "ok"}

    @app.delete("/fuel-phone")
    def remove_phone_link(db: Session = Depends(get_db), user: str = Depends(ctx.require_administrator)):
        require_enabled()
        set_phone_token("")
        ctx.log_activity(db, "delete", "fuel_phone", None, None, "Tankstelle: Handy-Zugang abgeschaltet", user)
        return {"status": "ok"}

    @app.get("/tank-api/state")
    def phone_state(db: Session = Depends(get_db), _: None = Depends(phone_access)):
        cfg = ctx.read_settings()
        types = [{"name": t.get("name"), **{f"price_{c}": _price(t, c) for c in CUSTOMER_TYPES}}
                 for t in cfg.get("fuel_types", [])]
        aircraft = (db.query(models.Aircraft).filter(models.Aircraft.active.is_(True))
                    .order_by(models.Aircraft.registration).all())
        counts = _fuel_counts(db)
        return {
            "club": str(cfg.get("club_name") or ""),
            "fuel_types": [{**t, "counter": _last_counter(db, t["name"])} for t in types],
            "aircraft": [{"id": a.id, "registration": a.registration, "type": a.type,
                          "fuel_type": a.fuel_type, "customer_type": a.customer_type,
                          "fuel_count": counts.get(a.registration, 0)} for a in aircraft],
        }

    @app.get("/tank-api/members")
    def phone_members(q: str, db: Session = Depends(get_db), _: None = Depends(phone_access)):
        """Namenssuche statt Mitgliederliste: wer den QR-Code hat, soll nicht alle Namen abrufen."""
        query = clean_text(q, 60).lower()
        if len(query) < 2:
            return []
        users = db.query(models.User).filter(models.User.pos_enabled.is_(True)).order_by(models.User.username).all()
        return [{"id": u.id, "username": u.username, "pin_set": bool(u.kassen_pin)}
                for u in users if u.username != "Gästeverkauf" and query in u.username.lower()][:8]

    @app.post("/tank-api/receipts")
    def phone_receipt(body: dict, request: Request, background_tasks: BackgroundTasks, db: Session = Depends(get_db),
                      _: None = Depends(phone_access)):
        if int_id(body.get("pilot_user_id")) is None or not body.get("pilot_pin"):
            raise HTTPException(status_code=400, detail="Bitte wähle deinen Namen und gib deinen PIN ein")
        allowed = ("aircraft_id", "registration", "customer_type", "fuel_type", "liters", "counter",
                   "price_per_liter", "pilot_user_id", "pilot_pin", "force")  # nur Mitglieder, daher ohne Rechnung
        data = {k: body[k] for k in allowed if k in body}
        # Die PIN-Sperre gilt je Mitglied. Zusätzlich je Gerät, damit niemand reihum alle Namen durchprobiert.
        ip = ctx.check_device(request)
        # Nummer vergeben und speichern in einem Zug, sonst bekommen zwei Handys dieselbe
        try:
            with _receipt_lock:
                data["receipt_no"] = next_receipt_number(db, clean_text(body.get("fuel_type"), 40))["next"]
                return create_fuel_receipt(data, background_tasks, db, None, None)
        except HTTPException as e:
            if e.status_code == 401:
                ctx.note_fail(ip)
            raise

    # ── Tankbelege ──

    def prepare(body: dict, db: Session, is_admin: bool):
        """Prüft die Angaben. Ergibt (Belegfelder, Rechnungsempfänger) oder die Antwort mit den Warnungen."""
        require_enabled()
        liters = number(body.get("liters"))
        if liters is None or not 0 < round(liters, 2) <= 2000:
            raise HTTPException(status_code=400, detail="Liter müssen zwischen 0 und 2000 liegen")
        liters = round(liters, 2)
        types = {t.get("name"): t for t in ctx.read_settings().get("fuel_types", [])}
        fuel_type = clean_text(body.get("fuel_type"), 40)
        if fuel_type not in types:
            raise HTTPException(status_code=400, detail="Unbekannte Kraftstoffsorte")

        counter = None
        if body.get("counter") not in (None, ""):
            counter = number(body.get("counter"))
            if counter is None or not 0 <= counter < 1e9:
                raise HTTPException(status_code=400, detail="Ungültiger Zählerstand")

        aircraft = None
        if body.get("aircraft_id") not in (None, ""):
            aid = int_id(body.get("aircraft_id"))
            aircraft = db.get(models.Aircraft, aid) if aid else None
            if not aircraft:
                raise HTTPException(status_code=400, detail="Flugzeug nicht gefunden")
        if aircraft:
            registration, ctype = aircraft.registration, aircraft.customer_type
        else:
            registration = clean_text(body.get("registration"), 20).upper()
            ctype = _clean_ctype(body.get("customer_type"), "foreign")
            # Ein unbekanntes Flugzeug darf am Terminal nicht auf Vereinskosten laufen
            if not is_admin and ctype == "club":
                ctype = "foreign"
            if not registration:
                raise HTTPException(status_code=400, detail="Flugzeug fehlt")

        # Am Terminal gilt der eingestellte Preis der Kundenart; frei eingeben lässt er sich nur, wenn keiner hinterlegt ist
        configured = _price(types[fuel_type], ctype)
        entered = body.get("price_per_liter") not in (None, "")
        if configured is not None and (not is_admin or not entered):
            price = configured
        else:
            price = number(body.get("price_per_liter") or 0)
            if price is None or not 0 <= price < 100:
                raise HTTPException(status_code=400, detail="Ungültiger Preis pro Liter")
        price = round(price, 3)

        # Ein Mitglied wird nur als Pilot eingetragen, wenn es sich mit Chip oder PIN ausweist
        pilot = None
        if body.get("pilot_rfid") or body.get("pilot_user_id") not in (None, ""):
            if is_admin and not body.get("pilot_rfid"):
                pid = int_id(body.get("pilot_user_id"))
                pilot = db.get(models.User, pid) if pid else None
                if not pilot:
                    raise HTTPException(status_code=400, detail="Pilot nicht gefunden")
            else:
                pilot = ctx.verify_member(db, body.get("pilot_user_id"), body.get("pilot_pin"), body.get("pilot_rfid"))
        pilot_name = pilot.username if pilot else (clean_text(body.get("pilot_name"), 100) or None)
        if not pilot_name:
            raise HTTPException(status_code=400, detail="Pilot fehlt")

        # Gäste ohne Mitgliedskonto bekommen eine Rechnung; aus der Verwaltung nur, wenn Angaben dabei sind
        settings = ctx.read_settings()
        recipient = None
        if (pilot is None and round(liters * price, 2) > 0 and fuel_invoice.active(settings)
                and (not is_admin or body.get("invoice_email"))):
            recipient = fuel_invoice.read_recipient(body, settings)

        receipt_no = clean_text(body.get("receipt_no"), 30)
        if receipt_no and number_taken(db, receipt_no):
            raise HTTPException(status_code=400, detail=f"Belegnummer {receipt_no} wurde bereits erfasst")

        if body.get("force") is not True:
            warnings = []
            if aircraft and aircraft.tank_capacity and liters > aircraft.tank_capacity:
                warnings.append(f"{liters:g} l sind mehr als der Tankinhalt von {registration} "
                                f"({aircraft.tank_capacity:g} l).")
            since = get_local_now().replace(tzinfo=None) - timedelta(minutes=10)
            recent = (db.query(models.FuelReceipt)
                      .filter(models.FuelReceipt.registration == registration,
                              models.FuelReceipt.timestamp >= since).first())
            if recent:
                warnings.append(f"Für {registration} wurde vor weniger als 10 Minuten schon getankt "
                                f"(Beleg {recent.receipt_no or recent.id}, {recent.liters:g} l).")
            prev = _last_counter(db, fuel_type)
            if counter is not None and prev is not None and abs((counter - prev) - liters) > 1.0:
                warnings.append(f"Zählerstand passt nicht: {prev:g} → {counter:g} ergibt "
                                f"{round(counter - prev, 2):g} l, eingetragen sind {liters:g} l.")
            if warnings:
                return JSONResponse(status_code=409, content={"detail": "Bitte prüfen", "warnings": warnings})

        fields = {
            "aircraft_id": aircraft.id if aircraft else None, "registration": registration, "customer_type": ctype,
            "receipt_no": receipt_no or None, "fuel_type": fuel_type, "liters": liters, "price_per_liter": price,
            "total": round(liters * price, 2), "pilot_user_id": pilot.id if pilot else None, "pilot_name": pilot_name,
            "comment": clean_text(body.get("comment"), 200) or None, "counter": counter,
        }
        return fields, recipient

    def number_taken(db: Session, receipt_no: str) -> bool:
        return db.query(models.FuelReceipt).filter(models.FuelReceipt.receipt_no == receipt_no).first() is not None

    def add_receipt(db: Session, fields: dict, recipient: Optional[dict]):
        """Legt Beleg und ggf. Rechnung an, ohne zu speichern (Aufrufer hält _receipt_lock und committet)."""
        r = models.FuelReceipt(**fields, timestamp=get_local_now())
        db.add(r)
        db.flush()
        inv = fuel_invoice.create(db, r, recipient, ctx.read_settings()) if recipient else None
        return r, inv.id if inv else None

    def log_receipt(db: Session, r: models.FuelReceipt) -> None:
        ctx.log_activity(db, "add", "fuel_receipt", r.id, r.registration,
                         f"Tankbeleg: {r.registration} {r.liters:g} l {r.fuel_type} = {r.total:.2f} €", r.pilot_name)

    @app.post("/fuel-receipts")
    def create_fuel_receipt(body: dict, background_tasks: BackgroundTasks, db: Session = Depends(get_db),
                            authorization: Optional[str] = Header(default=None),
                            _: None = Depends(ctx.require_kasse_or_admin)):
        is_admin = ctx.get_session(authorization) is not None
        with _receipt_lock:
            prepared = prepare(body, db, is_admin)
            if isinstance(prepared, JSONResponse):
                return prepared
            fields, recipient = prepared
            # Mit SumUp gilt „Karte“ nur, wenn SumUp die Zahlung bestätigt hat (Route unten)
            if recipient and recipient["payment"] == "card" and not is_admin and sumup_types():
                raise HTTPException(status_code=400, detail="Kartenzahlung bitte über SumUp")
            r, invoice_id = add_receipt(db, fields, recipient)
            db.commit()
            db.refresh(r)
            advance_receipt_number(r.fuel_type, r.receipt_no)
        log_receipt(db, r)
        background_tasks.add_task(export_receipts, [r.id])
        result = _receipt_out(r)
        if invoice_id:
            background_tasks.add_task(fuel_invoice.send, invoice_id, ctx.read_settings(), ctx.demo_mode)
            result["invoice_number"] = db.get(models.FuelInvoice, invoice_id).number
        return result

    # ── SumUp: Gäste bezahlen sofort mit Karte ──

    def sumup_types() -> list:
        cfg = ctx.read_settings()
        if not cfg.get("sumup_enabled"):
            return []
        return [t for t, key in (("terminal", "sumup_terminal_enabled"), ("web", "sumup_checkout_enabled")) if cfg.get(key)]

    @app.post("/fuel-receipts/checkout")
    def create_fuel_checkout(body: dict, db: Session = Depends(get_db), _: None = Depends(ctx.require_kasse_or_admin)):
        """Prüft den Beleg und startet die SumUp-Zahlung über genau diesen Betrag."""
        ptype = "terminal" if body.get("type") == "terminal" else "web"
        prepared = prepare({**body, "invoice_payment": "card"}, db, False)
        if isinstance(prepared, JSONResponse):
            return prepared
        fields, recipient = prepared
        if not recipient:
            raise HTTPException(status_code=400, detail="Kartenzahlung gibt es hier nur für Gäste mit Rechnung")
        checkout = ctx.sumup_create(schemas.SumupCheckoutIn(
            amount=fields["total"], type=ptype, description=f"Tanken {fields['registration']}"[:100]))
        cid = checkout.get("checkout_id")
        if not cid:
            raise HTTPException(status_code=502, detail="SumUp hat keine Checkout-ID geliefert")
        db.add(models.PendingFuelPayment(checkout_id=cid, method=f"sumup_{ptype}", created_at=get_local_now(),
                                         data=json.dumps([fields, recipient], ensure_ascii=False)))
        db.commit()
        return {**checkout, "total": fields["total"]}

    def with_invoice_number(db: Session, r: models.FuelReceipt) -> dict:
        return {**_receipt_out(r), "invoice_number": invoice_of(db, r.id).number}

    def settle(db: Session, checkout_id: str) -> Optional[dict]:
        """Beleg zu einer bezahlten Zahlung anlegen – genau einmal, auch bei parallelen Abfragen."""
        with _receipt_lock:
            db.expire_all()
            pending = db.get(models.PendingFuelPayment, checkout_id)
            if not pending:
                return None
            if pending.receipt_id:
                r = db.get(models.FuelReceipt, pending.receipt_id)
                return with_invoice_number(db, r) if r else None
            fields, recipient = json.loads(pending.data)
            # Bezahlt ist bezahlt: eine inzwischen vergebene Belegnummer darf den Beleg nicht verhindern
            if fields["receipt_no"] and number_taken(db, fields["receipt_no"]):
                fields["receipt_no"] = None
            r, invoice_id = add_receipt(db, fields, recipient)
            pending.receipt_id = r.id
            db.commit()
            db.refresh(r)
            advance_receipt_number(r.fuel_type, r.receipt_no)
        log_receipt(db, r)
        threading.Thread(target=export_receipts, args=([r.id],), daemon=True).start()
        threading.Thread(target=fuel_invoice.send, args=(invoice_id, ctx.read_settings(), ctx.demo_mode), daemon=True).start()
        return with_invoice_number(db, r)

    def check_payment(db: Session, pending) -> str:
        cid = pending.checkout_id
        status = ctx.sumup_status(cid, "terminal" if pending.method == "sumup_terminal" else "web")
        if status == "PAID":
            settle(db, cid)
        elif status in ("FAILED", "EXPIRED"):
            db.query(models.PendingFuelPayment).filter(
                models.PendingFuelPayment.checkout_id == cid,
                models.PendingFuelPayment.receipt_id.is_(None),
            ).delete(synchronize_session=False)
            db.commit()
        return status

    def pending_or_404(db: Session, checkout_id: str):
        pending = db.get(models.PendingFuelPayment, checkout_id)
        if not pending:
            raise HTTPException(status_code=404, detail="Unbekannte Zahlung")
        return pending

    @app.get("/fuel-receipts/checkout/{checkout_id}/status")
    def fuel_checkout_status(checkout_id: str, db: Session = Depends(get_db),
                             _: None = Depends(ctx.require_kasse_or_admin)):
        """PENDING | PAID | FAILED | EXPIRED; bei PAID mit dem fertigen Beleg."""
        pending = pending_or_404(db, checkout_id)
        if not pending.receipt_id:
            status = check_payment(db, pending)
            if status != "PAID":
                return {"status": status}
        return {"status": "PAID", "receipt": settle(db, checkout_id)}

    @app.post("/fuel-receipts/checkout/{checkout_id}/cancel")
    def cancel_fuel_checkout(checkout_id: str, db: Session = Depends(get_db),
                             _: None = Depends(ctx.require_kasse_or_admin)):
        """Sperrt den QR-Code. `paid`: schon bezahlt, der Beleg entsteht. `open`: Sperren hat nicht geklappt."""
        pending = pending_or_404(db, checkout_id)
        if pending.receipt_id:
            return {"paid": True, "open": False}
        if pending.method != "sumup_web":  # das Kartenlesegerät wird über /sumup/terminal/terminate abgebrochen
            return {"paid": False, "open": False}
        try:
            if ctx.sumup_deactivate(checkout_id):
                db.delete(pending)
                db.commit()
                return {"paid": False, "open": False}
        except Exception as exc:
            logger.warning(f"Tankstelle: QR-Zahlung {checkout_id} nicht gesperrt: {exc}")
        try:
            paid = check_payment(db, pending) == "PAID"
        except Exception as exc:
            db.rollback()
            logger.warning(f"Tankstelle: Status der Zahlung {checkout_id} unbekannt: {exc}")
            paid = False
        return {"paid": paid, "open": not paid}

    def reconcile_loop() -> None:
        """Bezahlte Tankungen werden auch gebucht, wenn das Terminal nicht mehr nachfragt."""
        while True:
            time.sleep(120)
            if ctx.demo_mode or not os.getenv("SUMUP_API_KEY"):
                continue
            db = SessionLocal()
            try:
                cutoff = get_local_now().replace(tzinfo=None) - timedelta(hours=24)
                rows = db.query(models.PendingFuelPayment).filter(
                    models.PendingFuelPayment.receipt_id.is_(None),
                    models.PendingFuelPayment.created_at >= cutoff).all()
                for cid in [p.checkout_id for p in rows]:
                    try:
                        pending = db.get(models.PendingFuelPayment, cid)
                        if pending:
                            check_payment(db, pending)
                    except Exception as e:
                        db.rollback()
                        logger.debug(f"SumUp-Abgleich für Tank-Zahlung {cid} fehlgeschlagen: {e}")
            except Exception as e:
                logger.warning(f"SumUp-Abgleich der Tankstelle fehlgeschlagen: {e}")
            finally:
                db.close()

    threading.Thread(target=reconcile_loop, daemon=True, name="fuel-reconcile").start()

    @app.get("/fuel-receipts/next-number")
    def next_receipt_number(db: Session = Depends(get_db), fuel_type: str = "",
                            _: None = Depends(ctx.require_kasse_or_admin)):
        """Nächste Belegnummer der Sorte (jede Sorte hat ihren eigenen Block): die in den Einstellungen
        hinterlegte letzte Nummer plus 1. Ohne sie die höchste rein numerische Nummer der Sorte plus 1
        (leer, wenn es noch keine gibt oder keine Sorte angegeben ist)."""
        if not fuel_type:
            return {"next": ""}
        t = next((t for t in ctx.read_settings().get("fuel_types", []) if t.get("name") == fuel_type), {})
        last = str(t.get("last_receipt_no") or "")
        if last.isdigit():
            return {"next": str(int(last) + 1)}
        rows = (db.query(models.FuelReceipt.receipt_no)
                .filter(models.FuelReceipt.receipt_no.isnot(None), models.FuelReceipt.fuel_type == fuel_type))
        nums = [int(no) for (no,) in rows if no.isascii() and no.isdigit()]
        return {"next": str(max(nums) + 1) if nums else ""}

    @app.get("/fuel-counter")
    def fuel_counter(fuel_type: str, db: Session = Depends(get_db), _: None = Depends(ctx.require_kasse_or_admin)):
        return {"counter": _last_counter(db, fuel_type)}

    @app.get("/fuel-receipts/recent")
    def recent_receipts(db: Session = Depends(get_db), _: None = Depends(ctx.require_kasse_or_admin)):
        require_enabled()
        rows = (db.query(models.FuelReceipt)
                .order_by(models.FuelReceipt.timestamp.desc(), models.FuelReceipt.id.desc()).limit(10).all())
        return [_receipt_out(r) for r in rows]

    @app.get("/fuel-receipts")
    def list_receipts(month: Optional[str] = None, fuel_type: Optional[str] = None,
                      db: Session = Depends(get_db), _: str = Depends(ctx.require_admin)):
        rows = _receipts_in_month(db, month, fuel_type)
        found = db.query(models.FuelInvoice).filter(models.FuelInvoice.receipt_id.in_([r.id for r in rows]))
        # E-Mail-Adressen nur hier, nicht in der Liste am Terminal
        invoices = {i.receipt_id: fuel_invoice.out(i) for i in found.order_by(models.FuelInvoice.id)}
        gaps = _counter_gaps(db)
        return [{**_receipt_out(r), "invoice": invoices.get(r.id), "counter_gap": gaps.get(r.id)} for r in rows]

    def invoice_of(db: Session, receipt_id: int) -> models.FuelInvoice:
        # Die neueste: nach dem Löschen eines Belegs kann SQLite dessen Nummer neu vergeben
        inv = (db.query(models.FuelInvoice).filter(models.FuelInvoice.receipt_id == receipt_id)
               .order_by(models.FuelInvoice.id.desc()).first()) if int_id(receipt_id) else None
        if not inv:
            raise HTTPException(status_code=404, detail="Zu diesem Beleg gibt es keine Rechnung")
        return inv

    @app.post("/fuel-invoice/starter")
    def invoice_starter(_: str = Depends(ctx.require_administrator)):
        """Das Standard-Design als bearbeitbare Vorlage."""
        png = fuel_invoice.starter_background()
        name = hashlib.sha256(png).hexdigest()[:16] + ".png"   # immer dieselbe Datei
        os.makedirs(fuel_invoice.TEMPLATES_DIR, exist_ok=True)
        path = os.path.join(fuel_invoice.TEMPLATES_DIR, name)
        if not os.path.exists(path):
            with open(path, "wb") as f:
                f.write(png)
        return {"template": name, "layout": fuel_invoice.starter_layout()}

    @app.post("/fuel-invoice/preview")
    def invoice_preview(body: dict, _: str = Depends(ctx.require_administrator)):
        """Vorschau mit Beispieldaten; das Design muss noch nicht gespeichert sein."""
        fuel_invoice.validate_settings(body)
        settings = {**ctx.read_settings(), **body}
        sample = models.FuelReceipt(pilot_name="Erika Beispiel", timestamp=get_local_now(), registration="D-EABC",
                                    receipt_no="3219", fuel_type="AVGAS 100LL", liters=62.5,
                                    price_per_liter=2.89, total=180.63)
        buf = io.BytesIO()
        fuel_invoice.render("T2026-00001", sample, {"street": "Musterweg 2", "city": "12345 Musterstadt",
                            "payment": "transfer"}, settings).save(buf, format="PNG")
        return Response(buf.getvalue(), media_type="image/png", headers={"Cache-Control": "no-store"})

    @app.get("/fuel-receipts/{receipt_id}/invoice")
    def invoice_pdf(receipt_id: int, db: Session = Depends(get_db), _: str = Depends(ctx.require_admin)):
        inv = invoice_of(db, receipt_id)
        return StreamingResponse(io.BytesIO(inv.pdf), media_type="application/pdf",
                                 headers={"Content-Disposition": f'attachment; filename="Rechnung-{inv.number}.pdf"'})

    @app.post("/fuel-receipts/{receipt_id}/invoice/send")
    def invoice_send(receipt_id: int, db: Session = Depends(get_db), _: str = Depends(ctx.require_admin)):
        invoice_id = invoice_of(db, receipt_id).id
        fuel_invoice.send(invoice_id, ctx.read_settings(), ctx.demo_mode)
        db.expire_all()
        return fuel_invoice.out(db.get(models.FuelInvoice, invoice_id))

    @app.delete("/fuel-receipts/{receipt_id}")
    def delete_receipt(receipt_id: int, db: Session = Depends(get_db),
                       user: str = Depends(ctx.require_admin)):
        r = db.get(models.FuelReceipt, receipt_id) if int_id(receipt_id) else None
        if not r:
            raise HTTPException(status_code=404, detail="Beleg nicht gefunden")
        desc = f"Tankbeleg #{r.id} ({r.registration}, {r.liters:g} l) gelöscht"
        db.delete(r)
        db.commit()
        ctx.log_activity(db, "delete", "fuel_receipt", receipt_id, None, desc, user)
        return {"message": "Beleg gelöscht"}

    @app.get("/fuel-receipts/export")
    def export_receipts_excel(month: Optional[str] = None, fuel_type: Optional[str] = None,
                              db: Session = Depends(get_db), _: str = Depends(ctx.require_admin)):
        from openpyxl import Workbook
        rows = _receipts_in_month(db, month, fuel_type)
        wb = Workbook()
        ws = wb.active
        ws.title = "Tankbelege"
        ws.append(["Beleg", "Papierbeleg", "Datum", "Kennzeichen", "Art", "Kraftstoff", "Liter",
                   "Preis/l", "Gesamt", "Zählerstand", "Pilot", "Kommentar"])
        safe = ctx.xl_safe
        for r in rows:
            ws.append([r.id, safe(r.receipt_no or ""), r.timestamp.strftime("%d.%m.%Y %H:%M") if r.timestamp else "",
                       safe(r.registration), _CUSTOMER_LABELS.get(r.customer_type, ""), safe(r.fuel_type),
                       r.liters, r.price_per_liter, r.total, r.counter, safe(r.pilot_name or ""), safe(r.comment or "")])
        buf = io.BytesIO()
        wb.save(buf)
        buf.seek(0)
        return StreamingResponse(
            buf, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="tankbelege_{month or "alle"}.xlsx"'})

    # ── Vereinsflieger ──

    @app.post("/fuel-receipts/export-vereinsflieger")
    def export_to_vereinsflieger(_: str = Depends(ctx.require_admin)):
        require_vereinsflieger()
        return export_receipts(manual=True)

    @app.post("/fuel-receipts/{receipt_id}/export-vereinsflieger")
    def export_receipt_to_vereinsflieger(receipt_id: int, db: Session = Depends(get_db),
                                         _: str = Depends(ctx.require_admin)):
        """Einen einzelnen Beleg von Hand buchen, auch wenn die automatische Buchung aus ist."""
        require_vereinsflieger()
        r = db.get(models.FuelReceipt, receipt_id)
        if not r:
            raise HTTPException(status_code=404, detail="Beleg nicht gefunden")
        if r.exported:
            raise HTTPException(status_code=400, detail="Der Beleg ist bereits gebucht")
        return export_receipts([receipt_id], manual=True)

    @app.get("/fuel-types/vereinsflieger")
    def vereinsflieger_articles(_: str = Depends(ctx.require_administrator)):
        """Alle Vereinsflieger-Artikel mit Einheit Liter samt Zuordnungsvorschlag (Sorte, Kundenart).
        Vorschlag aus dem Namensende (Verein / Privathalter / Fremde), sonst für alle Kundenarten."""
        cfg = require_vereinsflieger()
        try:
            articles = vereinsflieger.fetch_articles(vereinsflieger.get_vereinsflieger_token())
        except Exception as e:
            raise HTTPException(status_code=502, detail=f"Vereinsflieger nicht erreichbar: {e}")
        suffixes = {"verein": "club", "privathalter": "private", "privat": "private",
                    "fremde": "foreign", "fremd": "foreign"}
        words = ("avgas", "super", "jet", "mogas", "benzin", "diesel", "kraftstoff", "ul91", "ul 91")
        assigned: dict = {}
        for t in cfg.get("fuel_types", []):
            for ctype in CUSTOMER_TYPES:
                aid = _article_id(t, ctype)
                if aid:
                    assigned.setdefault(aid, (t.get("name"), set()))[1].add(ctype)
        result = []
        for a in articles:
            if not str(a.get("unittype", "")).lower().startswith("liter"):
                continue
            name = clean_text(a.get("designation"), 80)
            aid = clean_text(a.get("articleid"), 20)
            if not name or not aid:
                continue
            base, ctype = name, "all"
            last = name.rsplit(" ", 1)
            if len(last) == 2 and last[1].lower() in suffixes:
                base, ctype = last[0].strip(), suffixes[last[1].lower()]
            price = _article_price(a)
            current = assigned.get(aid)
            if current:  # bereits zugeordnete Artikel zeigen ihre aktuelle Zuordnung
                base = current[0]
                ctype = "all" if len(current[1]) == len(CUSTOMER_TYPES) else sorted(current[1])[0]
            result.append({"articleid": aid, "designation": name, "price": price, "name": base[:40],
                           "customer_type": ctype, "assigned": bool(current),
                           "likely_fuel": any(w in name.lower() for w in words)})
        return result

    @app.post("/fuel-types/vereinsflieger")
    def assign_vereinsflieger_articles(body: dict, _: str = Depends(ctx.require_administrator)):
        """Übernimmt die Zuordnung {"items": [{articleid, name, customer_type, price}]}, customer_type ist
        club, private, foreign oder all. Neue Sorten werden angelegt. Die Preise der Artikel gelten je Kundenart."""
        with ctx.settings_update_lock:
            cfg = ctx.read_settings()
            types = [dict(t) for t in cfg.get("fuel_types", [])]
            raw = body.get("items")
            if not isinstance(raw, list):
                raise HTTPException(status_code=400, detail="Keine Artikel ausgewählt")
            items = [it for it in raw if isinstance(it, dict)
                     and clean_text(it.get("articleid"), 20) and clean_text(it.get("name"), 40)]
            if not items:
                raise HTTPException(status_code=400, detail="Keine Artikel ausgewählt")
            ids = {clean_text(it["articleid"], 20) for it in items}
            for t in types:  # neu zugeordnete Artikel zuerst überall lösen
                for key in ("articleid", *(f"articleid_{c}" for c in CUSTOMER_TYPES)):
                    if str(t.get(key) or "") in ids:
                        t[key] = ""
            by_name = {t["name"].lower(): t for t in types}
            added, updated = [], []
            for it in items:
                name, aid = clean_text(it["name"], 40), clean_text(it["articleid"], 20)
                t = by_name.get(name.lower())
                if t is None:
                    t = {"name": name, "price": 0,
                         **{f"articleid_{c}": "" for c in CUSTOMER_TYPES}}
                    types.append(t)
                    by_name[name.lower()] = t
                    added.append(name)
                elif t["name"] not in updated and t["name"] not in added:
                    updated.append(t["name"])
                chosen = CUSTOMER_TYPES if it.get("customer_type") == "all" else (_clean_ctype(it.get("customer_type")),)
                for c in chosen:
                    t[f"articleid_{c}"] = aid
                    if _item_price(it) is not None:  # der Preis aus Vereinsflieger gilt für die Kundenart des Artikels
                        t[f"price_{c}"] = _item_price(it)
            change = {"fuel_types": types}
            validate_settings(change)
            cfg.pop("demo_mode", None)
            cfg.update(change)
            ctx.write_settings(cfg)
        return {"added": added, "updated": updated, "fuel_types": cfg["fuel_types"]}

    @app.post("/fuel-receipts/import-vereinsflieger")
    def import_from_vereinsflieger(body: dict, db: Session = Depends(get_db),
                                   user: str = Depends(ctx.require_admin)):
        """Importiert zurückliegende Tank-Verkäufe: {datefrom, dateto, preview}. Erkannt werden Verkäufe über
        die Artikel-IDs der Sorten. Vorhandene Belege (gleicher Verkauf oder gleiche Belegnummer) werden
        übersprungen, importierte gelten als gebucht."""
        cfg = require_vereinsflieger()
        article_map: dict = {}
        for t in cfg.get("fuel_types", []):
            for ctype in CUSTOMER_TYPES:
                aid = _article_id(t, ctype)
                if aid:
                    article_map.setdefault(aid, (t.get("name"), ctype))
        if not article_map:
            raise HTTPException(status_code=400,
                                detail="Bei den Kraftstoffsorten sind keine Vereinsflieger-Artikel-IDs eingetragen")
        datefrom, dateto = str(body.get("datefrom", "")), str(body.get("dateto", ""))
        try:
            start, end = datetime.strptime(datefrom, "%Y-%m-%d"), datetime.strptime(dateto, "%Y-%m-%d")
        except ValueError:
            raise HTTPException(status_code=400, detail="Datum im Format JJJJ-MM-TT angeben")
        if start > end:
            raise HTTPException(status_code=400, detail="Das Startdatum liegt nach dem Enddatum")
        try:
            sales = vereinsflieger.fetch_sales(vereinsflieger.get_vereinsflieger_token(), datefrom, dateto)
        except Exception as e:
            raise HTTPException(status_code=502, detail=f"Vereinsflieger nicht erreichbar: {e}")

        with _receipt_lock:
            known_keys = {r[0] for r in db.query(models.FuelReceipt.vf_key).filter(models.FuelReceipt.vf_key.isnot(None))}
            known_nos = {r[0] for r in db.query(models.FuelReceipt.receipt_no)
                         .filter(models.FuelReceipt.receipt_no.isnot(None))}
            aircraft = {a.registration: a for a in db.query(models.Aircraft).all()}
            users = {u.username.lower(): u for u in db.query(models.User).all() if u.username}
            new, skipped = [], 0
            for sale in sales:
                mapped = article_map.get(str(sale.get("articleid", "")).strip())
                if not mapped:
                    continue
                # Vereinsflieger liefert keine eindeutige Verkaufs-ID (supid ist die Artikel-Lieferung)
                key = "|".join(str(sale.get(k, "")).strip() for k in
                               ("createtime", "bookingdate", "callsign", "articleid", "amount", "comment"))
                receipt_no, pilot_text = _parse_comment(str(sale.get("comment") or ""), cfg.get("fuel_comment_format"))
                if receipt_no and number(receipt_no) == _positive(sale.get("counter")):
                    receipt_no = None  # in der Bemerkung stand der Zählerstand, keine Belegnummer
                if key in known_keys or (receipt_no and receipt_no in known_nos):
                    skipped += 1
                    continue
                liters = number(sale.get("amount") or 0)
                total = number(sale.get("totalprice") or 0)
                try:
                    day = datetime.strptime(str(sale.get("bookingdate"))[:10], "%Y-%m-%d").replace(hour=12)
                except ValueError:
                    day = None
                if liters is None or total is None or day is None:
                    skipped += 1
                    continue
                if liters <= 0:  # Stornos
                    continue
                reg = clean_text(sale.get("callsign"), 20).upper() or "?"
                ac = aircraft.get(reg)
                pilot = users.get(pilot_text.lower())
                fuel_name, ctype = mapped
                new.append(models.FuelReceipt(
                    aircraft_id=ac.id if ac else None, registration=reg, customer_type=ctype, fuel_type=fuel_name,
                    liters=round(liters, 2), price_per_liter=round(total / liters, 3), total=round(total, 2),
                    pilot_user_id=pilot.id if pilot else None,
                    pilot_name=pilot.username if pilot else (clean_text(pilot_text, 100) or None),
                    receipt_no=receipt_no, vf_key=key, counter=_positive(sale.get("counter")),
                    timestamp=day, exported=True))
                known_keys.add(key)
                if receipt_no:
                    known_nos.add(receipt_no)
            if body.get("preview"):
                return {"importable": len(new), "skipped": skipped}
            db.add_all(new)
            db.commit()
        if new:
            ctx.log_activity(db, "import", "fuel_receipt", None, None,
                             f"{len(new)} Tankbelege aus Vereinsflieger importiert ({datefrom} bis {dateto})", user)
        return {"imported": len(new), "skipped": skipped}
