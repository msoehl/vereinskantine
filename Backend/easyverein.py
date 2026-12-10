import logging
import os
from datetime import date
from typing import List

import requests
from sqlalchemy.orm import Session

import models
from models import User

logger = logging.getLogger("kantine")

EV_BASE_URL = "https://easyverein.com/api/v2.0"


def _ev_headers() -> dict:
    api_key = os.getenv("EV_API_KEY", "")
    if not api_key:
        raise Exception("EV_API_KEY nicht konfiguriert")
    return {"Authorization": f"Bearer {api_key}", "Accept": "application/json"}


def test_ev_connection() -> dict:
    """Teste die easyVerein-Verbindung. Gibt {'ok': True, 'name': ...} zurück."""
    resp = requests.get(f"{EV_BASE_URL}/my-member", headers=_ev_headers(), timeout=8)
    resp.raise_for_status()
    data = resp.json()
    contact = data.get("contactDetails") or {}
    name = f"{contact.get('firstName', '')} {contact.get('lastName', '')}".strip()
    return {"ok": True, "name": name or "Verbunden"}


def import_users_from_ev(db: Session) -> List[str]:
    """Importiert aktive Mitglieder aus easyVerein.

    Bereits existierende Benutzernamen werden übersprungen.
    """
    headers = _ev_headers()
    created_users: List[str] = []
    limit = 100
    offset = 0

    while True:
        resp = requests.get(
            f"{EV_BASE_URL}/member",
            headers=headers,
            params={"limit": limit, "offset": offset, "query": "{id,membershipNumber,isActive,contactDetails{firstName,lastName}}"},
            timeout=15,
        )
        resp.raise_for_status()
        data = resp.json()

        # API gibt entweder eine Liste oder ein Objekt mit "results" zurück
        if isinstance(data, dict):
            members = data.get("results", [])
            total = data.get("count", 0)
        elif isinstance(data, list):
            members = data
            total = len(data)
        else:
            break

        for m in members:
            if not isinstance(m, dict):
                continue
            # Nur aktive Mitglieder
            if m.get("isActive") is False:
                continue
            contact = m.get("contactDetails") or {}
            firstname = (contact.get("firstName") or "").strip()
            lastname = (contact.get("lastName") or "").strip()
            if not firstname or not lastname:
                continue
            username = f"{firstname} {lastname}"
            ev_memberid = m.get("id")
            if not ev_memberid:
                continue
            if db.query(User).filter_by(username=username).first():
                continue
            user = User(
                username=username,
                rfid=None,
                password=None,
                ext_memberid=ev_memberid,
            )
            db.add(user)
            db.flush()  # gleichnamige Mitglieder sonst doppelt → IntegrityError beim Commit
            created_users.append(username)

        db.commit()

        offset += limit
        # Abbruch wenn weniger als limit zurückgegeben wurde (letzte Seite)
        if isinstance(data, list) or len(members) < limit or offset >= total:
            break

    return created_users


def export_booking_entry(ev_member_id: int, amount: float, description: str, booking_date: date) -> None:
    """Erstellt einen Buchungseintrag in easyVerein für einen Kantinenkauf.

    amount: Betrag in Euro (positiv = Einnahme für den Verein).
    """
    headers = {**_ev_headers(), "Content-Type": "application/json"}
    payload: dict = {
        "amount": round(amount, 2),
        "description": description,
        "bookingDate": booking_date.isoformat(),
        "member": f"/api/v2.0/member/{ev_member_id}/",
    }
    cost_center = os.getenv("EV_COST_CENTER", "").strip()
    if cost_center:
        payload["cashierAccount"] = cost_center

    resp = requests.post(
        f"{EV_BASE_URL}/booking-entry/",
        headers=headers,
        json=payload,
        timeout=10,
    )
    resp.raise_for_status()
