"""Wartungsmodus: Kasse und Handyseiten nehmen nichts Neues an, die Verwaltung bleibt nutzbar."""
import re
from typing import Optional
from fastapi.responses import JSONResponse
from api.core import _read_settings
from api.sessions import _get_session

DEFAULT_TEXT = "Die Kasse wird gerade gewartet. Bitte versuche es später noch einmal."

# Nur was etwas Neues beginnt. Statusabfragen und Abbrüche bleiben offen, damit eine laufende
# Kartenzahlung sauber zu Ende geht. /transaction prüft selbst (siehe transactions.py).
_BLOCKED = re.compile(r"^/(lock/open|fuel-receipts(/checkout)?|vouchers(/checkout|/redeem)?|sumup/checkout|transaction/checkout|sumup/topup/create"
                      r"|tank-api/receipts|fest-api/(join|checkout|sales(/\d+/void)?)|konto-api/(login|pin|topup|disputes))$")

def message(authorization: Optional[str]) -> Optional[str]:
    """Hinweistext, wenn dieser Aufruf gesperrt ist, sonst None. Angemeldete Benutzer der Verwaltung dürfen weiter."""
    settings = _read_settings()
    if not settings.get("maintenance_enabled") or _get_session(authorization):
        return None
    return str(settings.get("maintenance_text") or "").strip() or DEFAULT_TEXT

async def block_during_maintenance(request, call_next):
    if request.method == "POST" and _BLOCKED.match(request.url.path):
        text = message(request.headers.get("authorization"))
        if text:
            return JSONResponse(status_code=503, content={"detail": text})
    return await call_next(request)
