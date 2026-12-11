"""QR-Codes, mit denen ein Handy eine Seite der Kantine öffnet (Feste, Tankstelle)."""
import base64
import io
import re
import socket
from typing import Optional
from urllib.parse import urlsplit

from fastapi import HTTPException

_ORIGIN = re.compile(r"https?://[A-Za-z0-9.\-\[\]:]{1,200}")


def _lan_ip() -> Optional[str]:
    try:
        # Es wird nichts gesendet; das System verrät so nur die eigene Adresse im Netz
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))
            ip = s.getsockname()[0]
    except OSError:
        return None
    return None if ip.startswith("127.") else ip


def phone_origin(origin: str) -> tuple:
    """Adresse für den QR-Code. Läuft das Admin-Panel direkt am Pi (localhost), wäre diese
    Adresse für ein Handy nutzlos – dann steht dort die Adresse des Pi im WLAN.
    Rückgabe: (Adresse, für Handys erreichbar)."""
    if not _ORIGIN.fullmatch(origin or ""):
        raise HTTPException(status_code=400, detail="Ungültige Adresse")
    parts = urlsplit(origin)
    if parts.hostname not in ("localhost", "127.0.0.1", "::1"):
        return origin, True
    ip = _lan_ip()
    if not ip:
        return origin, False
    return f"{parts.scheme}://{ip}" + (f":{parts.port}" if parts.port else ""), True


def qr_link(origin: str, path: str) -> dict:
    """{url, reachable, qr_image} für `path` unter der vom Handy erreichbaren Adresse."""
    base, reachable = phone_origin(origin)
    url = base + path
    import qrcode
    buf = io.BytesIO()
    qrcode.make(url, border=2).save(buf, format="PNG")
    return {"url": url, "reachable": reachable,
            "qr_image": "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()}
