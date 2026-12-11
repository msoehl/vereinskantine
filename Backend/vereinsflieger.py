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


def export_fuel_sale(accesstoken: str, articleid: str, liters: float, memberid: int, comment: str,
                     callsign: str = "", spid: int = 0, counter: Optional[float] = None,
                     bookingdate: Optional[str] = None) -> Optional[str]:
    """Bucht einen Tankbeleg als Verkauf in Vereinsflieger. Preis und MwSt fehlen absichtlich:
    Vereinsflieger berechnet sie aus dem Artikel. Gibt None bei Erfolg, sonst die Fehlermeldung zurück."""
    payload = {
        "accesstoken": accesstoken,
        "bookingdate": bookingdate or datetime.now(timezone.utc).date().isoformat(),
        "articleid": articleid,
        "amount": liters,
        "memberid": int(memberid),
        "callsign": callsign,
        "comment": comment,
        "spid": spid,
    }
    if counter is not None:
        payload["counter"] = counter
    try:
        response = requests.post("https://www.vereinsflieger.de/interface/rest/sale/add", json=payload, timeout=_TIMEOUT)
        if response.status_code == 200:
            return None
        return f"HTTP {response.status_code}: {response.text[:200]}"
    except Exception as e:
        return str(e)


def _as_list(raw) -> list:
    """Vereinsflieger liefert Listen als Objekt mit Nummern als Schlüssel."""
    items = list(raw.values()) if isinstance(raw, dict) else raw
    return [a for a in items if isinstance(a, dict)]


def fetch_sales(accesstoken: str, datefrom: str, dateto: str) -> list:
    """Verkäufe eines Zeitraums (sale/list/daterange, Leistungsdatum)."""
    r = requests.post("https://www.vereinsflieger.de/interface/rest/sale/list/daterange",
                      data={"accesstoken": accesstoken, "datefrom": datefrom, "dateto": dateto}, timeout=60)
    r.raise_for_status()
    return _as_list(r.json())


def fetch_articles(accesstoken: str) -> list:
    """Artikelliste (articles/list)."""
    r = requests.post("https://www.vereinsflieger.de/interface/rest/articles/list",
                      data={"accesstoken": accesstoken}, timeout=30)
    r.raise_for_status()
    return _as_list(r.json())


def _post_voucher(path: str, data: dict) -> Optional[str]:
    """Gibt None bei Erfolg, sonst die Fehlermeldung zurück."""
    try:
        response = requests.post(f"https://www.vereinsflieger.de/interface/rest/voucher/{path}", data=data, timeout=_TIMEOUT)
        if response.status_code == 200:
            return None
        return f"HTTP {response.status_code}: {response.text[:200]}"
    except Exception as e:
        return str(e)


def add_voucher(accesstoken: str, fields: dict) -> Optional[str]:
    """Legt einen Gutschein in der Vereinsflieger-Gutscheinverwaltung an (voucher/add)."""
    return _post_voucher("add", {"accesstoken": accesstoken, **fields})


def set_voucher_status(accesstoken: str, voucherid: str, status: int) -> Optional[str]:
    """Ändert den Status eines Gutscheins (voucher/changestatus).
    Status: 1 Erstellt, 2 Aktiviert, 3 Eingelöst, 4 Abgelaufen, 5 Storniert, 6 Teilweise eingelöst."""
    return _post_voucher("changestatus", {"accesstoken": accesstoken, "voucherid": voucherid, "status": status})


def fetch_voucher_ids(accesstoken: str) -> set:
    """Gutscheinnummern, die es in Vereinsflieger schon gibt (voucher/list)."""
    r = requests.post("https://www.vereinsflieger.de/interface/rest/voucher/list",
                      data={"accesstoken": accesstoken}, timeout=60)
    r.raise_for_status()
    return {str(v.get("voucherid")) for v in _as_list(r.json())}
