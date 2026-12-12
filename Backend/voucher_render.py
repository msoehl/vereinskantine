"""Rendert einen Gutschein als Bild/PDF (A5 quer, 300 dpi) mit QR-Code. Nur Pillow und qrcode, keine weiteren Abhängigkeiten."""
import io
import json
import os
from typing import Optional

import qrcode
from PIL import Image, ImageDraw, ImageFont

W, H = 2480, 1748  # A5 quer bei 300 dpi
NAVY, GOLD, INK, MUTED, PAPER = (15, 23, 42), (234, 179, 8), (30, 41, 59), (100, 116, 139), (255, 255, 255)

with open(os.path.join(os.path.dirname(__file__), "voucher_symbols.json"), encoding="utf-8") as _f:
    SYMBOLS = json.load(_f)  # liest auch der Design-Editor der Oberfläche

_FONT_DIRS = [
    os.path.join(os.path.dirname(__file__), "fonts"),
    "/usr/share/fonts/truetype/dejavu",
    "/usr/share/fonts/dejavu",
    "C:/Windows/Fonts",
]
_REGULAR = ["DejaVuSans.ttf", "arial.ttf"]
_BOLD = ["DejaVuSans-Bold.ttf", "arialbd.ttf"]


def _font(size: int, bold: bool = False) -> ImageFont.ImageFont:
    for d in _FONT_DIRS:
        for name in (_BOLD if bold else _REGULAR):
            path = os.path.join(d, name)
            if os.path.exists(path):
                return ImageFont.truetype(path, size)
    return ImageFont.load_default(size)


def _fit(draw: ImageDraw.ImageDraw, text: str, max_w: int, size: int, bold: bool = False) -> ImageFont.ImageFont:
    """Schrift verkleinern, bis der Text in `max_w` passt."""
    while size > 28:
        f = _font(size, bold)
        if draw.textlength(text, font=f) <= max_w:
            return f
        size -= 6
    return _font(28, bold)


def _draw_symbol(img: Image.Image, kind: str, x: float, y: float, size: float, color) -> None:
    """Zeichnet ein Symbol in das Quadrat ab (x, y). Größer gezeichnet und verkleinert, damit die Kanten glatt sind."""
    size = max(1, round(size))
    big = size * max(1, min(4, 3000 // size))
    mask = Image.new("L", (big, big), 0)
    d = ImageDraw.Draw(mask)
    at = lambda v: (v + 1) / 2 * big
    for part in SYMBOLS[kind]["parts"]:
        if "c" in part:
            cx, cy, r = part["c"]
            d.ellipse([at(cx - r), at(cy - r), at(cx + r), at(cy + r)], fill=255)
        else:
            p = part["p"]
            d.polygon([(at(p[i]), at(p[i + 1])) for i in range(0, len(p), 2)], fill=255)
    img.paste(Image.new("RGB", (size, size), color), (round(x), round(y)), mask.resize((size, size), Image.LANCZOS))


def _valid_until(v: dict) -> str:
    """Ablaufdatum als TT.MM.JJJJ; leer, wenn der Gutschein unbegrenzt gilt."""
    iso = v.get("valid_until") or ""
    return ".".join(reversed(iso.split("-"))) if iso else ""


def render_voucher(v: dict, club_name: str = "") -> Image.Image:
    img = Image.new("RGB", (W, H), PAPER)
    d = ImageDraw.Draw(img)

    # Linkes Farbband mit Vereinsname
    band = 520
    d.rectangle([0, 0, band, H], fill=NAVY)
    d.rectangle([band, 0, band + 14, H], fill=GOLD)
    _draw_symbol(img, "plane", band // 2 - 150, 90, 300, GOLD)
    if club_name:
        f = _fit(d, club_name, band - 80, 56, True)
        d.text((band // 2, 480), club_name, font=f, fill=PAPER, anchor="mm")
    d.text((band // 2, H - 160), "GUTSCHEIN", font=_font(52, True), fill=GOLD, anchor="mm")

    x = band + 140
    right = W - 140
    d.text((x, 150), "GUTSCHEIN", font=_font(150, True), fill=NAVY)
    d.rectangle([x, 340, x + 260, 352], fill=GOLD)

    d.text((x, 420), "Gutscheinart", font=_font(44), fill=MUTED)
    d.text((x, 480), v["product_name"], font=_fit(d, v["product_name"], right - x - 700, 100, True), fill=INK)
    d.text((x, 640), "Wert", font=_font(44), fill=MUTED)
    d.text((x, 700), f"{v['value']:.2f}".replace(".", ",") + " €", font=_font(130, True), fill=NAVY)

    # Wer / für wen
    y = 940
    for label, val in (("Für", v.get("recipient_name") or v.get("guest_name")), ("Von", v.get("buyer_name"))):
        if val:
            d.text((x, y), label, font=_font(44), fill=MUTED)
            d.text((x + 160, y - 12), val, font=_fit(d, val, right - x - 860, 70, True), fill=INK)
            y += 110

    # QR-Code + Code
    qr = qrcode.QRCode(border=1, box_size=10, error_correction=qrcode.constants.ERROR_CORRECT_M)
    qr.add_data(v["code"])
    qr.make(fit=True)
    qr_img = qr.make_image(fill_color="black", back_color="white").convert("RGB").resize((560, 560), Image.NEAREST)
    qx, qy = right - 560, 400
    d.rectangle([qx - 30, qy - 30, qx + 590, qy + 590], outline=GOLD, width=8)
    img.paste(qr_img, (qx, qy))
    d.text((qx + 280, qy + 660), v["code"], font=_font(64, True), fill=NAVY, anchor="mm")

    created = v.get("created_at")
    stamp = created.strftime("%d.%m.%Y") if hasattr(created, "strftime") else ""
    d.line([x, H - 250, right, H - 250], fill=(203, 213, 225), width=3)
    until = f", gültig bis {_valid_until(v)}" if _valid_until(v) else ""
    d.text((x, H - 210), f"Ausgestellt am {stamp}{until}. Bitte Code oder QR-Code vorzeigen.",
           font=_font(38), fill=MUTED)
    return img


def starter_background() -> bytes:
    """Leeres A5-Blatt für den Design-Editor; Farben und Formen kommen aus dem Layout."""
    buf = io.BytesIO()
    Image.new("RGB", (W, H), PAPER).save(buf, format="PNG")
    return buf.getvalue()


def starter_layout(club_name: str) -> dict:
    """Das Standard-Design aus einzelnen Elementen; alle lassen sich im Editor ändern oder entfernen."""
    def text(key, x, y, size, color="#0f172a", bold=False, center=False, content=""):
        return {"key": key, "x": x, "y": y, "size": size, "color": color, "bold": bold, "center": center, "text": content}

    def shape(kind, x, y, w, h, color):
        return {"kind": kind, "x": x, "y": y, "w": w, "h": h, "color": color}

    shapes = [
        shape("rect", 0, 0, 21, 100, "#0f172a"),         # linkes Farbband
        shape("rect", 21, 0, 0.6, 100, "#eab308"),
        shape("plane", 4.4, 5.1, 12.1, 17.2, "#eab308"),
        shape("rect", 26.6, 20, 10.5, 0.7, "#eab308"),   # Strich unter der Überschrift
        shape("rect", 26.6, 85.7, 67.7, 0.2, "#cbd5e1"),
    ]
    texts = [
        text("custom", 26.6, 9, 6, bold=True, content="GUTSCHEIN"),
        text("name", 26.6, 26, 4, "#1e293b", bold=True),
        text("value", 26.6, 37, 5.2, bold=True),
        text("recipient", 26.6, 50, 2.8, "#1e293b", bold=True),
        text("valid_until", 83, 60, 1.8, "#64748b", center=True),  # unter dem QR-Code
        text("custom", 26.6, 88, 1.5, "#64748b", content="Bitte bei der Einlösung den Code oder QR-Code vorzeigen."),
    ]
    if club_name:
        texts.append(text("custom", 10.5, 26, 2, "#ffffff", bold=True, center=True, content=club_name[:80]))
    return {"table": True, "x": 26.6, "y": 61, "w": 42, "qr_x": 72, "qr_y": 25, "qr_size": 22,
            "texts": texts, "images": [], "shapes": shapes, "bg": "#ffffff",
            "table_bg": "#d9d9d9", "table_color": "#0f172a"}


def _text_value(v: dict, element: dict, stamp: str) -> str:
    key = element["key"]
    if key.startswith("field:"):
        return next((e["value"] for e in v.get("extra") or [] if e["label"] == key[6:]), "")
    if key == "value":
        return f"{v['value']:.2f}".replace(".", ",") + " €"
    if key == "valid_until":
        until = _valid_until(v)
        return f"Gültig bis {until}" if until else ""
    return {"name": v.get("product_name"), "buyer": v.get("buyer_name"), "recipient": v.get("recipient_name"),
            "guest": v.get("guest_name"), "code": v.get("code"), "date": stamp, "custom": element.get("text")}.get(key) or ""


def _draw_text(d: ImageDraw.ImageDraw, image_size: tuple, element: dict, text: str) -> None:
    """Ein Textelement zeichnen. x ist der linke Rand (bei `center` die Mitte), y die Oberkante.
    Zu lange Texte werden verkleinert, damit sie nicht aus dem Bild laufen."""
    if not text:
        return
    iw, ih = image_size
    size = max(8, int(iw * element["size"] / 100))
    x = iw * element["x"] / 100
    middle = ih * element["y"] / 100 + size / 2
    center = element.get("center")
    max_w = 2 * min(x, iw - x) if center else iw - x
    font = _font(size, element.get("bold"))
    while size > 8 and d.textlength(text, font=font) > max_w:
        size = max(8, int(size * 0.92))
        font = _font(size, element.get("bold"))
    d.text((x, middle), text, font=font, fill=element["color"], anchor="mm" if center else "lm")


def _paste_image(img: Image.Image, path: str, element: dict) -> None:
    """Eingefügtes Bild (mit Transparenz) auf die Vorlage setzen; es wird höchstens so hoch wie die Vorlage."""
    if not os.path.exists(path):
        return
    with Image.open(path) as source:
        overlay = source.convert("RGBA")
    iw, ih = img.size
    scale = min(iw * element["w"] / 100 / overlay.width, ih / overlay.height)
    overlay = overlay.resize((max(1, round(overlay.width * scale)), max(1, round(overlay.height * scale))), Image.LANCZOS)
    img.paste(overlay, (int(iw * element["x"] / 100), int(ih * element["y"] / 100)), overlay)


def _draw_shape(img: Image.Image, element: dict) -> None:
    iw, ih = img.size
    x, y = iw * element["x"] / 100, ih * element["y"] / 100
    w = max(1.0, iw * element["w"] / 100)
    if element["kind"] in SYMBOLS:
        _draw_symbol(img, element["kind"], x, y, w, element["color"])
        return
    d = ImageDraw.Draw(img)
    box = [x, y, x + w - 1, y + max(1.0, ih * element["h"] / 100) - 1]
    if element["kind"] == "ellipse":
        d.ellipse(box, fill=element["color"])
    else:
        d.rectangle(box, fill=element["color"])


def render_on_template(v: dict, template_path: str, layout: dict) -> Image.Image:
    """Schreibt die Gutscheindaten auf ein hochgeladenes Hintergrundbild: eine Tabelle (graue Zellen, Beschriftung
    links, Wert rechts), einzelne frei platzierte Texte, eingefügte Bilder und einen QR-Code. Alle Positionen und
    Größen kommen als Prozent der Bildgröße aus `layout`."""
    img = Image.open(template_path).convert("RGB")
    if layout.get("bg"):  # Hintergrundfarbe statt Bild
        img = Image.new("RGB", img.size, layout["bg"])
    for element in layout.get("shapes") or []:
        _draw_shape(img, element)
    # Dann die Bilder, damit Texte und QR-Code darüber liegen
    for element in layout.get("images") or []:
        _paste_image(img, os.path.join(os.path.dirname(template_path), element["file"]), element)
    d = ImageDraw.Draw(img)
    iw, ih = img.size
    created = v.get("created_at")
    stamp = created.strftime("%d.%m.%Y") if hasattr(created, "strftime") else ""
    rows = [("Ausstellungsdatum:", stamp)]
    rows += [(f"{e['label']}:", e["value"]) for e in v.get("extra") or []]
    rows.append(("Gutscheinnummer:", v["code"]))

    x = int(iw * layout["x"] / 100)
    y = int(ih * layout["y"] / 100)
    w = int(iw * layout["w"] / 100)
    row_h = max(24, int(w * 0.075))
    label_w = int(w * 0.46)
    font = _font(int(row_h * 0.46))
    cell = layout.get("table_bg") or "#d9d9d9"
    ink = layout.get("table_color") or "#0f172a"
    for i, (label, value) in enumerate(rows if layout.get("table", True) else []):
        top = y + i * row_h
        d.rectangle([x, top, x + label_w - 3, top + row_h - 3], fill=cell)
        d.rectangle([x + label_w, top, x + w, top + row_h - 3], fill=cell)
        d.text((x + row_h * 0.25, top + (row_h - 3) / 2), label, font=font, fill=ink, anchor="lm")
        d.text((x + label_w + row_h * 0.25, top + (row_h - 3) / 2), value, font=_fit(d, value, w - label_w - row_h // 2, int(row_h * 0.46), True),
               fill=ink, anchor="lm")

    for element in layout.get("texts") or []:
        _draw_text(d, img.size, element, _text_value(v, element, stamp))

    qr_size = int(iw * layout.get("qr_size", 0) / 100)
    if qr_size >= 40:
        qr = qrcode.QRCode(border=1, box_size=10, error_correction=qrcode.constants.ERROR_CORRECT_M)
        qr.add_data(v["code"])
        qr.make(fit=True)
        qr_img = qr.make_image(fill_color="black", back_color="white").convert("RGB").resize((qr_size, qr_size), Image.NEAREST)
        img.paste(qr_img, (int(iw * layout.get("qr_x", 0) / 100), int(ih * layout.get("qr_y", 0) / 100)))
    return img


def _render(v: dict, club_name: str, template: Optional[dict]) -> Image.Image:
    if template:
        return render_on_template(v, template["path"], template["layout"])
    return render_voucher(v, club_name)


def render_png(v: dict, club_name: str = "", template: Optional[dict] = None) -> bytes:
    buf = io.BytesIO()
    _render(v, club_name, template).save(buf, format="PNG")
    return buf.getvalue()


def _pdf_lossless(img: Image.Image, width_mm: float = 210) -> bytes:
    """Einseitiges PDF mit dem Bild als Flate-Stream. Pillow würde RGB als JPEG ablegen, das macht Linien und Schrift unscharf."""
    import zlib
    img = img.convert("RGB")
    w_pt = width_mm / 25.4 * 72
    h_pt = w_pt * img.height / img.width
    data = zlib.compress(img.tobytes(), 9)
    content = f"q {w_pt:.2f} 0 0 {h_pt:.2f} 0 0 cm /Im0 Do Q".encode()
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w_pt:.2f} {h_pt:.2f}] /Contents 4 0 R "
        f"/Resources << /XObject << /Im0 5 0 R >> >> >>".encode(),
        b"<< /Length %d >>\nstream\n" % len(content) + content + b"\nendstream",
        f"<< /Type /XObject /Subtype /Image /Width {img.width} /Height {img.height} /ColorSpace /DeviceRGB "
        f"/BitsPerComponent 8 /Filter /FlateDecode /Length {len(data)} >>\nstream\n".encode() + data + b"\nendstream",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for n, body in enumerate(objs, 1):
        offsets.append(len(out))
        out += f"{n} 0 obj\n".encode() + body + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode()
    for off in offsets:
        out += f"{off:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return bytes(out)


def render_pdf(v: dict, club_name: str = "", template: Optional[dict] = None) -> bytes:
    """PDF in Seitenbreite 210 mm (A5 quer bzw. A4 hochkant), unabhängig von der Pixelgröße des Hintergrunds."""
    return _pdf_lossless(_render(v, club_name, template))
