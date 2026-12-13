"""Handy-Ansicht: eigene Daten nur mit QR-Code und PIN."""
import itertools

import pytest
from passlib.context import CryptContext

pwd_context = CryptContext(schemes=["pbkdf2_sha256"])
_names = itertools.count()
QR = {"X-Konto-Token": "qr"}


@pytest.fixture
def member(main, db, settings):
    from api import member_phone
    member_phone._fails.clear()
    member_phone._member_sessions.clear()
    settings(member_phone_token="qr", balance_enabled=True)
    user = main.models.User(username=f"Konto {next(_names)}", pos_enabled=True, balance=10.0,
                            kassen_pin=pwd_context.hash("1234"))
    db.add(user)
    db.commit()
    return user


def login(client, user, pin="1234"):
    return client.post("/konto-api/login", headers=QR, json={"user_id": user.id, "pin": pin})


def statement(client, session):
    return client.get("/konto-api/statement", headers={**QR, "X-Konto-Session": session})


def test_zeigt_guthaben_und_buchungen(client, admin, member):
    assert client.post(f"/users/{member.id}/balance", headers=admin, json={"amount": 5}).status_code == 200
    data = statement(client, login(client, member).json()["session"]).json()
    assert data["balance"] == 15.0
    assert [e["amount"] for e in data["entries"]] == [5.0]


def test_ohne_oder_mit_altem_qr_code(client, member, settings):
    session = login(client, member).json()["session"]
    assert client.get("/konto-api/members?q=Konto").status_code == 401
    settings(member_phone_token="")
    assert client.get("/konto-api/members?q=Konto", headers={"X-Konto-Token": ""}).status_code == 401
    assert statement(client, session).status_code == 401


def test_falscher_pin_und_fremde_sitzung(client, member):
    assert login(client, member, "0000").status_code == 401
    assert statement(client, "erfunden").status_code == 403


def test_pin_zuruecksetzen_beendet_die_sitzung(client, admin, member):
    session = login(client, member).json()["session"]
    client.post("/kasse/reset-pin", headers=admin, json={"user_id": member.id})
    assert statement(client, session).status_code == 403


def test_sitzung_ist_kein_admin_zugang(client, member):
    session = login(client, member).json()["session"]
    assert client.get("/users", headers={"Authorization": f"Bearer {session}"}).status_code == 401


def test_viele_fehlversuche_sperren_das_geraet(client, member):
    from api import member_phone
    member_phone._fails["testclient"] = [__import__("time").time()] * member_phone._MAX_FAILS
    assert login(client, member).status_code == 429


def test_qr_token_steht_nicht_in_den_oeffentlichen_einstellungen(client, member):
    assert "member_phone_token" not in client.get("/settings").json()
