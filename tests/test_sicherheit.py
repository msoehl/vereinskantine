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
