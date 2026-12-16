"""Tankrechnung für Gäste ohne Mitgliedskonto: PDF erzeugen, aufbewahren und per Mail verschicken.

Das PDF wird beim Erfassen gespeichert, damit spätere Änderungen an Anschrift oder Preisen
eine schon gestellte Rechnung nicht verändern."""
import io
import logging
import os
import re
from datetime import timedelta
from typing import Optional

from fastapi import HTTPException
from PIL import Image, ImageDraw

import mailer
import mailtemplates
import models
from database import SessionLocal
from textutil import clean_text, number
from voucher_render import _draw_shape, _draw_text, _font, _paste_image, _pdf_lossless

logger = logging.getLogger(__name__)

TEMPLATES_DIR = "voucher-templates"   # gemeinsamer Ordner mit den Gutschein-Vorlagen (im Backup enthalten)

DEFAULT_SETTINGS = {
    "fuel_invoice_enabled": False,
    "fuel_invoice_issuer": "",   # Name und Anschrift des Vereins, mehrzeilig
    "fuel_invoice_tax_id": "",   # Steuernummer oder USt-IdNr.
    "fuel_invoice_iban": "",
    "fuel_invoice_vat": 19,      # Prozent; die Preise an der Tankstelle sind Bruttopreise
    "fuel_invoice_days": 14,     # Zahlungsziel
    "fuel_invoice_template": "",  # Hintergrundbild der eigenen Vorlage
    "fuel_invoice_layout": {},    # leer = Standard-Design
}
PAYMENTS = {"transfer": "Überweisung", "card": "mit Karte bezahlt"}
_EMAIL = re.compile(r"[^@\s,;<>\"]+@[^@\s,;<>\"]+\.[^@\s,;<>\"]+")


def validate_settings(setting: dict) -> None:
    def fail(msg: str):
        raise HTTPException(status_code=400, detail=msg)

    if "fuel_invoice_template" in setting:
        name = str(setting["fuel_invoice_template"] or "")
        setting["fuel_invoice_template"] = name if _TEMPLATE_NAME.fullmatch(name) else ""
    if "fuel_invoice_layout" in setting:
        setting["fuel_invoice_layout"] = clean_layout(setting["fuel_invoice_layout"]) if setting["fuel_invoice_layout"] else {}
    if "fuel_invoice_enabled" in setting:
        setting["fuel_invoice_enabled"] = bool(setting["fuel_invoice_enabled"])
    if "fuel_invoice_issuer" in setting:
        lines = str(setting["fuel_invoice_issuer"] or "").splitlines()
        setting["fuel_invoice_issuer"] = "\n".join(x for x in (clean_text(line, 80) for line in lines[:6]) if x)
    for key, length in (("fuel_invoice_tax_id", 40), ("fuel_invoice_iban", 42)):
        if key in setting:
            setting[key] = clean_text(setting[key], length)
    for key, high, label in (("fuel_invoice_vat", 30, "Mehrwertsteuersatz"), ("fuel_invoice_days", 90, "Zahlungsziel")):
        if key in setting:
            value = number(setting[key])
            if value is None or not 0 <= value <= high:
                fail(f"Ungültiger Wert: {label}")
            setting[key] = int(value) if value == int(value) else value


def active(settings: dict) -> bool:
    """Ohne Anschrift und Steuernummer wäre es keine Rechnung."""
    return bool(settings.get("fuel_invoice_enabled") and settings.get("fuel_invoice_issuer")
                and settings.get("fuel_invoice_tax_id"))


def read_recipient(body: dict, settings: dict) -> dict:
    """Die Rechnungsfelder vom Terminal, geprüft."""
    data = {"street": clean_text(body.get("invoice_street"), 100), "city": clean_text(body.get("invoice_city"), 100),
            "email": clean_text(body.get("invoice_email"), 200), "payment": body.get("invoice_payment")}
    if not data["street"] or not data["city"]:
        raise HTTPException(status_code=400, detail="Für die Rechnung bitte Straße und PLZ/Ort angeben")
    if not _EMAIL.fullmatch(data["email"]):
        raise HTTPException(status_code=400, detail="Für die Rechnung bitte eine gültige E-Mail-Adresse angeben")
    if data["payment"] not in PAYMENTS:
        raise HTTPException(status_code=400, detail="Bitte die Zahlart wählen")
    if data["payment"] == "transfer" and not settings.get("fuel_invoice_iban"):
        raise HTTPException(status_code=400, detail="Überweisung ist nicht möglich, es ist keine IBAN hinterlegt")
    return data


def _money(value: float) -> str:
    return f"{value:.2f}".replace(".", ",") + " €"


# ── Vorlage ───────────────────────────────────────────────────────────────────
# Elemente wie beim Gutschein-Design: Positionen und Größen in Prozent, Schrift bezogen auf die Blattbreite.

_A4 = (1240, 1754)   # bei 150 dpi
_TEMPLATE_NAME = re.compile(r"[0-9a-f]{16}\.png")
_HEX_COLOR = re.compile(r"#[0-9a-fA-F]{6}")
# Ohne diese Angaben ist es keine gültige Rechnung; die Positionstabelle wird immer gezeichnet
_REQUIRED = {"inv_issuer": "Anschrift des Vereins", "inv_recipient": "Anschrift des Empfängers",
             "inv_number": "Rechnungsnummer", "inv_date": "Datum", "inv_tax_id": "Steuernummer",
             "inv_payment": "Zahlungshinweis"}
_TEXT_KEYS = {*_REQUIRED, "inv_aircraft", "custom"}


def starter_layout() -> dict:
    def text(key, x, y, size, bold=False, content=""):
        return {"key": key, "x": x, "y": y, "size": size, "color": "#000000", "bold": bold,
                "center": False, "text": content}
    return {"x": 8.9, "y": 45.6, "w": 82.3, "table": True, "bg": "#ffffff", "table_color": "#000000",
            "shapes": [], "images": [],
            "texts": [text("inv_issuer", 62.0, 5.7, 2.2), text("inv_recipient", 8.9, 20.5, 2.3),
                      text("inv_number", 8.9, 32.0, 3.5, True), text("inv_date", 8.9, 36.0, 2.1),
                      text("inv_tax_id", 8.9, 38.1, 2.1), text("inv_aircraft", 8.9, 40.3, 2.1),
                      text("inv_payment", 8.9, 66.0, 2.1)]}


def starter_background() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", _A4, "white").save(buf, format="PNG")
    return buf.getvalue()


def clean_layout(given) -> dict:
    """Bereinigt ein Layout aus dem Editor; fehlende Pflichtangaben werden abgelehnt."""
    from vouchers import _clean_image_element, _clean_shape_element
    given = given if isinstance(given, dict) else {}

    def limited(value, default, low, high):
        value = number(value)
        return default if value is None else min(max(value, low), high)

    def color(value, default):
        return value if _HEX_COLOR.fullmatch(str(value or "")) else default

    def items(key, limit):
        return given[key][:limit] if isinstance(given.get(key), list) else []

    texts = []
    for e in items("texts", 20):
        if not isinstance(e, dict) or str(e.get("key")) not in _TEXT_KEYS:
            continue
        content = clean_text(e.get("text"), 80) if e["key"] == "custom" else ""
        if e["key"] == "custom" and not content:
            continue
        texts.append({"key": e["key"], "x": limited(e.get("x"), 10, 0, 100), "y": limited(e.get("y"), 10, 0, 100),
                      "size": limited(e.get("size"), 2.1, 1, 20), "color": color(e.get("color"), "#000000"),
                      "bold": e.get("bold") is True, "center": e.get("center") is True, "text": content})
    missing = [label for key, label in _REQUIRED.items() if key not in {t["key"] for t in texts}]
    if missing:
        raise HTTPException(status_code=400, detail="In der Rechnung fehlen Pflichtangaben: " + ", ".join(missing))
    return {"x": limited(given.get("x"), 8.9, 0, 100), "y": limited(given.get("y"), 45.6, 0, 100),
            "w": limited(given.get("w"), 82.3, 40, 100), "table": True,
            "bg": color(given.get("bg"), ""), "table_color": color(given.get("table_color"), "#000000"),
            "texts": texts,
            "images": [e for e in map(_clean_image_element, items("images", 10)) if e],
            "shapes": [e for e in map(_clean_shape_element, items("shapes", 20)) if e]}


def _values(number_: str, receipt, to: dict, settings: dict) -> dict:
    if to["payment"] == "transfer":
        due = (receipt.timestamp + timedelta(days=int(settings.get("fuel_invoice_days", 14)))).strftime("%d.%m.%Y")
        payment = (f"Bitte überweise den Betrag bis zum {due}.\nIBAN: {settings.get('fuel_invoice_iban', '')}\n"
                   f"Verwendungszweck: {number_}")
    else:
        payment = f"Der Betrag wurde {PAYMENTS[to['payment']]}. Vielen Dank."
    return {
        "inv_issuer": settings.get("fuel_invoice_issuer", ""),
        "inv_recipient": "\n".join((receipt.pilot_name, to["street"], to["city"])),
        "inv_number": f"Rechnung {number_}",
        "inv_date": f"Rechnungs- und Leistungsdatum: {receipt.timestamp.strftime('%d.%m.%Y')}",
        "inv_tax_id": f"Steuernummer / USt-IdNr.: {settings.get('fuel_invoice_tax_id', '')}",
        "inv_aircraft": f"Flugzeug: {receipt.registration}"
                        + (f"   Tankbeleg: {receipt.receipt_no}" if receipt.receipt_no else ""),
        "inv_payment": payment,
    }


def _draw_table(d, size: tuple, layout: dict, receipt, settings: dict) -> None:
    iw, ih = size
    x, y, w = iw * layout["x"] / 100, ih * layout["y"] / 100, iw * layout["w"] / 100
    u = w / 1020   # Maße beziehen sich auf eine 1020 px breite Tabelle
    ink = layout["table_color"]

    def text(tx, ty, value, size_=26, bold=False, anchor="la"):
        d.text((x + tx * u, y + ty * u), str(value), fill=ink, font=_font(max(8, round(size_ * u)), bold), anchor=anchor)

    def line(ty):
        d.line((x, y + ty * u, x + w, y + ty * u), fill=ink, width=max(1, round(2 * u)))

    text(0, 0, "Leistung", bold=True)
    for right, label in ((590, "Menge"), (790, "Preis je Liter"), (1020, "Betrag")):
        text(right, 0, label, bold=True, anchor="ra")
    line(42)
    text(0, 62, receipt.fuel_type[:28])
    text(590, 62, f"{receipt.liters:.2f} l".replace(".", ","), anchor="ra")
    text(790, 62, f"{receipt.price_per_liter:.3f} €".replace(".", ","), anchor="ra")
    text(1020, 62, _money(receipt.total), anchor="ra")
    line(110)

    vat = float(settings.get("fuel_invoice_vat", 19))
    ty = 130
    if vat:
        tax = round(receipt.total * vat / (100 + vat), 2)
        for label, value in (("Netto", receipt.total - tax), (f"Umsatzsteuer {vat:g} %".replace(".", ","), tax)):
            text(790, ty, label, anchor="ra")
            text(1020, ty, _money(value), anchor="ra")
            ty += 38
    text(790, ty, "Gesamtbetrag", 30, True, "ra")
    text(1020, ty, _money(receipt.total), 30, True, "ra")
    if not vat:
        text(0, ty + 70, "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.")


def render(number_: str, receipt, to: dict, settings: dict) -> Image.Image:
    layout = settings.get("fuel_invoice_layout") or starter_layout()
    img = Image.new("RGB", _A4, "white")
    template = str(settings.get("fuel_invoice_template") or "")
    path = os.path.join(TEMPLATES_DIR, template)
    if layout.get("bg"):
        img = Image.new("RGB", _A4, layout["bg"])
    elif _TEMPLATE_NAME.fullmatch(template) and os.path.exists(path):
        with Image.open(path) as background:
            img = background.convert("RGB").resize(_A4, Image.LANCZOS)
    for element in layout.get("shapes") or []:
        _draw_shape(img, element)
    for element in layout.get("images") or []:
        _paste_image(img, os.path.join(TEMPLATES_DIR, element["file"]), element)
    d = ImageDraw.Draw(img)
    values = _values(number_, receipt, to, settings)
    for element in layout.get("texts") or []:
        value = element["text"] if element["key"] == "custom" else values.get(element["key"], "")
        step = element["size"] * 1.35 * _A4[0] / _A4[1]   # Zeilenabstand in Prozent der Höhe
        for i, part in enumerate(value.splitlines()):
            _draw_text(d, img.size, {**element, "y": element["y"] + i * step}, part)
    _draw_table(d, img.size, layout, receipt, settings)
    return img


def render_pdf(number_: str, receipt, to: dict, settings: dict) -> bytes:
    return _pdf_lossless(render(number_, receipt, to, settings))


def create(db, receipt: models.FuelReceipt, to: dict, settings: dict) -> models.FuelInvoice:
    """Legt die Rechnung zum (bereits mit flush() angelegten) Beleg an; speichern tut der Aufrufer."""
    inv = models.FuelInvoice(receipt_id=receipt.id, email=to["email"], payment=to["payment"])
    db.add(inv)
    db.flush()   # vergibt die laufende Nummer
    inv.number = f"T{receipt.timestamp.year}-{inv.id:05d}"
    inv.pdf = render_pdf(inv.number, receipt, to, settings)
    return inv


def send(invoice_id: int, settings: dict, demo: bool = False) -> None:
    """Verschickt die Rechnung; das Ergebnis steht danach an der Rechnung."""
    db = SessionLocal()
    try:
        inv = db.get(models.FuelInvoice, invoice_id)
        if not inv:
            return
        try:
            if demo:
                raise RuntimeError("In der Demo werden keine Mails verschickt")
            if not mailer.is_configured():
                raise RuntimeError("Der Mailversand ist nicht eingerichtet")
            club = str(settings.get("club_name") or "")
            subject, body = mailtemplates.render("fuelinvoice_open" if inv.payment == "transfer" else "fuelinvoice", {"nummer": inv.number}, club)
            mailer.send_pdf(inv.email, subject, body, inv.pdf, f"Rechnung-{inv.number}.pdf", club)
            inv.sent_at, inv.error = models.get_local_now(), None
        except Exception as e:
            logger.warning(f"Tankrechnung {inv.number} nicht versendet: {e}")
            inv.error = str(e)[:200]
        db.commit()
    finally:
        db.close()


def out(inv: Optional[models.FuelInvoice]) -> Optional[dict]:
    if not inv:
        return None
    return {"number": inv.number, "email": inv.email, "payment": inv.payment,
            "sent": inv.sent_at is not None, "error": inv.error}
