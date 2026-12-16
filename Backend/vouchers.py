"""Gutscheine: Verkauf am Terminal (bar oder SumUp), PDF/PNG, Mailversand, Einlösen.

Ein Gutschein ist Geld wert, deshalb gilt:
- Barverkauf nur, wenn sich ein Mitglied mit Chip oder PIN ausweist (oder ein Admin angemeldet ist).
- Bei SumUp stehen Art, Betrag und Angaben schon beim Anlegen der Zahlung fest; der Gutschein
  entsteht auf dem Server, sobald SumUp „bezahlt“ meldet, und genau einmal.
- Ein Kassen-Token darf nur den Gutschein abrufen, den es gerade selbst verkauft hat.
"""
import hashlib
import io
import json
import logging
import os
import re
import secrets
import threading
import time
from datetime import timedelta
from typing import Optional

from fastapi import BackgroundTasks, Depends, File, Header, HTTPException, UploadFile
from fastapi.responses import Response
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

import mailer
import models
import schemas
import vereinsflieger
from database import SessionLocal, get_db
from models import get_local_now
from textutil import clean_text, int_id, number

logger = logging.getLogger(__name__)

TEMPLATES_DIR = "voucher-templates"
_TEMPLATE_NAME = re.compile(r"[0-9a-f]{16}\.png")
_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # ohne I, O, 0, 1
_EMAIL = re.compile(r"[^@\s,;<>\"]+@[^@\s,;<>\"]+\.[^@\s,;<>\"]+")
_DEFAULT_LAYOUT = {"x": 50.0, "y": 30.0, "w": 45.0, "qr_x": 0.0, "qr_y": 0.0, "qr_size": 0.0}
_GRANT_SECONDS = 15 * 60
_MAX_QUANTITY = 10000  # Höchstmenge bei einer Preisberechnung
# Frei platzierbare Texte auf einer eigenen Vorlage; "field:<Name>" steht für eine Zusatzangabe
_TEXT_KEYS = {"name", "value", "buyer", "recipient", "guest", "code", "date", "valid_until", "custom"}
_HEX_COLOR = re.compile(r"#[0-9a-fA-F]{6}")
_MAX_TEXTS = 20
_MAX_IMAGES = 10
_MAX_SHAPES = 20
with open(os.path.join(os.path.dirname(__file__), "voucher_symbols.json"), encoding="utf-8") as _f:
    _SHAPES = {"rect", "ellipse", *json.load(_f)}

DEFAULT_SETTINGS = {
    "voucher_enabled": False,
    "voucher_types": [],
    "voucher_export_enabled": False,  # Gutscheine in die Vereinsflieger-Gutscheinverwaltung übertragen
}
EDITABLE_SETTINGS = set(DEFAULT_SETTINGS)

# voucher_id → [(Schlüssel, gültig bis)]: Abrufrecht für das Terminal, das gerade verkauft hat
_grants: dict[int, list] = {}
_grant_lock = threading.Lock()
_settle_lock = threading.Lock()
_vf_lock = threading.Lock()  # nie zwei Übertragungen gleichzeitig, sonst entstehen Doppel
# Statusnummern der Vereinsflieger-Gutscheinverwaltung
_VF_ACTIVE, _VF_REDEEMED, _VF_CANCELLED = 2, 3, 5


def _grant(voucher_id: int) -> str:
    key = secrets.token_urlsafe(16)
    now = time.time()
    with _grant_lock:
        for vid in list(_grants):
            _grants[vid] = [g for g in _grants[vid] if g[1] > now]
            if not _grants[vid]:
                del _grants[vid]
        _grants.setdefault(voucher_id, []).append((key, now + _GRANT_SECONDS))
    return key


def _has_grant(voucher_id: int, key: str) -> bool:
    now = time.time()
    with _grant_lock:
        return any(until > now and secrets.compare_digest(k.encode(), key.encode())
                   for k, until in _grants.get(voucher_id, []))


def _clean_text_element(e) -> Optional[dict]:
    """Ein Textelement der Vorlage: Position und Schriftgröße in Prozent (Größe bezogen auf die Bildbreite)."""
    if not isinstance(e, dict):
        return None
    key = str(e.get("key") or "")
    if key.startswith("field:"):
        label = clean_text(key[6:], 40)
        key = f"field:{label}" if label else ""
    if key not in _TEXT_KEYS and not key.startswith("field:"):
        return None
    text = clean_text(e.get("text"), 80) if key == "custom" else ""
    if key == "custom" and not text:
        return None
    pos = {}
    for k, default, low, high in (("x", 10.0, 0.0, 100.0), ("y", 10.0, 0.0, 100.0), ("size", 3.0, 1.0, 20.0)):
        value = number(e.get(k))
        pos[k] = default if value is None else min(max(value, low), high)
    color = str(e.get("color") or "")
    return {"key": key, **pos, "color": color if _HEX_COLOR.fullmatch(color) else "#0f172a",
            "bold": e.get("bold") is True, "center": e.get("center") is True, "text": text}


def _clean_image_element(e) -> Optional[dict]:
    """Ein eingefügtes Bild: Position und Breite in Prozent, die Höhe folgt dem Seitenverhältnis."""
    if not isinstance(e, dict) or not _TEMPLATE_NAME.fullmatch(str(e.get("file") or "")):
        return None
    pos = {}
    for k, default, low in (("x", 5.0, 0.0), ("y", 5.0, 0.0), ("w", 25.0, 2.0)):
        value = number(e.get(k))
        pos[k] = default if value is None else min(max(value, low), 100.0)
    return {"file": e["file"], **pos}


def _color(value, default: str) -> str:
    value = str(value or "")
    return value if _HEX_COLOR.fullmatch(value) else default


def _clean_shape_element(e) -> Optional[dict]:
    """Farbige Form: x/w in Prozent der Bildbreite, y/h in Prozent der Bildhöhe. Symbole sind immer quadratisch."""
    if not isinstance(e, dict) or str(e.get("kind")) not in _SHAPES:
        return None
    pos = {}
    for k, default, low in (("x", 10.0, 0.0), ("y", 10.0, 0.0), ("w", 20.0, 0.2), ("h", 10.0, 0.1)):
        value = number(e.get(k))
        pos[k] = default if value is None else min(max(value, low), 100.0)
    return {"kind": e["kind"], **pos, "color": _color(e.get("color"), "#0f172a")}


def _clean_calc(t: dict) -> Optional[dict]:
    """Preisberechnung aus einer frei benannten Mengenangabe, None bei Festpreis.
    "unit": Wert = Menge × Preis. "step": Preis bis zur Grundmenge, darüber je angefangenem Block ein Zuschlag."""
    calc = t.get("calc")
    if "calc" not in t:  # Gutscheinarten bis 0.2.0 kannten nur Flugminuten und Ausklinkhöhe
        if t.get("per_minute") is True:
            calc = {"mode": "unit", "label": "Flugminuten", "unit": "Min."}
        elif t.get("height_pricing") is True:
            base = number(t.get("height_base"))
            calc = {"mode": "step", "label": "Ausklinkhöhe", "unit": "m", "base": 500 if base is None else base,
                    "block": 100, "step": t.get("height_step")}
    if not isinstance(calc, dict) or calc.get("mode") not in ("unit", "step"):
        return None
    # Ohne Komma: die Verwaltung trennt die Zusatzangaben damit
    label = clean_text(str(calc.get("label") or "").replace(",", " "), 40)
    if not label:
        return None
    out = {"mode": calc["mode"], "label": label, "unit": clean_text(calc.get("unit"), 10)}
    if out["mode"] == "step":
        base, block, step = (number(calc.get(k)) for k in ("base", "block", "step"))
        if block is None or block < 1 or step is None or not 0.01 <= step <= 1000:
            return None
        out.update(base=int(min(max(base or 0, 0), _MAX_QUANTITY)), block=int(min(block, _MAX_QUANTITY)),
                   step=round(step, 2))
    return out


def _quantity(value: str, unit: str) -> Optional[int]:
    """Ganze Zahl von 1 bis _MAX_QUANTITY, die Einheit darf dahinter stehen."""
    suffix = rf"\s*(?:{re.escape(unit)})?" if unit else ""
    m = re.fullmatch(rf"([0-9]{{1,5}}){suffix}", value, re.IGNORECASE)
    return int(m.group(1)) if m and 1 <= int(m.group(1)) <= _MAX_QUANTITY else None


def _calc_value(price: float, calc: dict, quantity: int) -> float:
    if calc["mode"] == "unit":
        return round(quantity * price, 2)
    over = max(0, quantity - calc["base"])
    return round(price + -(-over // calc["block"]) * calc["step"], 2)  # jeder angefangene Block zählt


# Muster der Gutscheinnummer je Art: fester Text plus {JJJJ}/{JJ} Jahr, {NNN} laufende Nummer, {XXXX} Zufall
_PATTERN_TOKEN = re.compile(r"(\{(?:JJJJ|JJ|N{1,8}|X{2,10})\})")
_PATTERN_OK = re.compile(rf"(?:[A-Z0-9._-]|{_PATTERN_TOKEN.pattern})+")
_DEFAULT_PATTERN = "GS-{XXXXXXXX}"


def _clean_pattern(value) -> str:
    """Leer heißt Standard. Ohne laufende Nummer oder Zufall wären zwei Gutscheine nicht unterscheidbar."""
    pattern = str(value or "").strip().upper()
    ok = len(pattern) <= 40 and _PATTERN_OK.fullmatch(pattern) and re.search(r"\{[NX]", pattern)
    return pattern if ok else ""


def _plain(code: str) -> str:
    """Code ohne Trennzeichen, so wird gesucht."""
    return re.sub(r"[^A-Z0-9]", "", code.upper())


def _plain_column(column):
    for sign in "-_.":
        column = func.replace(column, sign, "")
    return column


def make_code(pattern: str, year: int, existing: list) -> str:
    """Neue Gutscheinnummer. Die laufende Nummer ist die höchste vorhandene des Musters (je Jahr, wenn
    das Muster ein Jahr enthält) plus 1."""
    parts = _PATTERN_TOKEN.split(pattern or _DEFAULT_PATTERN)
    years = {"{JJJJ}": str(year), "{JJ}": str(year)[2:]}
    parts = [years.get(p, p) for p in parts]
    search = "".join(rf"([0-9]+)" if p.startswith("{N") else rf"[A-Z0-9]{{{len(p) - 2}}}" if p.startswith("{X")
                     else re.escape(p) for p in parts)
    numbers = [int(m.group(1)) for m in (re.fullmatch(search, c) for c in existing) if m and m.groups()]
    number_ = max(numbers, default=0) + 1
    return "".join(str(number_).zfill(len(p) - 2) if p.startswith("{N")
                   else "".join(secrets.choice(_CODE_ALPHABET) for _ in p[1:-1]) if p.startswith("{X")
                   else p for p in parts)


def clean_voucher_type(t) -> Optional[dict]:
    """Gutscheinart prüfen und bereinigen (Name, Preis, Zusatzfelder, Vorlage, Layout); None wenn unbrauchbar."""
    if not isinstance(t, dict):
        return None
    name = clean_text(t.get("name"), 60)
    price = number(t.get("price"))
    if not name or price is None or not 0.01 <= round(price, 2) <= 10000:
        return None
    raw_fields = t.get("fields") if isinstance(t.get("fields"), list) else []
    fields = list(dict.fromkeys(f for f in (clean_text(f, 40) for f in raw_fields) if f))
    calc = _clean_calc(t)
    if calc and calc["label"] not in fields:
        fields = [calc["label"], *fields[:5]] if calc["mode"] == "unit" else [*fields[:5], calc["label"]]
    fields = fields[:6]
    template = str(t.get("template") or "")
    if not _TEMPLATE_NAME.fullmatch(template):
        template = ""
    layout = dict(_DEFAULT_LAYOUT)
    given = t.get("layout") if isinstance(t.get("layout"), dict) else {}
    for key in layout:
        value = number(given.get(key))
        if value is not None:
            # Die Tabelle braucht eine Mindestbreite, sonst lässt sie sich nicht zeichnen
            low = 10.0 if key == "w" else 0.0
            layout[key] = min(max(value, low), 60.0 if key == "qr_size" else 100.0)
    layout["table"] = given.get("table") is not False
    raw_texts = given.get("texts") if isinstance(given.get("texts"), list) else []
    layout["texts"] = [e for e in (_clean_text_element(e) for e in raw_texts[:_MAX_TEXTS]) if e]
    raw_images = given.get("images") if isinstance(given.get("images"), list) else []
    layout["images"] = [e for e in (_clean_image_element(e) for e in raw_images[:_MAX_IMAGES]) if e]
    raw_shapes = given.get("shapes") if isinstance(given.get("shapes"), list) else []
    layout["shapes"] = [e for e in (_clean_shape_element(e) for e in raw_shapes[:_MAX_SHAPES]) if e]
    layout["bg"] = _color(given.get("bg"), "")  # leer = Hintergrundbild zeigen
    layout["table_bg"] = _color(given.get("table_bg"), "#d9d9d9")
    layout["table_color"] = _color(given.get("table_color"), "#0f172a")
    years = number(t.get("valid_years"))
    # Ohne Angabe drei Jahre wie die gesetzliche Verjährung, 0 = ohne Ablaufdatum
    years = 3 if years is None else int(min(max(years, 0), 30))
    return {"name": name, "price": round(price, 2), "fields": fields, "calc": calc, "template": template,
            "layout": layout, "valid_years": years, "code_pattern": _clean_pattern(t.get("code_pattern"))}


def validate_settings(setting: dict) -> None:
    for key in ("voucher_enabled", "voucher_export_enabled"):
        if key in setting:
            setting[key] = bool(setting[key])
    if "voucher_types" in setting:
        raw = setting["voucher_types"]
        if not isinstance(raw, list) or len(raw) > 20:
            raise HTTPException(status_code=400, detail="Ungültige Liste der Gutscheinarten")
        types, names = [], set()
        for t in raw:
            cleaned = clean_voucher_type(t)
            if not cleaned:
                raise HTTPException(status_code=400, detail="Jede Gutscheinart braucht einen Namen und einen Preis über 0 €")
            if str(t.get("code_pattern") or "").strip() and not cleaned["code_pattern"]:
                raise HTTPException(status_code=400, detail=f"Nummernmuster von {cleaned['name']}: erlaubt sind Buchstaben, "
                                    "Ziffern, - _ . sowie {JJJJ}, {JJ}, {NNN} und {XXXX}; {NNN} oder {XXXX} muss vorkommen")
            if cleaned["name"].lower() in names:
                raise HTTPException(status_code=400, detail=f"Gutscheinart doppelt: {cleaned['name']}")
            names.add(cleaned["name"].lower())
            types.append(cleaned)
        setting["voucher_types"] = types


def _out(v: models.Voucher) -> dict:
    try:
        extra = json.loads(v.extra) if v.extra else []
    except ValueError:
        extra = []
    return {"id": v.id, "code": v.code, "payment_method": v.payment_method, "sold_by": v.sold_by or "",
            "product_name": v.product_name, "value": v.value, "buyer_name": v.buyer_name,
            "recipient_name": v.recipient_name or "", "guest_name": v.guest_name or "", "street": v.street or "",
            "zipcode": v.zipcode or "", "town": v.town or "", "phone": v.phone or "", "email": v.email or "", "extra": extra,
            "recipient_email": v.recipient_email or "", "mail_status": v.mail_status or "",
            "mail_error": v.mail_error or "", "created_at": v.created_at, "redeemed_at": v.redeemed_at,
            "redeemed_by": v.redeemed_by or "", "valid_until": v.valid_until,
            "vf_pending": v.vf_status != _vf_target(v), "vf_error": v.vf_error or ""}


def _vf_target(v: models.Voucher) -> int:
    """Status, den der Gutschein in Vereinsflieger haben sollte."""
    return _VF_REDEEMED if v.redeemed_at else _VF_ACTIVE


def _vf_fields(v: models.Voucher) -> dict:
    """Gutschein in den Feldern von voucher/add. Ohne getrennte Namen gilt das letzte Wort als Nachname."""
    first, last = v.buyer_firstname, v.buyer_lastname
    if not last:
        first, _, last = v.buyer_name.rpartition(" ")
    comment = [f"{e['label']}: {e['value']}" for e in _out(v)["extra"]]
    if v.recipient_name:
        comment.append(f"Für: {v.recipient_name}")
    comment.append("bar bezahlt" if v.payment_method == "cash" else "mit Karte bezahlt")
    fields = {
        "voucherid": v.code, "title": v.product_name, "value": f"{v.value:.2f}",
        "insertnewuser": 0,  # Käufer nicht als Person in die Mitgliederverwaltung aufnehmen
        "status": _vf_target(v), "voucherdate": v.created_at.strftime("%Y-%m-%d"),
        "firstname": first, "lastname": last, "street": v.street, "zipcode": v.zipcode, "town": v.town, "email": v.email, "phonenumber": v.phone,
        "passenger": v.guest_name or v.recipient_name, "comment": ", ".join(comment),
    }
    return {key: value for key, value in fields.items() if value not in (None, "")}


def _recipients(v: models.Voucher) -> list:
    seen, out = set(), []
    for addr in (v.email, v.recipient_email):
        if addr and addr.lower() not in seen:
            seen.add(addr.lower())
            out.append(addr)
    return out


def register(app, ctx) -> None:
    os.makedirs(TEMPLATES_DIR, exist_ok=True)

    def require_enabled() -> None:
        if not ctx.read_settings().get("voucher_enabled"):
            raise HTTPException(status_code=404, detail="Gutscheine sind nicht aktiviert")

    def voucher_type(name) -> dict:
        name = clean_text(name, 60)
        for t in ctx.read_settings().get("voucher_types", []):
            cfg = clean_voucher_type(t)
            if cfg and cfg["name"] == name:
                return cfg
        raise HTTPException(status_code=400, detail="Unbekannte Gutscheinart")

    def template_for(cfg: Optional[dict]) -> Optional[dict]:
        """Hochgeladene Vorlage ({path, layout}) oder None für das Standard-Design."""
        if not cfg or not cfg["template"]:
            return None
        path = os.path.join(TEMPLATES_DIR, cfg["template"])
        return {"path": path, "layout": cfg["layout"]} if os.path.exists(path) else None

    def render(v: models.Voucher, fmt: str) -> bytes:
        import voucher_render
        try:
            cfg = voucher_type(v.product_name)
        except HTTPException:  # Art wurde inzwischen gelöscht oder umbenannt
            cfg = None
        club = str(ctx.read_settings().get("club_name") or "")
        fn = voucher_render.render_png if fmt == "png" else voucher_render.render_pdf
        return fn(_out(v), club, template_for(cfg))

    # ── Vereinsflieger ──

    def export_enabled(manual: bool = False) -> bool:
        """Von Hand (manual) geht die Übertragung auch bei ausgeschalteter automatischer Übertragung."""
        cfg = ctx.read_settings()
        return bool(not ctx.demo_mode and cfg.get("vereinsflieger_enabled")
                    and (manual or cfg.get("voucher_export_enabled")))

    def log_export_error(db: Session, voucher_id: Optional[int], code: str, text: str) -> None:
        logger.error(f"Vereinsflieger Gutschein {code}: {text}")
        db.add(models.ActivityLog(action_type="export_error", entity_type="voucher", entity_id=voucher_id,
                                  entity_name=code, description=f"Vereinsflieger Gutschein {code}: {text}"[:500],
                                  timestamp=get_local_now()))

    def export_vouchers(ids: Optional[list] = None, manual: bool = False) -> dict:
        """Überträgt neue Gutscheine und geänderte Status (eingelöst) nach Vereinsflieger."""
        result = {"exported": 0, "updated": 0, "failed": 0}
        if not export_enabled(manual):
            return result
        with _vf_lock:
            db = SessionLocal()
            try:
                q = db.query(models.Voucher)
                if ids is not None:
                    q = q.filter(models.Voucher.id.in_(ids))
                todo = [v for v in q.order_by(models.Voucher.id).all() if v.vf_status != _vf_target(v)]
                if not todo:
                    return result
                try:
                    token = vereinsflieger.get_vereinsflieger_token()
                    # Nach einem Fehler kann der Gutschein trotzdem angekommen sein (z. B. Zeitüberschreitung)
                    retry = any(v.vf_status is None and v.vf_error for v in todo)
                    existing = vereinsflieger.fetch_voucher_ids(token) if retry else set()
                except Exception as e:
                    for v in todo:
                        v.vf_error = f"Vereinsflieger nicht erreichbar: {e}"[:200]
                    log_export_error(db, None, ", ".join(v.code for v in todo[:5]), f"nicht erreichbar: {e}")
                    db.commit()
                    result["failed"] = len(todo)
                    return result
                for v in todo:
                    target = _vf_target(v)
                    if v.vf_status is None and v.code in existing:
                        v.vf_status = _VF_ACTIVE
                        if target == _VF_ACTIVE:
                            v.vf_error = None
                            db.commit()
                            result["exported"] += 1
                            continue
                    new = v.vf_status is None
                    error = (vereinsflieger.add_voucher(token, _vf_fields(v)) if new
                             else vereinsflieger.set_voucher_status(token, v.code, target))
                    if error is None:
                        v.vf_status, v.vf_error = target, None
                        result["exported" if new else "updated"] += 1
                    else:
                        v.vf_error = error[:200]
                        log_export_error(db, v.id, v.code,
                                         ("Übertragung" if new else "Statusänderung") + f" fehlgeschlagen: {error}")
                        result["failed"] += 1
                    db.commit()
            except Exception as e:
                db.rollback()
                logger.error(f"Vereinsflieger-Übertragung der Gutscheine abgebrochen: {e}")
            finally:
                db.close()
        return result

    def cancel_in_vereinsflieger(code: str) -> None:
        """Gelöschte Gutscheine in Vereinsflieger stornieren; Löschen bietet die Schnittstelle nicht an."""
        with _vf_lock:
            error = "Übertragung ist ausgeschaltet"
            if export_enabled():
                try:
                    error = vereinsflieger.set_voucher_status(
                        vereinsflieger.get_vereinsflieger_token(), code, _VF_CANCELLED)
                except Exception as e:
                    error = str(e)
            if error:
                db = SessionLocal()
                try:
                    log_export_error(db, None, code, f"bitte von Hand stornieren ({error})")
                    db.commit()
                finally:
                    db.close()

    def send_mail(voucher_id: int) -> None:
        """Schickt das PDF an Käufer und Beschenkten und merkt sich das Ergebnis. Ein Mailfehler
        lässt den Verkauf unberührt."""
        db = SessionLocal()
        try:
            v = db.get(models.Voucher, voucher_id)
            if not v or not _recipients(v):
                return
            club = str(ctx.read_settings().get("club_name") or "")
            try:
                mailer.send_voucher(_recipients(v), _out(v), render(v, "pdf"), club)
                v.mail_status, v.mail_error = "sent", None
            except Exception as e:
                logger.error(f"Gutschein-Mail {v.code} fehlgeschlagen: {e}")
                v.mail_status, v.mail_error = "failed", str(e)[:200]
            db.commit()
        finally:
            db.close()

    def read_form(body: dict) -> dict:
        """Angaben vom Terminal prüfen. Art und Preis kommen aus den Einstellungen, nie vom Client."""
        vt = voucher_type(body.get("voucher_type"))
        form = {"product_name": vt["name"], "value": vt["price"], "valid_years": vt["valid_years"]}
        for key, limit in (("buyer_name", 120), ("buyer_firstname", 60), ("buyer_lastname", 60),
                           ("recipient_name", 120), ("guest_name", 120), ("street", 120), ("zipcode", 10), ("town", 80),
                           ("phone", 50), ("email", 200), ("recipient_email", 200)):
            form[key] = clean_text(body.get(key), limit) or None
        if form["buyer_lastname"]:
            form["buyer_name"] = " ".join(p for p in (form["buyer_firstname"], form["buyer_lastname"]) if p)
        if not form["buyer_name"]:
            raise HTTPException(status_code=400, detail="Name des Käufers fehlt")
        if form["email"] and not _EMAIL.fullmatch(form["email"]):
            raise HTTPException(status_code=400, detail="Ungültige E-Mail-Adresse")
        if form["recipient_email"] and not _EMAIL.fullmatch(form["recipient_email"]):
            raise HTTPException(status_code=400, detail="Ungültige E-Mail-Adresse des Empfängers")
        given = body.get("extra") if isinstance(body.get("extra"), dict) else {}
        extra = []
        for label in vt["fields"]:
            value = clean_text(given.get(label), 60)
            if not value:
                raise HTTPException(status_code=400, detail=f"Angabe fehlt: {label}")
            calc = vt["calc"]
            if calc and label == calc["label"]:
                # Der Wert wird immer vom Server berechnet
                quantity = _quantity(value, calc["unit"])
                if quantity is None:
                    raise HTTPException(status_code=400, detail=f"{label}: ganze Zahl von 1 bis {_MAX_QUANTITY}")
                value = f"{quantity} {calc['unit']}".strip()
                form["value"] = _calc_value(vt["price"], calc, quantity)
            extra.append({"label": label, "value": value})
        form["extra"] = json.dumps(extra, ensure_ascii=False) if extra else None
        return form

    def new_voucher(db: Session, form: dict, method: str, checkout_id: Optional[str], sold_by: Optional[str]):
        # Das Muster zum Zeitpunkt des Verkaufs; die Art kann inzwischen geändert oder gelöscht sein
        pattern = next((c["code_pattern"] for c in map(clean_voucher_type, ctx.read_settings().get("voucher_types") or [])
                        if c and c["name"] == form["product_name"]), "")
        created = get_local_now()
        for _ in range(10):
            code = make_code(pattern, created.year, [c for (c,) in db.query(models.Voucher.code)])
            if db.query(models.Voucher).filter(_plain_column(models.Voucher.code) == _plain(code)).first():
                continue
            v = models.Voucher(code=code, payment_method=method, checkout_id=checkout_id, sold_by=sold_by,
                               created_at=created, **form)
            db.add(v)
            try:
                db.flush()
            except IntegrityError:   # zwei Verkäufe gleichzeitig mit derselben laufenden Nummer
                db.rollback()
                continue
            return v
        raise HTTPException(status_code=500, detail="Gutscheincode konnte nicht erzeugt werden")

    def log_sale(db: Session, v: models.Voucher) -> None:
        how = "bar" if v.payment_method == "cash" else "SumUp"
        ctx.log_activity(db, "add", "voucher", v.id, v.code,
                         f"Gutschein {v.code} ({v.product_name}, {v.value:.2f} €, {how}) für {v.buyer_name}", v.sold_by)

    # ── Verkauf ──

    @app.post("/vouchers")
    def sell_for_cash(body: dict, background_tasks: BackgroundTasks, db: Session = Depends(get_db),
                      authorization: Optional[str] = Header(default=None),
                      _: None = Depends(ctx.require_kasse_or_admin)):
        """Barverkauf. Am Terminal muss ein Mitglied den Empfang des Geldes bestätigen."""
        require_enabled()
        form = read_form(body)
        session = ctx.get_session(authorization)
        if session:
            sold_by = session["username"]
        else:
            member = ctx.verify_member(db, body.get("seller_user_id"), body.get("seller_pin"), body.get("seller_rfid"))
            sold_by = member.username
        v = new_voucher(db, form, "cash", None, sold_by)
        db.commit()
        db.refresh(v)
        log_sale(db, v)
        if mailer.is_configured() and _recipients(v):
            background_tasks.add_task(send_mail, v.id)
        background_tasks.add_task(export_vouchers, [v.id])
        return {**_out(v), "render_key": _grant(v.id)}

    @app.post("/vouchers/checkout")
    def create_checkout(body: dict, db: Session = Depends(get_db), _: None = Depends(ctx.require_kasse_or_admin)):
        """Startet die SumUp-Zahlung für genau diesen Gutschein."""
        require_enabled()
        form = read_form(body)
        ptype = "terminal" if body.get("type") == "terminal" else "web"
        checkout = ctx.sumup_create(schemas.SumupCheckoutIn(
            amount=form["value"], type=ptype, description=f"Gutschein: {form['product_name']}"[:100]))
        cid = checkout.get("checkout_id")
        if not cid:
            raise HTTPException(status_code=502, detail="SumUp hat keine Checkout-ID geliefert")
        db.add(models.PendingVoucher(checkout_id=cid, method=f"sumup_{ptype}", created_at=get_local_now(),
                                     data=json.dumps(form, ensure_ascii=False)))
        db.commit()
        return checkout

    def settle(db: Session, checkout_id: str) -> Optional[models.Voucher]:
        """Erzeugt den Gutschein zu einer bezahlten Zahlung – genau einmal, auch bei parallelen Abfragen."""
        with _settle_lock:
            db.expire_all()
            pending = db.get(models.PendingVoucher, checkout_id)
            if not pending:
                return None
            if pending.voucher_id:
                return db.get(models.Voucher, pending.voucher_id)
            v = new_voucher(db, json.loads(pending.data), pending.method, checkout_id, None)
            pending.voucher_id = v.id
            db.commit()
            db.refresh(v)
        log_sale(db, v)
        if mailer.is_configured() and _recipients(v):
            threading.Thread(target=send_mail, args=(v.id,), daemon=True).start()
        threading.Thread(target=export_vouchers, args=([v.id],), daemon=True).start()
        return v

    def check_payment(db: Session, pending: models.PendingVoucher) -> str:
        cid = pending.checkout_id
        ptype = "terminal" if pending.method == "sumup_terminal" else "web"
        status = ctx.sumup_status(cid, ptype)
        if status == "PAID":
            settle(db, cid)
        elif status in ("FAILED", "EXPIRED"):
            db.query(models.PendingVoucher).filter(
                models.PendingVoucher.checkout_id == cid,
                models.PendingVoucher.voucher_id.is_(None),
            ).delete(synchronize_session=False)
            db.commit()
        return status

    @app.get("/vouchers/checkout/{checkout_id}/status")
    def checkout_status(checkout_id: str, db: Session = Depends(get_db),
                        _: None = Depends(ctx.require_kasse_or_admin)):
        """PENDING | PAID | FAILED | EXPIRED; bei PAID mit dem fertigen Gutschein."""
        pending = db.get(models.PendingVoucher, checkout_id)
        if not pending:
            raise HTTPException(status_code=404, detail="Unbekannte Zahlung")
        if not pending.voucher_id:
            status = check_payment(db, pending)
            if status != "PAID":
                return {"status": status}
        else:
            # Abrufrecht nur kurz nach der Zahlung erneut ausgeben
            age = get_local_now().replace(tzinfo=None) - pending.created_at.replace(tzinfo=None)
            if age > timedelta(seconds=_GRANT_SECONDS):
                return {"status": "PAID"}
        v = settle(db, checkout_id)
        if not v:
            return {"status": "PAID"}
        return {"status": "PAID", "voucher": {**_out(v), "render_key": _grant(v.id)}}

    @app.post("/vouchers/checkout/{checkout_id}/cancel")
    def cancel_checkout(checkout_id: str, db: Session = Depends(get_db),
                        _: None = Depends(ctx.require_kasse_or_admin)):
        """Sperrt den QR-Code einer abgebrochenen Zahlung.
        `paid`: Es wurde schon bezahlt, der Gutschein entsteht. `open`: Sperren hat nicht geklappt."""
        pending = db.get(models.PendingVoucher, checkout_id)
        if not pending:
            raise HTTPException(status_code=404, detail="Unbekannte Zahlung")
        if pending.voucher_id:
            return {"paid": True, "open": False}
        if pending.method != "sumup_web":  # das Kartenlesegerät wird über /sumup/terminal/terminate abgebrochen
            return {"paid": False, "open": False}
        try:
            if ctx.sumup_deactivate(checkout_id):
                db.delete(pending)
                db.commit()
                return {"paid": False, "open": False}
        except Exception as exc:
            logger.warning(f"Gutschein: QR-Zahlung {checkout_id} nicht gesperrt: {exc}")
        try:
            paid = check_payment(db, pending) == "PAID"
        except Exception as exc:
            db.rollback()
            logger.warning(f"Gutschein: Status der Zahlung {checkout_id} unbekannt: {exc}")
            paid = False
        return {"paid": paid, "open": not paid}

    def reconcile_loop() -> None:
        """Bezahlte Gutscheine entstehen auch, wenn das Terminal nicht mehr nachfragt."""
        while True:
            time.sleep(120)
            if ctx.demo_mode or not os.getenv("SUMUP_API_KEY"):
                continue
            db = SessionLocal()
            try:
                cutoff = get_local_now().replace(tzinfo=None) - timedelta(hours=24)
                rows = db.query(models.PendingVoucher).filter(
                    models.PendingVoucher.voucher_id.is_(None),
                    models.PendingVoucher.created_at >= cutoff).all()
                for cid in [p.checkout_id for p in rows]:
                    try:
                        pending = db.get(models.PendingVoucher, cid)
                        if pending:
                            check_payment(db, pending)
                    except Exception as e:
                        db.rollback()
                        logger.debug(f"SumUp-Abgleich für Gutschein-Zahlung {cid} fehlgeschlagen: {e}")
            except Exception as e:
                logger.warning(f"SumUp-Abgleich der Gutscheine fehlgeschlagen: {e}")
            finally:
                db.close()

    threading.Thread(target=reconcile_loop, daemon=True, name="voucher-reconcile").start()

    # ── Verwalten ──

    def get_voucher(db: Session, voucher_id: int) -> models.Voucher:
        v = db.get(models.Voucher, voucher_id) if int_id(voucher_id) else None
        if not v:
            raise HTTPException(status_code=404, detail="Gutschein nicht gefunden")
        return v

    @app.get("/vouchers")
    def list_vouchers(db: Session = Depends(get_db), _: str = Depends(ctx.require_admin)):
        return [_out(v) for v in db.query(models.Voucher).order_by(models.Voucher.id.desc()).limit(1000).all()]

    @app.post("/vouchers/export-vereinsflieger")
    def export_to_vereinsflieger(_: str = Depends(ctx.require_admin)):
        """Alle noch nicht übertragenen Gutscheine und Statusänderungen nachholen."""
        if not export_enabled(manual=True):
            raise HTTPException(status_code=400, detail="Vereinsflieger ist nicht aktiviert")
        return export_vouchers(manual=True)

    @app.post("/vouchers/{voucher_id}/export-vereinsflieger")
    def export_voucher_to_vereinsflieger(voucher_id: int, db: Session = Depends(get_db),
                                         _: str = Depends(ctx.require_admin)):
        """Einen einzelnen Gutschein von Hand übertragen, auch wenn die automatische Übertragung aus ist."""
        if not export_enabled(manual=True):
            raise HTTPException(status_code=400, detail="Vereinsflieger ist nicht aktiviert")
        if not db.get(models.Voucher, voucher_id):
            raise HTTPException(status_code=404, detail="Gutschein nicht gefunden")
        return export_vouchers([voucher_id], manual=True)

    @app.get("/vouchers/mail-status")
    def mail_status(_: str = Depends(ctx.require_admin)):
        return {"configured": mailer.is_configured()}

    @app.get("/vouchers/{voucher_id}/render")
    def render_voucher(voucher_id: int, format: str = "pdf", key: str = "", db: Session = Depends(get_db),
                       authorization: Optional[str] = Header(default=None),
                       _: None = Depends(ctx.require_kasse_or_admin)):
        """Gutschein als PDF (Standard) oder PNG mit QR-Code des Gutscheincodes."""
        if not ctx.get_session(authorization) and not (key and _has_grant(voucher_id, key)):
            raise HTTPException(status_code=403, detail="Kein Zugriff auf diesen Gutschein")
        v = get_voucher(db, voucher_id)
        if format == "png":
            return Response(render(v, "png"), media_type="image/png", headers={"Cache-Control": "no-store"})
        return Response(render(v, "pdf"), media_type="application/pdf",
                        headers={"Content-Disposition": f'inline; filename="{v.code}.pdf"', "Cache-Control": "no-store"})

    def by_code(db: Session, raw) -> models.Voucher:
        """Sucht auch bei Kleinschreibung, fehlendem „GS-“ oder einem Scanner mit anderer Tastaturbelegung."""
        letters = _plain(re.sub(r"[^A-Za-z0-9]", "", clean_text(raw, 40)))
        v = None
        for wanted in (letters, f"GS{letters}" if len(letters) == 8 else ""):
            if wanted and not v:
                v = db.query(models.Voucher).filter(_plain_column(models.Voucher.code) == wanted).first()
        if not v:
            raise HTTPException(status_code=404, detail="Zu diesem Code gibt es keinen Gutschein")
        return v

    def for_terminal(v: models.Voucher) -> dict:
        """Nur was zum Einlösen nötig ist, ohne Adresse, Telefon und E-Mail."""
        out = _out(v)
        return {k: out[k] for k in ("code", "product_name", "value", "buyer_name", "recipient_name", "guest_name",
                                    "extra", "created_at", "redeemed_at", "valid_until")}

    @app.post("/vouchers/lookup")
    def lookup(body: dict, db: Session = Depends(get_db), _: None = Depends(ctx.require_kasse_or_admin)):
        require_enabled()
        return for_terminal(by_code(db, body.get("code")))

    @app.post("/vouchers/redeem")
    def redeem_at_terminal(body: dict, background_tasks: BackgroundTasks, db: Session = Depends(get_db),
                           authorization: Optional[str] = Header(default=None),
                           _: None = Depends(ctx.require_kasse_or_admin)):
        """Einlösen am Terminal. Wie beim Barverkauf muss ein Mitglied bestätigen."""
        require_enabled()
        session = ctx.get_session(authorization)
        if session:
            user = session["username"]
        else:
            user = ctx.verify_member(db, body.get("seller_user_id"), body.get("seller_pin"), body.get("seller_rfid")).username
        v = by_code(db, body.get("code"))
        mark_redeemed(db, v, user, background_tasks)
        return for_terminal(v)

    @app.post("/vouchers/{voucher_id}/redeem")
    def redeem(voucher_id: int, background_tasks: BackgroundTasks, db: Session = Depends(get_db),
               user: str = Depends(ctx.require_admin)):
        v = get_voucher(db, voucher_id)
        mark_redeemed(db, v, user, background_tasks)
        return _out(v)

    def mark_redeemed(db: Session, v: models.Voucher, user: str, background_tasks: BackgroundTasks) -> None:
        # Bedingtes UPDATE: zwei gleichzeitige Einlösungen können nicht beide gewinnen
        claimed = db.query(models.Voucher).filter(
            models.Voucher.id == v.id, models.Voucher.redeemed_at.is_(None)
        ).update({"redeemed_at": get_local_now(), "redeemed_by": user}, synchronize_session=False)
        db.commit()
        if not claimed:
            raise HTTPException(status_code=400, detail="Gutschein wurde bereits eingelöst")
        db.refresh(v)
        ctx.log_activity(db, "edit", "voucher", v.id, v.code, f"Gutschein {v.code} eingelöst", user)
        background_tasks.add_task(export_vouchers, [v.id])

    @app.post("/vouchers/{voucher_id}/unredeem")
    def unredeem(voucher_id: int, background_tasks: BackgroundTasks, db: Session = Depends(get_db),
                 user: str = Depends(ctx.require_admin)):
        """Versehentliches Einlösen zurücknehmen. Vereinsflieger bekommt wieder den Status „aktiv“."""
        v = get_voucher(db, voucher_id)
        before = v.redeemed_by
        released = db.query(models.Voucher).filter(
            models.Voucher.id == v.id, models.Voucher.redeemed_at.isnot(None)
        ).update({"redeemed_at": None, "redeemed_by": None}, synchronize_session=False)
        db.commit()
        if not released:
            raise HTTPException(status_code=400, detail="Gutschein ist nicht eingelöst")
        db.refresh(v)
        ctx.log_activity(db, "edit", "voucher", v.id, v.code,
                         f"Einlösen von Gutschein {v.code} zurückgenommen" + (f" (eingelöst von {before})" if before else ""), user)
        background_tasks.add_task(export_vouchers, [v.id])
        return _out(v)

    @app.delete("/vouchers/{voucher_id}")
    def delete_voucher(voucher_id: int, background_tasks: BackgroundTasks, db: Session = Depends(get_db),
                       user: str = Depends(ctx.require_admin)):
        v = get_voucher(db, voucher_id)
        code, value, transferred = v.code, v.value, v.vf_status is not None
        db.delete(v)
        db.commit()
        ctx.log_activity(db, "delete", "voucher", voucher_id, code, f"Gutschein {code} ({value:.2f} €) gelöscht", user)
        if transferred:
            background_tasks.add_task(cancel_in_vereinsflieger, code)
        return {"message": "Gutschein gelöscht"}

    @app.post("/vouchers/{voucher_id}/send-mail")
    def send_mail_again(voucher_id: int, body: dict, db: Session = Depends(get_db),
                        _: str = Depends(ctx.require_admin)):
        """Erneut senden, optional an eine andere Adresse (ersetzt die Käufer-Adresse)."""
        v = get_voucher(db, voucher_id)
        if not mailer.is_configured():
            raise HTTPException(status_code=400, detail="Der Mailversand ist nicht eingerichtet")
        to = clean_text(body.get("to"), 200)
        if to:
            if not _EMAIL.fullmatch(to):
                raise HTTPException(status_code=400, detail="Ungültige E-Mail-Adresse")
            v.email = to
            db.commit()
        if not _recipients(v):
            raise HTTPException(status_code=400, detail="Beim Gutschein ist keine E-Mail-Adresse hinterlegt")
        send_mail(v.id)
        db.refresh(v)
        if v.mail_status != "sent":
            raise HTTPException(status_code=502, detail=f"Versand fehlgeschlagen: {v.mail_error}")
        return _out(v)

    @app.post("/admin/smtp/test")
    def smtp_test(body: dict, _: str = Depends(ctx.require_administrator)):
        to = clean_text(body.get("to"), 200)
        if not _EMAIL.fullmatch(to):
            raise HTTPException(status_code=400, detail="Bitte eine gültige Empfängeradresse angeben")
        if not mailer.is_configured():
            raise HTTPException(status_code=400, detail="SMTP-Server und Absender fehlen")
        try:
            mailer.send_test(to, str(ctx.read_settings().get("club_name") or ""))
        except Exception as e:
            raise HTTPException(status_code=502, detail=f"Versand fehlgeschlagen: {e}")
        return {"ok": True}

    # ── Vorlagen ──

    @app.post("/voucher-templates")
    def upload_template(file: UploadFile = File(...), _: str = Depends(ctx.require_administrator)):
        """Hintergrundbild für eine Gutscheinart. Wird als PNG (max. 3000 px breit) abgelegt;
        der Dateiname kommt vom Server."""
        from PIL import Image
        contents = file.file.read()
        if len(contents) > 25 * 1024 * 1024:
            raise HTTPException(status_code=400, detail="Datei zu groß (max. 25 MB).")
        try:
            img = Image.open(io.BytesIO(contents))
            if img.width * img.height > 40_000_000:  # vor dem Dekodieren, sonst reicht der Speicher des Pi nicht
                raise HTTPException(status_code=400, detail="Bild zu groß (max. 40 Megapixel).")
            if img.mode in ("RGBA", "LA", "P"):
                rgba = img.convert("RGBA")
                img = Image.new("RGB", rgba.size, (255, 255, 255))
                img.paste(rgba, mask=rgba.split()[-1])
            else:
                img = img.convert("RGB")
            if img.width > 3000:
                img = img.resize((3000, max(1, round(img.height * 3000 / img.width))), Image.LANCZOS)
            if img.width < 600 or img.height < 300:
                raise HTTPException(status_code=400, detail="Bild zu klein (mindestens 600 × 300 Pixel).")
            name = secrets.token_hex(8) + ".png"
            img.save(os.path.join(TEMPLATES_DIR, name), format="PNG")
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(status_code=400, detail="Das Bild konnte nicht gelesen werden. Erlaubt sind PNG und JPG.")
        return {"template": name}

    @app.post("/voucher-templates/starter")
    def starter_template(_: str = Depends(ctx.require_administrator)):
        """Das Standard-Design als bearbeitbare Vorlage."""
        import voucher_render
        png = voucher_render.starter_background()
        name = hashlib.sha256(png).hexdigest()[:16] + ".png"  # immer dieselbe Datei
        path = os.path.join(TEMPLATES_DIR, name)
        if not os.path.exists(path):
            with open(path, "wb") as f:
                f.write(png)
        return {"template": name, "layout": voucher_render.starter_layout(str(ctx.read_settings().get("club_name") or ""))}

    @app.post("/voucher-templates/image")
    def upload_image(file: UploadFile = File(...), _: str = Depends(ctx.require_administrator)):
        """Logo oder anderes Bild, das auf einer Vorlage platziert wird. Transparenz bleibt erhalten."""
        from PIL import Image, ImageOps
        contents = file.file.read()
        if len(contents) > 10 * 1024 * 1024:
            raise HTTPException(status_code=400, detail="Datei zu groß (max. 10 MB).")
        try:
            img = Image.open(io.BytesIO(contents))
            if img.width * img.height > 40_000_000:
                raise HTTPException(status_code=400, detail="Bild zu groß (max. 40 Megapixel).")
            img = ImageOps.exif_transpose(img).convert("RGBA")  # Handyfotos richtig herum
            img.thumbnail((2000, 2000), Image.LANCZOS)
            name = secrets.token_hex(8) + ".png"
            img.save(os.path.join(TEMPLATES_DIR, name), format="PNG")
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(status_code=400, detail="Das Bild konnte nicht gelesen werden. Erlaubt sind PNG und JPG.")
        return {"file": name}

    @app.get("/voucher-templates/{name}")
    def get_template(name: str, _: str = Depends(ctx.require_administrator)):
        """Hintergrundbild oder eingefügtes Bild für den Vorlagen-Editor."""
        path = os.path.join(TEMPLATES_DIR, name)
        if not _TEMPLATE_NAME.fullmatch(name) or not os.path.exists(path):
            raise HTTPException(status_code=404, detail="Vorlage nicht gefunden")
        with open(path, "rb") as f:
            return Response(f.read(), media_type="image/png", headers={"Cache-Control": "no-store"})

    @app.post("/voucher-templates/preview")
    def preview_template(body: dict, _: str = Depends(ctx.require_administrator)):
        """Vorschau mit Beispieldaten; die Gutscheinart muss noch nicht gespeichert sein."""
        import voucher_render
        cfg = clean_voucher_type(body)
        if not cfg:
            raise HTTPException(status_code=400, detail="Bitte Name und Preis der Gutscheinart eintragen")
        calc, value, shown = cfg["calc"], cfg["price"], ""
        if calc:
            quantity = 30 if calc["mode"] == "unit" else min(calc["base"] + 2 * calc["block"], _MAX_QUANTITY)
            value, shown = _calc_value(cfg["price"], calc, quantity), f"{quantity} {calc['unit']}".strip()
        sample = {"code": make_code(cfg["code_pattern"], get_local_now().year, []), "product_name": cfg["name"], "value": value,
                  "buyer_name": "Max Mustermann", "recipient_name": "Erika Beispiel", "guest_name": "Anna Beispiel",
                  "created_at": get_local_now(),
                  "extra": [{"label": f, "value": shown if calc and f == calc["label"] else "…"} for f in cfg["fields"]]}
        sample["valid_until"] = models.Voucher(created_at=sample["created_at"], valid_years=cfg["valid_years"]).valid_until
        png = voucher_render.render_png(sample, str(ctx.read_settings().get("club_name") or ""), template_for(cfg))
        return Response(png, media_type="image/png", headers={"Cache-Control": "no-store"})
