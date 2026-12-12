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


def send_sale(accesstoken: str, fields: dict) -> Optional[str]:
    """Legt einen Verkauf an (sale/add). Gibt None bei Erfolg, sonst die Fehlermeldung zurück."""
    try:
        response = requests.post("https://www.vereinsflieger.de/interface/rest/sale/add",
                                 json={"accesstoken": accesstoken, **fields}, timeout=_TIMEOUT)
        if response.status_code == 200:
            return None
        return f"HTTP {response.status_code}: {response.text[:200]}"
    except Exception as e:
        return str(e)


def current_prices(prices, today: Optional[str] = None) -> list:
    """Die heute gültigen Einträge aus der Preisliste eines Artikels, günstigster zuerst. Gilt keiner,
    dann die des zuletzt gültigen, bei nur künftigen Preisen die des nächsten. Mehrere Einträge mit
    gleichem Beginn (Mitglieder- und Gastpreis) kommen alle zurück. Leer, wenn es keinen Preis gibt."""
    today = today or datetime.now().date().isoformat()
    if isinstance(prices, dict):
        prices = list(prices.values())
    entries = [p for p in prices or [] if isinstance(p, dict) and p.get("unitprice") not in (None, "")]
    if not entries:
        return []

    def day(p: dict, key: str) -> str:
        value = str(p.get(key) or "")[:10]
        return "" if value.startswith("0000") else value

    def price(p: dict) -> float:
        try:
            return float(str(p["unitprice"]).replace(",", "."))
        except ValueError:
            return 0.0

    started = [p for p in entries if day(p, "validfrom") <= today]
    valid = [p for p in started if not day(p, "validto") or day(p, "validto") >= today]
    if valid or started:
        pool = valid or started
        newest = max(day(p, "validfrom") for p in pool)
    else:
        pool = entries
        newest = min(day(p, "validfrom") for p in pool)
    return sorted((p for p in pool if day(p, "validfrom") == newest), key=price)


def current_price(prices, today: Optional[str] = None) -> Optional[dict]:
    """Der heute gültige Eintrag (bei mehreren gleichzeitigen der günstigste). None, wenn es keinen Preis gibt."""
    found = current_prices(prices, today)
    return found[0] if found else None


def guest_price_entry(prices, today: Optional[str] = None) -> Optional[dict]:
    """Zweiter, teurerer Preis desselben Artikels = Gastpreis. None, wenn es nur einen Preis gibt."""
    found = current_prices(prices, today)
    if len(found) > 1 and str(found[-1]["unitprice"]) != str(found[0]["unitprice"]):
        return found[-1]
    return None


def export_fuel_sale(accesstoken: str, articleid: str, liters: float, memberid, comment: str,
                     callsign: str = "", spid: int = 0, counter: Optional[float] = None,
                     bookingdate: Optional[str] = None) -> Optional[str]:
    """Bucht einen Tankbeleg als Verkauf in Vereinsflieger. Preis und MwSt fehlen absichtlich:
    Vereinsflieger berechnet sie aus dem Artikel. Gibt None bei Erfolg, sonst die Fehlermeldung zurück."""
    payload = {
        "accesstoken": accesstoken,
        "bookingdate": bookingdate or datetime.now(timezone.utc).date().isoformat(),
        "articleid": articleid,
        "amount": liters,
        "callsign": callsign,
        "comment": comment,
        "spid": spid,
    }
    buyer = str(memberid)  # Vereinsflieger nimmt hier die Mitgliedsnummer; eine uid wird ignoriert
    payload["memberid"] = int(buyer) if buyer.isdigit() else buyer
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
