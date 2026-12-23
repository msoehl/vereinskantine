"""Demo-Modus: Die Zugangsdaten der Demo sind öffentlich. Was den Server steuert, Zugangsdaten setzt
oder fremde Besucher sichtbar macht, ist deshalb gesperrt. E-Mails verschickt die Demo nie (mailer.py)."""
import re
from fastapi.responses import JSONResponse
from api.core import _DEMO_MODE

# Konten, mit denen sich alle Besucher anmelden
DEMO_ACCOUNTS = ("admin", "max.mustermann")
BLOCKED_TEXT = "In der Demo ist das gesperrt."

_BLOCKED = re.compile(r"(POST /env|GET /env/reveal/.*|GET /logs/backend|POST /admin/(stop|restart|restart-kiosk|trigger-update))")

async def block_in_demo(request, call_next):
    if _DEMO_MODE and _BLOCKED.fullmatch(f"{request.method} {request.url.path}"):
        return JSONResponse(status_code=403, content={"detail": BLOCKED_TEXT})
    return await call_next(request)
