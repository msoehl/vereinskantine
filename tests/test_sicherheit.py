"""Login-Sperre, Vereinslogo und Preisprüfung."""
import time
from concurrent.futures import ThreadPoolExecutor

import pytest


def test_login_sperre_bei_gleichzeitigen_anfragen(main, client, monkeypatch):
    from api import auth
    checked = []

    def slow_verify(password, stored_hash):
        checked.append(password)
        time.sleep(0.2)
        return False

    db = main.SessionLocal()
    db.add(main.models.User(username="sperrtest", password="x", role="Administrator", pos_enabled=False))
    db.commit()
    db.close()
    monkeypatch.setattr(auth, "_verify_password", slow_verify)
    auth._login_attempts.clear()
    try:
        with ThreadPoolExecutor(20) as pool:
            codes = list(pool.map(
                lambda i: client.post("/login", json={"username": "sperrtest", "password": str(i)}).status_code,
                range(20)))
        assert len(checked) == auth._LOGIN_MAX_ATTEMPTS
        assert codes.count(429) == 20 - auth._LOGIN_MAX_ATTEMPTS
    finally:
        auth._login_attempts.clear()


@pytest.mark.parametrize("element", ["script", "s:script", "s:foreignObject"])
def test_logo_mit_skript_wird_abgelehnt(client, admin, element):
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:s="http://www.w3.org/2000/svg"><{element}/></svg>'
    r = client.post("/admin/logo", files={"file": ("logo.svg", svg, "image/svg+xml")}, headers=admin)
    assert r.status_code == 400


def test_logo_wird_in_der_sandbox_ausgeliefert(app_dir, client, admin):
    svg = '<svg xmlns="http://www.w3.org/2000/svg"/>'
    assert client.post("/admin/logo", files={"file": ("logo.svg", svg, "image/svg+xml")}, headers=admin).status_code == 200
    try:
        assert "sandbox" in client.get("/logo-icon.svg").headers["content-security-policy"]
    finally:
        (app_dir / "branding" / "logo.svg").unlink()


@pytest.mark.parametrize("price", [-0.005, 0.004])
def test_abweichender_preis_wird_abgelehnt(main, client, admin, db, price):
    name = f"Preisprobe {price}"
    user = main.models.User(username=name, pos_enabled=True)
    product = main.models.Product(name=name, price=0.0, category="Snacks")
    db.add_all([user, product])
    db.commit()
    amount = 1_000_000
    r = client.post("/transaction", headers=admin, json={
        "user_id": user.id, "total": price * amount,
        "items": [{"product_id": product.id, "product_name": name, "price": price, "amount": amount}]})
    assert r.status_code == 400


def test_logo_entfernen(app_dir, client, admin):
    svg = b'<svg xmlns="http://www.w3.org/2000/svg"/>'
    assert client.post("/admin/logo", files={"file": ("logo.svg", svg, "image/svg+xml")}, headers=admin).status_code == 200
    assert client.get("/admin/logo", headers=admin).json() == {"custom": True}
    assert client.delete("/admin/logo", headers=admin).status_code == 200
    assert client.get("/admin/logo", headers=admin).json() == {"custom": False}
    assert not (app_dir / "branding" / "logo.svg").exists()


def test_pin_sperre_steigt_und_sperrt_dauerhaft(main, monkeypatch):
    from fastapi import HTTPException
    from api import kasse
    now = [1000.0]
    monkeypatch.setattr(kasse.time, "time", lambda: now[0])
    monkeypatch.setattr(kasse.pwd_context, "verify", lambda pin, stored: pin == "1234")
    kasse._pin_attempts.clear()

    def attempt(pin, stored="hash"):
        try:
            kasse._check_pin_with_lockout(1, pin, stored, "Falscher PIN")
            return 200
        except HTTPException as e:
            return e.status_code

    try:
        for pause in (60, 300, 900, None):
            assert [attempt("0000") for _ in range(5)] == [401] * 5
            assert attempt("1234") == 429
            now[0] += pause or 10 ** 6
        assert attempt("1234") == 429                      # 20 Fehlversuche: auch Warten hilft nicht
        assert attempt("1234", stored="neu") == 200        # zurückgesetzter PIN zählt neu
    finally:
        kasse._pin_attempts.clear()


@pytest.mark.parametrize("method,path", [("post", "/env"), ("get", "/env/reveal/SMTP_PASSWORD"), ("get", "/logs/backend"),
                                         ("post", "/admin/stop"), ("post", "/admin/restart"),
                                         ("post", "/admin/restart-kiosk"), ("post", "/admin/trigger-update")])
def test_demo_sperrt_serverfunktionen(client, admin, monkeypatch, method, path):
    from api import demo
    monkeypatch.setattr(demo, "_DEMO_MODE", True)
    assert client.request(method, path, headers=admin, **({"json": {}} if method == "post" else {})).status_code == 403


def test_demo_schuetzt_die_oeffentlichen_konten(client, admin, db, main, monkeypatch):
    from api import users
    monkeypatch.setattr(users, "_DEMO_MODE", True)
    account = db.query(main.models.User).filter_by(username="max.mustermann").first()
    if not account:
        account = main.models.User(username="max.mustermann", role="Verwalter", admin_enabled=True)
        db.add(account)
        db.commit()
    body = {"username": "max.mustermann", "password": "uebernommen"}
    assert client.put(f"/users/{account.id}", json=body, headers=admin).status_code == 403
    assert client.delete(f"/users/{account.id}", headers=admin).status_code == 403


def test_demo_verschickt_keine_mails(main, monkeypatch):
    import mailer
    monkeypatch.setenv("DEMO_MODE", "1")
    with pytest.raises(RuntimeError):
        mailer.send_test("a@example.org")


def test_bestandswarnung_und_grosses_vorlagenbild(client, admin, db, main, settings):
    settings(stock_enabled=True)
    db.add(main.models.Product(name="Knappware", price=1.0, category="Snacks", stock=1))
    db.commit()
    r = client.get("/status/alerts", headers=admin)
    assert r.status_code == 200 and any(a["type"] == "low_stock" for a in r.json())
    big = b"x" * (2 * 1024 * 1024)   # kein Bild: 400 aus der Route statt 413 aus der Größenbegrenzung
    assert client.post("/voucher-templates/image", files={"file": ("a.png", big, "image/png")}, headers=admin).status_code == 400
