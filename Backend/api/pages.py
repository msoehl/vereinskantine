"""Ausgelieferte Seiten, Manifeste, Icons und Vereinslogo."""
import os
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, HTMLResponse
from typing import Optional
from api.core import web_path
from api.sessions import _require_administrator

router = APIRouter()


# index.html nie ungeprüft aus dem Browser-Cache nehmen – sonst lädt der Kiosk nach Updates das alte JS-Bundle
# (die Assets selbst haben Content-Hashes und dürfen gecacht werden)
_INDEX_HEADERS = {"Cache-Control": "no-cache"}

def branded_index(html: str) -> str:
    """Tab- und Home-Bildschirm-Symbol auf das hochgeladene Logo zeigen lassen. Die Version im Link
    (Änderungszeit der Logodatei) umgeht den Symbol-Cache des Browsers, der Symbole sonst sehr lange behält."""
    custom = _custom_logo_path()
    if not custom:
        return html
    v = int(os.path.getmtime(custom))
    if custom.endswith(".svg"):
        icon = f'<link rel="icon" type="image/svg+xml" href="/favicon.svg?v={v}" />'
    else:   # PNG/JPG: ein kleines PNG statt des Originals, das als SVG deklariert wäre
        icon = f'<link rel="icon" type="image/png" href="/favicon.png?v={v}" />'
    html = html.replace('<link rel="icon" type="image/svg+xml" href="/favicon.svg" />', icon)
    html = html.replace('<link rel="shortcut icon" href="/favicon.ico" />', f'<link rel="shortcut icon" href="/favicon.ico?v={v}" />')
    return html.replace('href="/apple-touch-icon.png"', f'href="/apple-touch-icon.png?v={v}"')

# index.html für /
@router.get("/")
async def serve_index():
    with open(os.path.join(web_path, "index.html"), encoding="utf-8") as f:
        return HTMLResponse(branded_index(f.read()), headers=_INDEX_HEADERS)

# Vereinslogo liegt außerhalb von frontend/ – das wird bei jedem Update/Build überschrieben
BRANDING_DIR = "branding"

_LOGO_TYPES = {".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg"}

# Ein SVG kann Skripte enthalten, die beim direkten Aufruf im Namen der Kantine liefen. Die Sandbox
# verhindert das auch dann, wenn die Prüfung beim Hochladen etwas übersieht.
_LOGO_HEADERS = {
    "Cache-Control": "no-cache",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; sandbox",
    "X-Content-Type-Options": "nosniff",
}

def _custom_logo_path() -> Optional[str]:
    for ext in _LOGO_TYPES:
        path = os.path.join(BRANDING_DIR, f"logo{ext}")
        if os.path.exists(path):
            return path
    return None

def _logo_response():
    custom = _custom_logo_path()
    if custom:
        media_type = _LOGO_TYPES[os.path.splitext(custom)[1]]
        # no-cache: ein neu hochgeladenes Logo soll ohne Browser-Cache-Leeren erscheinen
        return FileResponse(custom, media_type=media_type, headers=_LOGO_HEADERS)
    logo_path = os.path.join(web_path, "logo-icon.svg")
    if os.path.exists(logo_path):
        return FileResponse(logo_path, media_type="image/svg+xml")
    return FileResponse(os.path.join(web_path, "assets", "logo-icon.svg"), media_type="image/svg+xml")

def _raster_logo_response(size: int, fallback: str, media_type: str):
    """Eigenes PNG/JPG-Logo als quadratisches Symbol (Tab, Home-Bildschirm); SVG kann dafür nicht verwendet werden."""
    custom = _custom_logo_path()
    if custom and not custom.endswith(".svg"):
        try:
            import io
            from fastapi.responses import Response
            from PIL import Image
            img = Image.open(custom).convert("RGBA")
            img.thumbnail((size, size))
            canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
            canvas.paste(img, ((size - img.width) // 2, (size - img.height) // 2))
            buf = io.BytesIO()
            canvas.save(buf, "PNG")
            return Response(buf.getvalue(), media_type="image/png", headers=_LOGO_HEADERS)
        except Exception:
            pass
    return FileResponse(os.path.join(web_path, fallback), media_type=media_type)

@router.get("/logo-icon.svg")
async def serve_logo():
    return _logo_response()

# PWA: "Zum Home-Bildschirm" startet die Kasse im Vollbild (z.B. iPad als Kiosk)
@router.get("/manifest.webmanifest")
async def serve_manifest():
    return FileResponse(os.path.join(web_path, "manifest.webmanifest"), media_type="application/manifest+json", headers=_INDEX_HEADERS)

_PHONE_MANIFESTS = {"/tanken": "/manifest-tanken.webmanifest", "/fest": "/manifest-fest.webmanifest", "/konto": "/manifest-konto.webmanifest"}

@router.get("/manifest-tanken.webmanifest")
async def serve_manifest_tanken():
    return FileResponse(os.path.join(web_path, "manifest-tanken.webmanifest"), media_type="application/manifest+json", headers=_INDEX_HEADERS)

@router.get("/manifest-fest.webmanifest")
async def serve_manifest_fest():
    return FileResponse(os.path.join(web_path, "manifest-fest.webmanifest"), media_type="application/manifest+json", headers=_INDEX_HEADERS)

@router.get("/manifest-konto.webmanifest")
async def serve_manifest_konto():
    return FileResponse(os.path.join(web_path, "manifest-konto.webmanifest"), media_type="application/manifest+json", headers=_INDEX_HEADERS)

@router.get("/icon-{page}-{size}.png")
async def serve_phone_icon(page: str, size: int):
    if page not in ("fest", "tanken", "konto") or size not in (180, 512):
        raise HTTPException(status_code=404, detail="Not found")
    return FileResponse(os.path.join(web_path, f"icon-{page}-{size}.png"), media_type="image/png")

@router.get("/apple-touch-icon.png")
async def serve_apple_touch_icon():
    return _raster_logo_response(180, "apple-touch-icon.png", "image/png")

@router.get("/icon-512.png")
async def serve_icon_512():
    return _raster_logo_response(512, "icon-512.png", "image/png")

@router.get("/favicon.svg")
async def serve_favicon():
    return _logo_response()

@router.get("/favicon.png")
async def serve_favicon_png():
    return _raster_logo_response(128, "apple-touch-icon.png", "image/png")

@router.get("/favicon.ico")
async def serve_favicon_ico():
    if _custom_logo_path() and not _custom_logo_path().endswith(".svg"):
        return _raster_logo_response(64, "favicon.ico", "image/x-icon")
    ico_path = os.path.join(web_path, "favicon.ico")
    if os.path.exists(ico_path):
        return FileResponse(ico_path, media_type="image/x-icon")
    return _logo_response()

@router.get("/admin/logo")
def logo_status(_: str = Depends(_require_administrator)):
    return {"custom": _custom_logo_path() is not None}

@router.delete("/admin/logo")
def delete_logo(_: str = Depends(_require_administrator)):
    """Eigenes Logo entfernen; danach gilt wieder das Standardlogo."""
    while path := _custom_logo_path():
        os.remove(path)
    return {"status": "ok"}

@router.post("/admin/logo")
async def upload_logo(file: UploadFile = File(...), _: str = Depends(_require_administrator)):
    import re as _re
    ext = os.path.splitext(file.filename or "")[1].lower()
    if ext not in _LOGO_TYPES:
        raise HTTPException(status_code=400, detail="Nur SVG, PNG und JPG erlaubt.")
    contents = await file.read()
    if len(contents) > 25 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Datei zu groß (max. 25 MB).")
    if ext == ".svg":
        svg_text = contents.decode("utf-8", errors="ignore").lower()
        if _re.search(r"<([\w.-]+:)?(script|foreignobject)|javascript:|\son[a-z]+\s*=", svg_text):
            raise HTTPException(status_code=400, detail="SVG enthält unzulässige Inhalte.")
    else:
        try:
            from PIL import Image
            import io as _io
            Image.open(_io.BytesIO(contents)).verify()
        except Exception:
            raise HTTPException(status_code=400, detail="Ungültige oder beschädigte Bilddatei.")
    os.makedirs(BRANDING_DIR, exist_ok=True)
    for old_ext in _LOGO_TYPES:  # Logo in anderem Format ersetzen
        old_path = os.path.join(BRANDING_DIR, f"logo{old_ext}")
        if old_ext != ext and os.path.exists(old_path):
            os.remove(old_path)
    with open(os.path.join(BRANDING_DIR, f"logo{ext}"), "wb") as f:
        f.write(contents)
    return {"status": "ok"}
