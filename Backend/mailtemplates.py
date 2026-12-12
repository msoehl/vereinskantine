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

DEFAULT_DESIGN = {"enabled": False, "color": "#1d4ed8", "header": "", "footer": ""}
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
    "voucher": {
        "label": "Gutschein",
        "description": "Geht mit dem PDF an Käufer und Beschenkte.",
        "subject": "Ihr Gutschein {code} – {verein}",
        "body": ("Guten Tag,\n\nanbei erhalten Sie Ihren Gutschein{fuer}:\n\n  {gutschein} – {wert}\n  Code: {code}\n\n"
                 "Bitte bringen Sie den Gutschein (ausgedruckt oder auf dem Handy) zur Einlösung mit.\n\n"
                 "Viele Grüße\n{verein}\n"),
        "placeholders": [("gutschein", "Name der Gutscheinart"), ("wert", "Wert, z. B. 150,00 €"), ("code", "Gutscheincode"),
                         ("fuer", "„ für Name“ des Beschenkten, sonst leer"), ("verein", "Name des Vereins")],
        "sample": {"gutschein": "Schnupperflug", "wert": "150,00 €", "code": "GS-ABCD2345", "fuer": " für Erika Beispiel"},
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


def html_body(text: str, club: str, settings: Optional[dict] = None, logo_src: Optional[str] = None) -> str:
    """Mailtext im gemeinsamen Aussehen. Der Text bleibt wie er ist; Zeilenumbrüche und Einrückungen bleiben erhalten."""
    d = design(settings)
    color = d["color"] if _HEX_COLOR.fullmatch(str(d["color"])) else DEFAULT_DESIGN["color"]
    header = html.escape(d["header"] or club or "")
    footer = html.escape(d["footer"] or "")
    logo = (f'<img src="{logo_src}" alt="" height="40" style="display:block;height:40px;width:auto;border:0">' if logo_src else "")
    head_cells = ""
    if logo:
        head_cells += f'<td style="padding-right:14px;vertical-align:middle">{logo}</td>'
    if header:
        head_cells += f'<td style="vertical-align:middle;font-size:20px;font-weight:bold;color:{_text_color(color)}">{header}</td>'
    head = (f'<tr><td style="background:{color};padding:18px 24px"><table role="presentation" cellpadding="0" cellspacing="0">'
            f'<tr>{head_cells}</tr></table></td></tr>') if head_cells else ""
    foot = (f'<tr><td style="padding:14px 24px;background:#f8fafc;color:#64748b;font-size:12px;line-height:1.5;'
            f'white-space:pre-wrap">{footer}</td></tr>') if footer else ""
    return (
        '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>'
        '<body style="margin:0;padding:0;background:#f1f5f9">'
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9"><tr>'
        '<td align="center" style="padding:24px 12px">'
        '<table role="presentation" width="600" cellpadding="0" cellspacing="0" '
        'style="width:100%;max-width:600px;background:#ffffff;border-radius:8px;overflow:hidden;font-family:Arial,Helvetica,sans-serif">'
        f'{head}'
        '<tr><td style="padding:24px;color:#1e293b;font-size:15px;line-height:1.55;white-space:pre-wrap">'
        f'{html.escape(text)}</td></tr>{foot}</table></td></tr></table></body></html>'
    )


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
        return {"templates": out, "design": design(settings), "logo": logo_bytes() is not None,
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
