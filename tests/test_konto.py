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


def buy(client, admin, main, db, user):
    product = main.models.Product(name=f"Schorle {next(_names)}", category="Test", price=2.0)
    db.add(product)
    db.commit()
    res = client.post("/transaction", headers=admin, json={
        "user_id": user.id, "total": 2.0,
        "items": [{"product_id": product.id, "product_name": product.name, "price": 2.0, "amount": 1}]})
    assert res.status_code == 200, res.text
    return res.json()["transaction_id"]


def post(client, session, path, **body):
    return client.post(path, headers={**QR, "X-Konto-Session": session}, json=body)


def test_beanstanden_und_stornieren(client, admin, main, db, member):
    txn = buy(client, admin, main, db, member)
    session = login(client, member).json()["session"]
    assert post(client, session, "/konto-api/disputes", transaction_id=txn, reason="zu viel").status_code == 200
    assert post(client, session, "/konto-api/disputes", transaction_id=txn, reason="noch mal").status_code == 409
    assert statement(client, session).json()["entries"][0]["dispute"] == "open"
    found = [d for d in client.get("/disputes", headers=admin).json() if d["transaction_id"] == txn]
    assert found[0]["reason"] == "zu viel"
    assert client.post(f"/disputes/{found[0]['id']}/accept", headers=admin).status_code == 200
    assert statement(client, session).json()["balance"] == 10.0
    assert client.post(f"/disputes/{found[0]['id']}/reject", headers=admin).status_code == 404


def test_neue_buchung_mit_alter_nummer_erbt_keine_beanstandung(client, admin, main, db, member):
    txn = buy(client, admin, main, db, member)
    session = login(client, member).json()["session"]
    post(client, session, "/konto-api/disputes", transaction_id=txn, reason="falsch")
    client.delete(f"/transactions/{txn}", headers=admin)
    buy(client, admin, main, db, member)
    assert statement(client, session).json()["entries"][0]["dispute"] is None
    assert all(d["username"] != member.username for d in client.get("/disputes", headers=admin).json())


def test_fremde_buchung_nicht_beanstandbar(client, admin, main, db, member):
    other = main.models.User(username=f"Fremd {next(_names)}", pos_enabled=True, balance=10.0)
    db.add(other)
    db.commit()
    txn = buy(client, admin, main, db, other)
    session = login(client, member).json()["session"]
    assert post(client, session, "/konto-api/disputes", transaction_id=txn, reason="x").status_code == 404


def test_pin_aendern(client, member):
    session = login(client, member).json()["session"]
    elsewhere = login(client, member).json()["session"]
    assert post(client, session, "/konto-api/pin", current_pin="0000", new_pin="4321").status_code == 400
    assert post(client, session, "/konto-api/pin", current_pin="1234", new_pin="43").status_code == 400
    assert post(client, session, "/konto-api/pin", current_pin="1234", new_pin="4321").status_code == 200
    assert statement(client, session).status_code == 200
    assert statement(client, elsewhere).status_code == 403
    assert login(client, member).status_code == 401
    assert login(client, member, "4321").status_code == 200


def test_aufladen_nur_eigene_und_genau_einmal(client, member, settings, monkeypatch):
    from api import payments
    import sumup
    settings(sumup_enabled=True)
    ids = iter(f"co-{next(_names)}" for _ in range(20))
    monkeypatch.setattr(payments, "_DEMO_MODE", False)
    monkeypatch.setattr(sumup, "create_web_checkout", lambda amount, text: {"id": next(ids), "checkout_url": "https://pay"})
    monkeypatch.setattr(sumup, "get_web_checkout_status", lambda cid: "PAID")
    session = login(client, member).json()["session"]
    assert post(client, session, "/konto-api/topup", amount=900).status_code == 400
    checkout = post(client, session, "/konto-api/topup", amount=5).json()["checkout_id"]
    headers = {**QR, "X-Konto-Session": session}
    for _ in range(2):
        assert client.get(f"/konto-api/topup/{checkout}", headers=headers).json()["status"] == "PAID"
    assert statement(client, session).json()["balance"] == 15.0
    assert client.get("/konto-api/topup/fremd", headers=headers).status_code == 404


def test_beanstandung_schickt_mail(client, admin, member, main, db, settings, monkeypatch):
    import mailer
    sent = []
    monkeypatch.setattr(mailer, "is_configured", lambda: True)
    monkeypatch.setattr(mailer, "send_text", lambda to, subject, body, club="": sent.append((to, subject, body)))
    settings(notify_dispute=True)
    db.add(main.models.User(username=f"Kassenwart {next(_names)}", role="Verwalter", admin_enabled=True,
                            email="kasse@example.org"))
    db.commit()
    buy(client, admin, main, db, member)
    session = login(client, member).json()["session"]
    entry = statement(client, session).json()["entries"][0]
    res = client.post("/konto-api/disputes", headers={**QR, "X-Konto-Session": session},
                      json={"transaction_id": entry["id"], "reason": "War ich nicht"})
    assert res.status_code == 200
    [(to, subject, body)] = sent
    assert to == ["kasse@example.org"]
    assert member.username in subject
    assert "War ich nicht" in body and "Schorle" in body
