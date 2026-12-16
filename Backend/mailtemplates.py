"""E-Mail-Vorlagen und gemeinsames Aussehen der automatischen Mails.

Jede Vorlage hat Betreff und Text mit Platzhaltern wie {name}. Der Verein kann sie ändern; ohne eigene
Fassung gilt der Standard. Das Aussehen (Kopfzeile mit Farbe und Logo, Fußzeile) ist ab Werk aus:
dann gehen die Mails wie bisher als reiner Text raus. Eingeschaltet kommen sie als HTML mit Text-Fassung."""
import html
import io
import logging
import os
import re
import secrets
from typing import Callable, Optional

from fastapi import Depends, File, HTTPException, UploadFile

from textutil import clean_text

logger = logging.getLogger(__name__)

BRANDING_DIR = "branding"
LOGO_FILE = "mail-logo.png"
_CLUB_LOGO_TYPES = (".png", ".jpg", ".jpeg")  # SVG zeigen viele Mailprogramme nicht an

DEFAULT_DESIGN = {"enabled": False, "color": "#1d4ed8", "header": "", "footer": "",
                  "font": "sans", "fontsize": 16, "radius": 10, "card": True, "card_color": "",
                  "custom": False, "custom_html": ""}
FONTS = {"sans": "-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif",
         "serif": "Georgia,'Times New Roman',Times,serif"}
_MAX_CUSTOM_HTML = 20000
# Dinge, die in E-Mails nichts verloren haben (Mailprogramme blocken sie ohnehin)
_FORBIDDEN_HTML = re.compile(r"<\s*(script|iframe|object|embed|form|base|link|meta\s+http-equiv)\b|javascript\s*:|\bon\w+\s*=", re.I)
DEFAULT_SETTINGS = {"mail_templates": {}, "mail_design": dict(DEFAULT_DESIGN)}
SECRET_SETTINGS = tuple(DEFAULT_SETTINGS)  # nur über die eigenen Routen für Administratoren

_HEX_COLOR = re.compile(r"#[0-9a-fA-F]{6}")
_PLACEHOLDER = re.compile(r"\{(\w+)\}")
_MAX_SUBJECT, _MAX_BODY = 150, 5000

TEMPLATES = {
    "lowbalance": {
        "label": "Guthabenwarnung",
        "description": "Geht an Mitglieder, deren Guthaben unter die Schwelle fällt.",
        "subject": "Dein Kantinen-Guthaben wird knapp",
        "body": ("Hallo {name},\n\ndein Guthaben in der Kantine beträgt noch {guthaben}.\n"
                 "Bitte lade es bei Gelegenheit wieder auf.\n\n"
                 "Viele Grüße\n{verein}\n\nDu möchtest diese E-Mails nicht mehr? Sag dem Vorstand Bescheid.\n"),
        "placeholders": [("name", "Name des Mitglieds"), ("guthaben", "Aktuelles Guthaben"), ("verein", "Name des Vereins")],
        "sample": {"name": "Max Mustermann", "guthaben": "3,20 €"},
    },
    "statement": {
        "label": "Kontoauszug",
        "description": "Geht monatlich an Mitglieder mit Buchungen im Vormonat.",
        "subject": "Dein Kontoauszug {monat}",
        "body": ("Hallo {name},\n\ndein Kontoauszug für {monat}:\n\n{auszug}\n\n"
                 "Viele Grüße\n{verein}\n\nDu möchtest diese E-Mails nicht mehr? Sag dem Vorstand Bescheid.\n"),
        "placeholders": [("name", "Name des Mitglieds"), ("monat", "Monat, z. B. Mai 2026"),
                         ("auszug", "Käufe, Aufladungen und Guthaben als Liste"), ("verein", "Name des Vereins")],
        "sample": {"name": "Max Mustermann", "monat": "Mai 2026",
                   "auszug": ("Käufe\n  03.05. 18:12  2,50 €  Kaffee\n  17.05. 12:40  4,00 €  Bratwurst\n\n"
                              "Summe der Käufe: 6,50 €\n\nAufladungen und Abbuchungen\n  10.05. 09:00  +20,00 €\n\n"
                              "Dein Guthaben heute (01.06.2026): 13,50 €")},
    },
    "dispute": {
        "label": "Beanstandung",
        "description": "Geht an die Verwalter, wenn ein Mitglied eine Buchung beanstandet.",
        "subject": "Beanstandung von {name}",
        "body": ("Hallo,\n\n{name} hat eine Buchung beanstandet:\n\n  {datum}  {betrag}  {artikel}\n\n"
                 "Begründung: {grund}\n\nEntscheiden kannst du in der Verwaltung auf dem Dashboard.\n\n"
                 "Viele Grüße\n{verein}\n"),
        "placeholders": [("name", "Name des Mitglieds"), ("datum", "Zeitpunkt der Buchung"), ("betrag", "Betrag"),
                         ("artikel", "Gekaufte Artikel"), ("grund", "Begründung des Mitglieds"), ("verein", "Name des Vereins")],
        "sample": {"name": "Max Mustermann", "datum": "17.05.2026 12:40", "betrag": "4,00 €",
                   "artikel": "Bratwurst x1", "grund": "Ich hatte nur ein Wasser."},
    },
    "fuelinvoice_open": {
        "label": "Tankrechnung (offen)",
        "description": "Geht mit der Rechnung an Gäste, die den Betrag noch überweisen müssen.",
        "subject": "Offene Rechnung {nummer} – {verein}",
        "body": ("Guten Tag,\n\nanbei erhalten Sie Ihre Rechnung {nummer} für das Tanken. Sie ist noch offen.\n"
                 "Bitte überweisen Sie den Betrag. IBAN, Verwendungszweck und Zahlungsziel stehen in der Rechnung.\n\n"
                 "Viele Grüße\n{verein}\n"),
        "placeholders": [("nummer", "Rechnungsnummer"), ("verein", "Name des Vereins")],
        "sample": {"nummer": "T2026-00001"},
    },
    "fuelinvoice": {
        "label": "Tankrechnung (bezahlt)",
        "description": "Geht mit der Rechnung an Gäste, die beim Tanken schon bezahlt haben.",
        "subject": "Ihre Rechnung {nummer} – {verein}",
        "body": "Guten Tag,\n\nanbei erhalten Sie Ihre Rechnung {nummer} für das Tanken.\n\nViele Grüße\n{verein}\n",
        "placeholders": [("nummer", "Rechnungsnummer"), ("verein", "Name des Vereins")],
        "sample": {"nummer": "T2026-00001"},
    },
    "voucher": {
        "label": "Gutschein",
        "description": "Geht mit dem PDF an Käufer und Beschenkte.",
        "subject": "Ihr Gutschein {code} – {verein}",
        "body": ("Guten Tag,\n\nanbei erhalten Sie Ihren Gutschein{fuer}:\n\n  {gutschein} – {wert}\n  Code: {code}\n\n"
                 "Bitte bringen Sie den Gutschein (ausgedruckt oder auf dem Handy) zur Einlösung mit.\n\n"
                 "Viele Grüße\n{verein}\n"),
        "placeholders": [("gutschein", "Name der Gutscheinart"), ("wert", "Wert, z. B. 150,00 €"), ("code", "Gutscheincode"),
                         ("fuer", "„ für Name“ des Beschenkten, sonst leer"), ("verein", "Name des Vereins")],
        "sample": {"gutschein": "Schnupperkurs", "wert": "150,00 €", "code": "GS-ABCD2345", "fuer": " für Erika Beispiel"},
    },
}

_read_settings: Optional[Callable[[], dict]] = None


def set_reader(fn: Callable[[], dict]) -> None:
    global _read_settings
    _read_settings = fn


def _settings() -> dict:
    try:
        return _read_settings() if _read_settings else {}
    except Exception:
        return {}


def design(settings: Optional[dict] = None) -> dict:
    stored = (settings if settings is not None else _settings()).get("mail_design")
    return {**DEFAULT_DESIGN, **(stored if isinstance(stored, dict) else {})}


def fill(text: str, values: dict) -> str:
    """Ersetzt {platzhalter}; Unbekanntes bleibt stehen, damit man den Tippfehler sieht."""
    return _PLACEHOLDER.sub(lambda m: str(values[m.group(1)]) if m.group(1) in values else m.group(0), text)


def template(key: str, settings: Optional[dict] = None) -> tuple:
    """(Betreff, Text) der Vorlage: die eigene Fassung des Vereins oder der Standard."""
    base = TEMPLATES[key]
    stored = (settings if settings is not None else _settings()).get("mail_templates")
    custom = stored.get(key) if isinstance(stored, dict) and isinstance(stored.get(key), dict) else {}
    subject = custom.get("subject") if isinstance(custom.get("subject"), str) and custom["subject"].strip() else base["subject"]
    body = custom.get("body") if isinstance(custom.get("body"), str) and custom["body"].strip() else base["body"]
    return subject, body


def render(key: str, values: dict, club: str = "") -> tuple:
    """Betreff und Text einer Vorlage mit eingesetzten Werten."""
    subject, body = template(key)
    values = {"verein": club or "Ihr Verein", **values}
    return " ".join(fill(subject, values).split()), fill(body, values)


# ── Logo ──────────────────────────────────────────────────────────────────────

def _club_logo_path() -> Optional[str]:
    for ext in _CLUB_LOGO_TYPES:
        path = os.path.join(BRANDING_DIR, f"logo{ext}")
        if os.path.exists(path):
            return path
    return None


def logo_bytes() -> Optional[bytes]:
    """Das Mail-Logo, sonst das Vereinslogo (PNG/JPG), sonst keins."""
    for path in (os.path.join(BRANDING_DIR, LOGO_FILE), _club_logo_path()):
        if path and os.path.exists(path):
            try:
                with open(path, "rb") as f:
                    return f.read()
            except OSError:
                return None
    return None


def _subtype(data: bytes) -> str:
    return "png" if data[:4] == b"\x89PNG" else "jpeg"


# ── HTML ──────────────────────────────────────────────────────────────────────

def _text_color(color: str) -> str:
    """Weiße oder dunkle Schrift, je nachdem, was auf der Farbe lesbar ist."""
    r, g, b = (int(color[i:i + 2], 16) for i in (1, 3, 5))
    return "#ffffff" if 0.299 * r + 0.587 * g + 0.114 * b < 160 else "#0f172a"


_LABEL_LINE = re.compile(r"(\w[\w .-]{0,24}): (.+)")

# Grundgerüst der HTML-Mail. Auch der Experten-Modus startet damit; {name} wird beim Versenden ersetzt.
DEFAULT_HTML = (
    '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>\n'
    '<body style="margin:0;padding:0;background:#eef2f7">\n'
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef2f7"><tr>\n'
    '<td align="center" style="padding:32px 12px">\n'
    '<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;'
    'background:#ffffff;border:1px solid #e2e8f0;border-radius:{radius}px;overflow:hidden;font-family:{schrift}">\n'
    '<tr><td style="padding:0">{kopf}</td></tr>\n'
    '<tr><td style="padding:32px;color:#1e293b;font-size:{schriftgroesse}px;line-height:1.6">{inhalt}</td></tr>\n'
    '<tr><td style="padding:0">{fuss}</td></tr>\n'
    '</table></td></tr></table></body></html>'
)

CUSTOM_PLACEHOLDERS = [
    ("inhalt", "Der Text der Mail (Pflicht)"), ("kopf", "Kopfzeile mit Logo und Text (leer, wenn nichts eingestellt)"),
    ("fuss", "Fußzeile (leer, wenn nichts eingestellt)"),
    ("logo", "Nur das Logo als Bild"), ("verein", "Name des Vereins"), ("farbe", "Akzentfarbe, z. B. #1d4ed8"),
    ("schrift", "Schriftart"), ("schriftgroesse", "Schriftgröße in Pixel"), ("radius", "Eckenradius in Pixel"),
]


_AMOUNT = r"[+-]?\d[\d.]*,\d{2} €"
_BOOKING = re.compile(rf"[ \t]+(\d{{2}}\.\d{{2}}\.) (\d{{2}}:\d{{2}})[ \t]+({_AMOUNT})(?:[ \t]{{2,}}(\S.*))?")
_SUM_LINE = re.compile(rf"(Summe[^:\n]*): ({_AMOUNT})")
_BALANCE_LINE = re.compile(rf"([^:\n]*Guthaben[^:\n]*): ({_AMOUNT})")
_OPT_OUT = re.compile(r"(?is)(e-?mails?|nachrichten|benachrichtigungen).{0,80}(nicht mehr|abmelden|abbestellen)")


def _booking_table(lines: list) -> Optional[str]:
    """Kontoauszug: eine Überschrift und darunter eingerückte Buchungszeilen werden zur Tabelle."""
    heading = lines[0].strip() if lines and lines[0][:1] not in (" ", "\t") else ""
    rows = lines[1:] if heading else lines
    parsed = [_BOOKING.fullmatch(ln.rstrip()) for ln in rows if ln.strip()]
    if not parsed or any(m is None for m in parsed):
        return None
    cells = []
    for m in parsed:
        day, hour, amount, item = m.groups()
        tone = "#15803d" if amount.startswith("+") else "#0f172a"
        cells.append(
            f'<tr><td style="padding:9px 12px 9px 0;border-top:1px solid #e2e8f0;color:#64748b;white-space:nowrap">{day} {hour}</td>'
            f'<td style="padding:9px 12px 9px 0;border-top:1px solid #e2e8f0">{html.escape(item or "")}</td>'
            f'<td align="right" style="padding:9px 0;border-top:1px solid #e2e8f0;font-weight:bold;white-space:nowrap;color:{tone}">{html.escape(amount)}</td></tr>')
    head = (f'<tr><td colspan="3" style="padding:0 0 8px;font-weight:bold;color:#0f172a">{html.escape(heading)}</td></tr>') if heading else ""
    return (f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" '
            f'style="margin:0 0 20px;border-collapse:collapse;font-size:14px">{head}{"".join(cells)}</table>')


def _blocks_html(text: str, color: str, card: bool = True, card_color: str = "") -> str:
    """Absätze mit Abstand; Buchungslisten als Tabelle, eingerückte Blöcke (z. B. der Gutschein) als hervorgehobene Karte."""
    accent = card_color or color
    out = []
    blocks = re.split(r"\n\s*\n", text.strip("\n"))
    for number, block in enumerate(blocks):
        lines = block.split("\n")
        table = _booking_table(lines)
        if table:
            out.append(table)
            continue
        single = block.strip()
        m = _SUM_LINE.fullmatch(single) if len(lines) == 1 else None
        if m:
            out.append(f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:-8px 0 20px;border-top:2px solid #e2e8f0">'
                       f'<tr><td style="padding:10px 0;font-weight:bold">{html.escape(m.group(1))}</td>'
                       f'<td align="right" style="padding:10px 0;font-weight:bold;white-space:nowrap">{html.escape(m.group(2))}</td></tr></table>')
            continue
        m = _BALANCE_LINE.fullmatch(single) if card and len(lines) == 1 else None
        if m:
            out.append(f'<div style="margin:6px 0 20px;padding:16px 20px;background:#f8fafc;border:1px solid #e2e8f0;'
                       f'border-left:4px solid {accent};border-radius:6px"><div style="color:#64748b;font-size:13px">{html.escape(m.group(1))}</div>'
                       f'<div style="font-size:26px;font-weight:bold;color:#0f172a;margin-top:2px">{html.escape(m.group(2))}</div></div>')
            continue
        if number == len(blocks) - 1 and number > 0 and _OPT_OUT.search(single):
            out.append(f'<p style="margin:24px 0 0;padding-top:16px;border-top:1px solid #e2e8f0;font-size:12px;line-height:1.6;color:#94a3b8;white-space:pre-wrap">{html.escape(single)}</p>')
            continue
        if card and all(not ln.strip() or ln[:1] in (" ", "\t") for ln in lines) and any(ln.strip() for ln in lines):
            rows = []
            for ln in lines:
                if not ln.strip():
                    continue
                m = _LABEL_LINE.fullmatch(ln.strip())
                if m:
                    rows.append(f'<div style="color:#64748b;font-size:13px;margin-top:6px">{html.escape(m.group(1))}</div>'
                                f'<div style="font-size:20px;font-weight:bold;letter-spacing:1px;'
                                f'font-family:Consolas,Menlo,monospace;color:#0f172a">{html.escape(m.group(2))}</div>')
                else:
                    rows.append(f'<div style="font-size:18px;font-weight:bold;color:#0f172a;white-space:pre-wrap">{html.escape(ln.strip())}</div>')
            out.append(f'<div style="margin:6px 0 20px;padding:16px 20px;background:#f8fafc;border:1px solid #e2e8f0;'
                       f'border-left:4px solid {accent};border-radius:6px">{"".join(rows)}</div>')
        else:
            out.append(f'<p style="margin:0 0 16px;white-space:pre-wrap">{html.escape(block)}</p>')
    return "".join(out)


def html_body(text: str, club: str, settings: Optional[dict] = None, logo_src: Optional[str] = None) -> str:
    """Mailtext im gemeinsamen Aussehen. Der Text bleibt wie er ist; Absätze und Einrückungen bleiben erhalten."""
    d = design(settings)
    color = d["color"] if _HEX_COLOR.fullmatch(str(d["color"])) else DEFAULT_DESIGN["color"]
    card_color = d["card_color"] if _HEX_COLOR.fullmatch(str(d["card_color"])) else ""
    header = html.escape(d["header"] or club or "")
    footer = html.escape(d["footer"] or "")
    size = d["fontsize"] if isinstance(d["fontsize"], int) and 12 <= d["fontsize"] <= 22 else DEFAULT_DESIGN["fontsize"]
    radius = d["radius"] if isinstance(d["radius"], int) and 0 <= d["radius"] <= 30 else DEFAULT_DESIGN["radius"]
    logo = (f'<img src="{logo_src}" alt="" height="44" style="display:block;height:44px;width:auto;border:0">' if logo_src else "")
    head_cells = ""
    if logo:
        head_cells += f'<td style="padding-right:16px;vertical-align:middle">{logo}</td>'
    if header:
        head_cells += (f'<td style="vertical-align:middle;font-size:21px;font-weight:bold;letter-spacing:.2px;'
                       f'color:{_text_color(color)}">{header}</td>')
    kopf = (f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="background:{color};padding:22px 32px">'
            f'<table role="presentation" cellpadding="0" cellspacing="0"><tr>{head_cells}</tr></table></td></tr></table>') if head_cells else ""
    fuss = (f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:18px 32px;background:#f8fafc;'
            f'border-top:1px solid #e2e8f0;color:#64748b;font-size:12px;line-height:1.6;white-space:pre-wrap">{footer}</td></tr></table>') if footer else ""
    template_html = d["custom_html"] if d["custom"] and "{inhalt}" in str(d["custom_html"]) else DEFAULT_HTML
    return fill(template_html, {
        "inhalt": _blocks_html(text, color, bool(d["card"]), card_color), "kopf": kopf, "fuss": fuss, "logo": logo,
        "verein": html.escape(club or ""), "farbe": color, "schrift": FONTS.get(d["font"], FONTS["sans"]),
        "schriftgroesse": size, "radius": radius,
    })


def preview_html(text: str, club: str, settings: dict) -> str:
    """HTML für die Vorschau im Browser: das Logo steckt als data-URI darin."""
    import base64
    logo = logo_bytes()
    src = f"data:image/{_subtype(logo)};base64,{base64.b64encode(logo).decode()}" if logo else None
    return html_body(text, club, settings, src)


def attach_design(msg, text: str, club: str) -> None:
    """Hängt dem Text-Teil einer Mail die HTML-Fassung an, wenn das Aussehen eingeschaltet ist."""
    settings = _settings()
    if not design(settings)["enabled"]:
        return
    logo = logo_bytes()
    msg.add_alternative(html_body(text, club, settings, "cid:maillogo" if logo else None), subtype="html")
    if logo:
        msg.get_payload()[1].add_related(logo, "image", _subtype(logo), cid="<maillogo>")


# ── Routen ────────────────────────────────────────────────────────────────────

def register(app, ctx) -> None:
    set_reader(ctx.read_settings)

    def club() -> str:
        return str(ctx.read_settings().get("club_name") or "")

    def remember(**values) -> None:
        with ctx.settings_update_lock:
            settings = ctx.read_settings()
            settings.pop("demo_mode", None)
            settings.update(values)
            ctx.write_settings(settings)

    def key_or_404(key: str) -> str:
        if key not in TEMPLATES:
            raise HTTPException(status_code=404, detail="Vorlage nicht gefunden")
        return key

    def clean_template(body: dict) -> tuple:
        subject = " ".join(clean_text(body.get("subject"), _MAX_SUBJECT).split())
        text = str(body.get("body") or "").replace("\r\n", "\n").strip("\n")
        if not subject or not text.strip():
            raise HTTPException(status_code=400, detail="Betreff und Text dürfen nicht leer sein")
        if len(text) > _MAX_BODY:
            raise HTTPException(status_code=400, detail=f"Der Text ist zu lang (höchstens {_MAX_BODY} Zeichen)")
        return subject, text + "\n"

    def unknown(key: str, *texts: str) -> list:
        known = {name for name, _ in TEMPLATES[key]["placeholders"]}
        found = []
        for t in texts:
            for name in _PLACEHOLDER.findall(t):
                if name not in known and name not in found:
                    found.append(name)
        return found

    def state() -> dict:
        settings = ctx.read_settings()
        stored = settings.get("mail_templates") if isinstance(settings.get("mail_templates"), dict) else {}
        out = []
        for key, base in TEMPLATES.items():
            subject, text = template(key, settings)
            out.append({"key": key, "label": base["label"], "description": base["description"],
                        "subject": subject, "body": text, "default_subject": base["subject"], "default_body": base["body"],
                        "custom": key in stored,
                        "placeholders": [{"name": n, "description": d} for n, d in base["placeholders"]]})
        return {"templates": out, "design": design(settings), "default_html": DEFAULT_HTML,
                "balance_enabled": bool(settings.get("balance_enabled")),
                "custom_placeholders": [{"name": n, "description": d} for n, d in CUSTOM_PLACEHOLDERS], "logo": logo_bytes() is not None,
                "own_logo": os.path.exists(os.path.join(BRANDING_DIR, LOGO_FILE)),
                "club": club(), "club_logo_svg_only": _club_logo_path() is None and os.path.exists(os.path.join(BRANDING_DIR, "logo.svg"))}

    def sample_values(key: str) -> dict:
        return {"verein": club() or "Dein Verein", **TEMPLATES[key]["sample"]}

    @app.get("/mail-templates")
    def get_templates(_: str = Depends(ctx.require_administrator)):
        return state()

    @app.put("/mail-templates/{key}")
    def save_template(key: str, body: dict, _: str = Depends(ctx.require_administrator)):
        key_or_404(key)
        subject, text = clean_template(body)
        with ctx.settings_update_lock:
            settings = ctx.read_settings()
            stored = dict(settings.get("mail_templates") or {})
            stored[key] = {"subject": subject, "body": text}
            settings.pop("demo_mode", None)
            settings["mail_templates"] = stored
            ctx.write_settings(settings)
        return {**state(), "unknown": unknown(key, subject, text)}

    @app.delete("/mail-templates/{key}")
    def reset_template(key: str, _: str = Depends(ctx.require_administrator)):
        key_or_404(key)
        with ctx.settings_update_lock:
            settings = ctx.read_settings()
            stored = dict(settings.get("mail_templates") or {})
            stored.pop(key, None)
            settings.pop("demo_mode", None)
            settings["mail_templates"] = stored
            ctx.write_settings(settings)
        return state()

    @app.post("/mail-templates/{key}/preview")
    def preview(key: str, body: dict, _: str = Depends(ctx.require_administrator)):
        """Vorschau mit Beispieldaten; Vorlage und Aussehen müssen noch nicht gespeichert sein."""
        key_or_404(key)
        subject, text = clean_template(body)
        settings = ctx.read_settings()
        if isinstance(body.get("design"), dict):
            settings = {**settings, "mail_design": {**design(settings), **clean_design(body["design"])}}
        values = sample_values(key)
        shown_subject, shown_text = " ".join(fill(subject, values).split()), fill(text, values)
        active = design(settings)["enabled"]
        return {"subject": shown_subject, "text": shown_text, "unknown": unknown(key, subject, text),
                "html": preview_html(shown_text, club(), settings) if active else ""}

    @app.post("/mail-templates/{key}/test")
    def send_test_template(key: str, body: dict, _: str = Depends(ctx.require_administrator)):
        import mailer
        key_or_404(key)
        if ctx.demo_mode:
            raise HTTPException(status_code=400, detail="Im Demo-Modus werden keine E-Mails verschickt")
        if not mailer.is_configured():
            raise HTTPException(status_code=400, detail="Der E-Mail-Versand ist noch nicht eingerichtet")
        to = clean_text(body.get("to"), 200)
        if not re.fullmatch(r"[^@\s,;<>\"]+@[^@\s,;<>\"]+\.[^@\s,;<>\"]+", to):
            raise HTTPException(status_code=400, detail="Bitte eine gültige E-Mail-Adresse angeben")
        subject, text = clean_template(body)
        values = sample_values(key)
        try:
            mailer.send_text([to], "[Test] " + " ".join(fill(subject, values).split()), fill(text, values), club())
        except Exception as e:
            raise HTTPException(status_code=502, detail=f"Versand fehlgeschlagen: {e}")
        return {"sent_to": to}

    def clean_design(raw: dict) -> dict:
        out = {}
        if "enabled" in raw:
            out["enabled"] = raw["enabled"] is True
        if "color" in raw:
            color = str(raw["color"] or "")
            if not _HEX_COLOR.fullmatch(color):
                raise HTTPException(status_code=400, detail="Die Farbe muss wie #1d4ed8 angegeben werden")
            out["color"] = color.lower()
        if "header" in raw:
            out["header"] = clean_text(raw["header"], 60)
        if "footer" in raw:
            out["footer"] = str(raw["footer"] or "").replace("\r\n", "\n").strip()[:300]
        if "font" in raw:
            if raw["font"] not in FONTS:
                raise HTTPException(status_code=400, detail="Unbekannte Schriftart")
            out["font"] = raw["font"]
        for name, low, high, label in (("fontsize", 12, 22, "Die Schriftgröße"), ("radius", 0, 30, "Der Eckenradius")):
            if name in raw:
                value = raw[name]
                if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
                    raise HTTPException(status_code=400, detail=f"{label} muss zwischen {low} und {high} liegen")
                out[name] = value
        if "card" in raw:
            out["card"] = raw["card"] is True
        if "card_color" in raw:
            card_color = str(raw["card_color"] or "")
            if card_color and not _HEX_COLOR.fullmatch(card_color):
                raise HTTPException(status_code=400, detail="Die Kartenfarbe muss wie #1d4ed8 angegeben werden")
            out["card_color"] = card_color.lower()
        if "custom_html" in raw:
            code = str(raw["custom_html"] or "").replace("\r\n", "\n")
            if len(code) > _MAX_CUSTOM_HTML:
                raise HTTPException(status_code=400, detail=f"Das HTML ist zu lang (höchstens {_MAX_CUSTOM_HTML} Zeichen)")
            if _FORBIDDEN_HTML.search(code):
                raise HTTPException(status_code=400, detail="Skripte, Formulare, eingebettete Seiten und Ereignis-Attribute (onclick …) sind in E-Mails nicht erlaubt")
            out["custom_html"] = code
        if "custom" in raw:
            out["custom"] = raw["custom"] is True
        merged = {**design(), **out}
        if merged["custom"] and "{inhalt}" not in str(merged["custom_html"]):
            raise HTTPException(status_code=400, detail="Im HTML fehlt der Platzhalter {inhalt}. Dort erscheint der Text der Mail.")
        return out

    @app.put("/mail-design")
    def save_design(body: dict, _: str = Depends(ctx.require_administrator)):
        remember(mail_design={**design(), **clean_design(body)})
        return state()

    @app.post("/mail-design/logo")
    def upload_logo(file: UploadFile = File(...), _: str = Depends(ctx.require_administrator)):
        """Logo für die Kopfzeile. Wird als PNG (höchstens 400 × 160 Pixel) abgelegt; Transparenz bleibt erhalten."""
        from PIL import Image, ImageOps
        contents = file.file.read()
        if len(contents) > 10 * 1024 * 1024:
            raise HTTPException(status_code=400, detail="Datei zu groß (max. 10 MB).")
        try:
            img = Image.open(io.BytesIO(contents))
            if img.width * img.height > 40_000_000:
                raise HTTPException(status_code=400, detail="Bild zu groß (max. 40 Megapixel).")
            img = ImageOps.exif_transpose(img).convert("RGBA")
            img.thumbnail((400, 160), Image.LANCZOS)
            os.makedirs(BRANDING_DIR, exist_ok=True)
            path = os.path.join(BRANDING_DIR, LOGO_FILE)
            tmp = f"{path}.{secrets.token_hex(4)}.tmp"
            img.save(tmp, format="PNG")
            os.replace(tmp, path)
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(status_code=400, detail="Das Bild konnte nicht gelesen werden. Erlaubt sind PNG und JPG.")
        return state()

    @app.delete("/mail-design/logo")
    def delete_logo(_: str = Depends(ctx.require_administrator)):
        try:
            os.remove(os.path.join(BRANDING_DIR, LOGO_FILE))
        except FileNotFoundError:
            pass
        return state()
