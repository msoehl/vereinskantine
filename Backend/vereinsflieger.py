import logging
import os
import hashlib
from datetime import datetime, timezone
from typing import Optional

import requests
from sqlalchemy.orm import Session

import models
from models import Product

logger = logging.getLogger("kantine")

_TIMEOUT = 15  # Sekunden – ohne Timeout hängt ein Export-Task bei Netzproblemen ewig


def _getenv(key: str) -> Optional[str]:
    """Liest Env-Variable, fällt auf alten VFL_-Präfix zurück (Rückwärtskompatibilität)."""
    return os.getenv(key) or os.getenv(key.replace("VEREINSFLIEGER_", "VFL_"))


def get_vereinsflieger_token() -> str:
    """Fetch an access token from the Vereinsflieger API and perform login."""
    base_url = "https://www.vereinsflieger.de/interface/rest"
    username = _getenv("VEREINSFLIEGER_USERNAME")
    password = _getenv("VEREINSFLIEGER_PASSWORD")
    appkey   = _getenv("VEREINSFLIEGER_APPKEY")
    cid      = _getenv("VEREINSFLIEGER_CID")

    if not all([username, password, appkey, cid]):
        raise Exception("[ERROR] Fehlende Vereinsflieger-Zugangsdaten (.env)")

    assert username is not None and password is not None and appkey is not None and cid is not None

    try:
        r = requests.get(f"{base_url}/auth/accesstoken", timeout=_TIMEOUT)
        r.raise_for_status()
        token = r.json().get("accesstoken")
        if not token:
            raise Exception("[ERROR] Kein Access-Token erhalten")
        logger.debug("Vereinsflieger Access-Token erhalten")
    except Exception as e:
        logger.error(f"Fehler beim Abrufen des Vereinsflieger-Tokens: {e}")
        raise

    login_payload = {
        "accesstoken": token,
        "username": username,
        "password": hashlib.md5(password.encode()).hexdigest(),
        "appkey": appkey,
        "cid": cid,
    }

    try:
        signin = requests.post(f"{base_url}/auth/signin", data=login_payload, timeout=_TIMEOUT)
        if signin.status_code != 200:
            raise Exception(f"[ERROR] Vereinsflieger-Login fehlgeschlagen: {signin.text}")

        signin_data = signin.json()
        updated_token = signin_data.get("accesstoken", token)
        logger.debug("Vereinsflieger Login erfolgreich")
    except Exception as e:
        logger.error(f"Fehler beim Vereinsflieger-Login: {e}")
        raise

    return updated_token


def export_sale(
    accesstoken: str,
    product_id: int,
    amount: int,
    price: float,
    memberid: int,
    comment: str,
    db: Session,
) -> None:
    """Send a sale record to Vereinsflieger."""
    product = db.query(Product).filter(Product.id == product_id).first()
    salestax = product.salestax if product else 7
    articleid = product.vereinsflieger_articleid if product else str(product_id)

    payload = {
        "accesstoken": accesstoken,
        "bookingdate": datetime.now(timezone.utc).date().isoformat(),
        "articleid": articleid,
        "amount": amount,
        "memberid": int(memberid),
        "comment": comment,
        "spid": int(_getenv("VEREINSFLIEGER_SPHERE") or "1"),
        "totalprice": price * amount,
        "salestax": salestax,
    }

    try:
        response = requests.post(
            "https://www.vereinsflieger.de/interface/rest/sale/add",
            json=payload,
            timeout=_TIMEOUT,
        )
        if response.status_code == 200:
            logger.debug(f"Vereinsflieger Export Antwort: {response.status_code}")
            return
        error = f"HTTP {response.status_code}: {response.text[:200]}"
    except Exception as e:
        error = str(e)
    # Fehlgeschlagene Buchung im Aktivitätsprotokoll sichtbar machen, damit sie nachgebucht werden kann
    name = product.name if product else f"Produkt {product_id}"
    logger.error(f"Vereinsflieger Export fehlgeschlagen ({name} x{amount}, Mitglied {memberid}): {error}")
    try:
        db.add(models.ActivityLog(
            action_type="export_error",
            entity_type="transaction",
            entity_name=name,
            description=f"Vereinsflieger-Export fehlgeschlagen: {name} x{amount} für Mitglied {memberid} – {error}",
            timestamp=models.get_local_now(),
        ))
        db.commit()
    except Exception as log_err:
        db.rollback()
        logger.error(f"Export-Fehler konnte nicht protokolliert werden: {log_err}")
