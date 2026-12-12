"""SumUp API client – terminal and web checkout support."""
import io
import logging
import os
import uuid

import requests

logger = logging.getLogger("kantine")

SUMUP_API = "https://api.sumup.com"

_STATUS_MAP = {
    "SUCCESSFUL": "PAID",
    "PAID":       "PAID",
    "FAILED":     "FAILED",
    "EXPIRED":    "EXPIRED",
    "CANCELLED":  "FAILED",
    "PENDING":    "PENDING",
}


def _get_token() -> str:
    return os.getenv("SUMUP_API_KEY", "")


def _normalize_status(raw: str) -> str:
    return _STATUS_MAP.get(str(raw).upper(), "PENDING")


def create_terminal_checkout(amount_eur: float, description: str = "Kantinenkauf") -> dict:
    """Push payment to the configured SumUp terminal. Returns API response with normalized status."""
    token = _get_token()
    merchant_code = os.getenv("SUMUP_MERCHANT_CODE", "")
    terminal_id   = os.getenv("SUMUP_TERMINAL_ID", "")
    if not merchant_code or not terminal_id:
        raise ValueError("SUMUP_MERCHANT_CODE und SUMUP_TERMINAL_ID müssen konfiguriert sein")
    resp = requests.post(
        f"{SUMUP_API}/v0.1/merchants/{merchant_code}/readers/{terminal_id}/checkout",
        json={
            "total_amount": {
                "value":      round(amount_eur * 100),
                "minor_unit": 2,
                "currency":   "EUR",
            },
            "description": description,
        },
        headers={"Authorization": f"Bearer {token}"},
        timeout=15,
    )
    resp.raise_for_status()
    raw = resp.json()
    client_transaction_id = raw.get("data", {}).get("client_transaction_id", "")
    return {"id": client_transaction_id, "status": "PENDING"}


def get_terminal_checkout_status(checkout_id: str) -> str:
    """Poll terminal checkout status via Transactions API. Returns PENDING | PAID | FAILED | EXPIRED."""
    token = _get_token()
    resp = requests.get(
        f"{SUMUP_API}/v0.1/me/transactions/history",
        params={"limit": 10, "order": "descending"},
        headers={"Authorization": f"Bearer {token}"},
        timeout=10,
    )
    if resp.status_code == 404:
        return "PENDING"
    resp.raise_for_status()
    items = resp.json().get("items", [])
    for tx in items:
        if tx.get("client_transaction_id") == checkout_id:
            return _normalize_status(tx.get("status", "PENDING"))
    return _lookup_transaction_status(checkout_id)


def _lookup_transaction_status(client_transaction_id: str) -> str:
    """Sucht genau diese Zahlung, falls sie nicht mehr unter den letzten Umsätzen steht (Server war länger aus)."""
    merchant_code = os.getenv("SUMUP_MERCHANT_CODE", "")
    if not merchant_code:
        return "PENDING"
    try:
        resp = requests.get(
            f"{SUMUP_API}/v2.1/merchants/{merchant_code}/transactions",
            params={"client_transaction_id": client_transaction_id},
            headers={"Authorization": f"Bearer {_get_token()}"},
            timeout=10,
        )
        if resp.status_code != 200:
            return "PENDING"
        return _normalize_status(resp.json().get("status", "PENDING"))
    except Exception as exc:
        logger.warning(f"SumUp-Suche nach Zahlung fehlgeschlagen: {exc}")
        return "PENDING"


def terminate_terminal_checkout() -> None:
    """Cancel the active checkout on the configured SumUp terminal."""
    token         = _get_token()
    merchant_code = os.getenv("SUMUP_MERCHANT_CODE", "")
    terminal_id   = os.getenv("SUMUP_TERMINAL_ID", "")
    resp = requests.post(
        f"{SUMUP_API}/v0.1/merchants/{merchant_code}/readers/{terminal_id}/terminate",
        headers={"Authorization": f"Bearer {token}"},
        timeout=10,
    )
    if resp.status_code not in (200, 204, 404):
        resp.raise_for_status()


def create_web_checkout(amount_eur: float, description: str = "Kantinenkauf") -> dict:
    """Create a SumUp web checkout (payment link / QR). Returns API response including checkout_url."""
    token         = _get_token()
    merchant_code = os.getenv("SUMUP_MERCHANT_CODE", "")
    resp = requests.post(
        f"{SUMUP_API}/v0.1/checkouts",
        json={
            "checkout_reference": str(uuid.uuid4()),
            "amount":             round(amount_eur, 2),
            "currency":           "EUR",
            "description":        description,
            "merchant_code":      merchant_code,
            "hosted_checkout":    {"enabled": True},
        },
        headers={"Authorization": f"Bearer {token}"},
        timeout=15,
    )
    resp.raise_for_status()
    data        = resp.json()
    checkout_id = data.get("id", "")
    checkout_url = data.get("hosted_checkout_url") or f"https://checkout.sumup.com/pay/{checkout_id}"
    data["checkout_url"] = checkout_url
    return data


def get_web_checkout_status(checkout_id: str) -> str:
    """Poll web checkout status. Returns PENDING | PAID | FAILED | EXPIRED."""
    token = _get_token()
    resp  = requests.get(
        f"{SUMUP_API}/v0.1/checkouts/{checkout_id}",
        headers={"Authorization": f"Bearer {token}"},
        timeout=10,
    )
    resp.raise_for_status()
    return _normalize_status(resp.json().get("status", "PENDING"))


def deactivate_web_checkout(checkout_id: str) -> bool:
    """Macht einen offenen Zahlungslink ungültig. False, wenn SumUp ihn schon verarbeitet hat (bezahlt)."""
    resp = requests.delete(
        f"{SUMUP_API}/v0.1/checkouts/{checkout_id}",
        headers={"Authorization": f"Bearer {_get_token()}"},
        timeout=10,
    )
    if resp.status_code == 409:
        return False
    resp.raise_for_status()
    return True


def make_qr_png(url: str) -> bytes:
    """Return a QR-code PNG for *url* as raw bytes."""
    import qrcode  # lazy import – only needed for web checkouts
    qr = qrcode.QRCode(version=1, box_size=10, border=2)
    qr.add_data(url)
    qr.make(fit=True)
    img = qr.make_image(fill_color="#1e293b", back_color="white")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()
