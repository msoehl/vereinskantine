"""Buchung, Storno, PIN-Sperre, Belegnummern und SumUp beim Fest."""
import itertools
import uuid
from datetime import date
from concurrent.futures import ThreadPoolExecutor

import pytest
from passlib.context import CryptContext

pwd_context = CryptContext(schemes=["pbkdf2_sha256"])

_names = itertools.count()


@pytest.fixture
def member(main, db):
    def make(**values):
        user = main.models.User(username=f"Test {next(_names)}", pos_enabled=True, **values)
        db.add(user)
        db.commit()
        return user
    return make


@pytest.fixture
def product(main, db):
    def make(**values):
        item = main.models.Product(name=f"Ware {next(_names)}", category="Test", price=2.0, **values)
        db.add(item)
        db.commit()
        return item
    return make


def buy(client, admin, user, item, amount):
    res = client.post("/transaction", headers=admin, json={
        "user_id": user.id, "total": item.price * amount,
        "items": [{"product_id": item.id, "product_name": item.name, "price": item.price, "amount": amount}]})
    assert res.status_code == 200, res.text
    return res.json()["transaction_id"]


@pytest.mark.parametrize("on_sale,on_cancel,expected", [(False, True, 10.0), (True, False, 10.0), (True, True, 10.0)])
def test_storno_gibt_nur_abgebuchtes_guthaben_zurueck(client, admin, settings, db, member, product,
                                                     on_sale, on_cancel, expected):
    user, item = member(balance=10.0), product()
    settings(balance_enabled=on_sale)
    txn = buy(client, admin, user, item, 2)
    settings(balance_enabled=on_cancel)
    assert client.delete(f"/transactions/{txn}", headers=admin).status_code == 200
    db.refresh(user)
    assert user.balance == expected


def test_storno_blaeht_den_bestand_nicht_auf(client, admin, db, member, product):
    item = product(stock=1)
    txn = buy(client, admin, member(), item, 3)
    client.delete(f"/transactions/{txn}", headers=admin)
    db.refresh(item)
    assert item.stock == 1


def test_pin_sperre_gilt_fuer_jede_schreibweise_der_id(client, admin, main, member):
    user = member(kassen_pin=pwd_context.hash("1234"))
    spellings = [user.id, str(user.id), f"0{user.id}", f" {user.id}", f"00{user.id}"]
    for spelling in spellings:
        res = client.post("/kasse/verify-pin", headers=admin, json={"user_id": spelling, "pin": "0000"})
        assert res.status_code == 401
    res = client.post("/kasse/verify-pin", headers=admin, json={"user_id": f"000{user.id}", "pin": "1234"})
    assert res.status_code == 429


def test_handys_bekommen_verschiedene_belegnummern(client, main, settings, member):
    settings(fuel_enabled=True, fuel_phone_token="t", fuel_types=[{"name": "MoGas", "last_receipt_no": "100", "price_foreign": 2.0}])
    user = member(kassen_pin=pwd_context.hash("1234"))
    numbers = []
    for reg in ("D-AAAA", "D-BBBB"):
        res = client.post("/tank-api/receipts", headers={"X-Fuel-Token": "t"}, json={
            "registration": reg, "fuel_type": "MoGas", "liters": 10, "pilot_user_id": user.id, "pilot_pin": "1234"})
        assert res.status_code == 200, res.text
        numbers.append(res.json()["receipt_no"])
    assert numbers == ["101", "102"]


def test_gleichzeitiges_tanken_vergibt_keine_nummer_doppelt(client, main, settings, member):
    settings(fuel_enabled=True, fuel_phone_token="t", fuel_types=[{"name": "Jet", "last_receipt_no": "200", "price_foreign": 2.0}])
    users = [member(kassen_pin=pwd_context.hash("1234")) for _ in range(4)]
    bodies = [{"registration": f"D-E{i}", "fuel_type": "Jet", "liters": 10, "pilot_user_id": u.id, "pilot_pin": "1234"}
              for i, u in enumerate(users)]
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda b: client.post("/tank-api/receipts", headers={"X-Fuel-Token": "t"}, json=b), bodies))
    assert [r.status_code for r in results] == [200] * 4, [r.text for r in results]
    assert sorted(r.json()["receipt_no"] for r in results) == ["201", "202", "203", "204"]


@pytest.mark.parametrize("deactivated,sumup,expected", [
    (True, "PENDING", {"paid": False, "open": False}),
    (False, "PAID", {"paid": True, "open": False}),
    (False, "PENDING", {"paid": False, "open": True}),
    (None, "PENDING", {"paid": False, "open": True}),  # SumUp nicht erreichbar
])
def test_kasse_sperrt_abgebrochenen_qr_code(client, admin, main, monkeypatch, deactivated, sumup, expected):
    def deactivate(checkout_id):
        if deactivated is None:
            raise OSError("kein Netz")
        return deactivated

    monkeypatch.setattr(main._sumup, "deactivate_web_checkout", deactivate)
    monkeypatch.setattr(main._sumup, "get_web_checkout_status", lambda cid: sumup)
    res = client.post("/sumup/checkout/abc-123/deactivate", headers=admin)
    assert res.status_code == 200 and res.json() == expected
    assert client.post("/sumup/checkout/abc-123/deactivate").status_code == 401


@pytest.mark.parametrize("deactivated,sumup,expected,left", [
    (True, "PENDING", {"paid": False, "open": False}, 0),
    (False, "PAID", {"paid": True, "open": False}, 1),
    (False, "PENDING", {"paid": False, "open": True}, 1),
])
def test_gutschein_abbrechen_sperrt_den_qr_code(client, admin, main, settings, db, monkeypatch,
                                                deactivated, sumup, expected, left):
    cid = uuid.uuid4().hex
    monkeypatch.setattr(main._feature_context, "sumup_create", lambda body: {"checkout_id": cid})
    monkeypatch.setattr(main._feature_context, "sumup_status", lambda c, kind: sumup)
    monkeypatch.setattr(main._feature_context, "sumup_deactivate", lambda c: deactivated)
    settings(voucher_enabled=True, sumup_enabled=True, sumup_checkout_enabled=True,
             voucher_types=[{"name": "Rundflug", "price": 50.0, "fields": []}])
    body = {"type": "web", "voucher_type": "Rundflug", "buyer_firstname": "Kim", "buyer_lastname": "Muster"}
    res = client.post("/vouchers/checkout", headers=admin, json=body)
    assert res.status_code == 200, res.text
    assert client.post(f"/vouchers/checkout/{cid}/cancel", headers=admin).json() == expected
    db.expire_all()
    assert db.query(main.models.PendingVoucher).filter_by(checkout_id=cid).count() == left


@pytest.fixture
def fest(main, client, admin, settings, db, monkeypatch):
    """Veranstaltung mit einem Artikel; SumUp wird durch `status` ersetzt."""
    status = {"value": "PENDING"}
    monkeypatch.setattr(main._feature_context, "sumup_create", lambda body: {"checkout_id": uuid.uuid4().hex})
    monkeypatch.setattr(main._feature_context, "sumup_status", lambda cid, kind: status["value"])
    monkeypatch.setattr(main._feature_context, "sumup_deactivate", lambda cid: True)
    settings(event_enabled=True, sumup_enabled=True, sumup_checkout_enabled=True)
    event_id = client.post("/events", headers=admin, json={"name": "Sommerfest"}).json()["id"]
    event = db.get(main.models.Event, event_id)
    item = main.models.EventItem(name="Wurst", price_cents=350)
    event.items.append(item)
    db.commit()
    headers = {"X-Event-Token": event.token}
    cart = {"type": "web", "total": 7.0, "cashier": "Alex", "lines": [{"item_id": item.id, "amount": 2}]}
    cid = client.post("/fest-api/checkout", headers=headers, json=cart).json()["checkout_id"]
    sale = {**cart, "payment": "karte", "checkout_id": cid, "client_id": uuid.uuid4().hex}

    def sales():
        return db.query(main.models.EventSale).filter_by(event_id=event_id).all()

    return status, headers, cid, sale, sales


def test_fest_bucht_abgebrochene_aber_bezahlte_zahlung_genau_einmal(client, main, db, fest):
    status, headers, cid, sale, sales = fest
    assert client.post(f"/fest-api/checkout/{cid}/cancel", headers=headers).status_code == 200
    status["value"] = "PAID"
    main.app.state.reconcile_event_checkouts(db)
    main.app.state.reconcile_event_checkouts(db)
    assert [(s.total_cents, s.cashier) for s in sales()] == [(700, "Alex")]
    # Meldet sich das Handy danach noch, bekommt es denselben Verkauf
    res = client.post("/fest-api/sales", headers=headers, json=sale)
    assert res.status_code == 200 and len(sales()) == 1


@pytest.mark.parametrize("deactivated,sumup,expected", [
    (True, "PENDING", {"paid": False, "open": False}),
    (False, "PAID", {"paid": True, "open": False}),
    (False, "PENDING", {"paid": False, "open": True}),
])
def test_fest_abbrechen_sperrt_den_qr_code(client, main, monkeypatch, fest, deactivated, sumup, expected):
    status, headers, cid, _, _ = fest
    locked = []
    monkeypatch.setattr(main._feature_context, "sumup_deactivate", lambda c: locked.append(c) or deactivated)
    status["value"] = sumup
    res = client.post(f"/fest-api/checkout/{cid}/cancel", headers=headers).json()
    assert locked == [cid] and {k: res[k] for k in expected} == expected


def test_fest_bucht_nichts_ohne_bezahlung(client, main, db, fest):
    _, headers, _, sale, sales = fest
    assert client.post("/fest-api/sales", headers=headers, json=sale).status_code == 402
    main.app.state.reconcile_event_checkouts(db)
    assert sales() == []


def test_gutschein_preisberechnung_mit_eigener_bezeichnung():
    from vouchers import _calc_value, _quantity, clean_voucher_type

    alt = clean_voucher_type({"name": "F", "price": 40, "height_pricing": True, "height_base": 500,
                              "height_step": 5, "fields": ["Wunschtermin"]})
    assert alt["fields"] == ["Wunschtermin", "Ausklinkhöhe"]
    assert _calc_value(alt["price"], alt["calc"], _quantity("701 m", "m")) == 55.0

    minuten = clean_voucher_type({"name": "M", "price": 2, "per_minute": True, "fields": ["Flugminuten"]})
    assert minuten["fields"] == ["Flugminuten"] and minuten["calc"]["mode"] == "unit"

    platz = clean_voucher_type({"name": "P", "price": 12, "calc": {"mode": "unit", "label": "Stunden", "unit": "h"}})
    assert platz["fields"] == ["Stunden"]
    assert _calc_value(platz["price"], platz["calc"], _quantity("3", "h")) == 36.0
    assert _quantity("0", "h") is None and _quantity("2,5", "h") is None
    assert clean_voucher_type(platz) == platz


def test_jugendschutz_alter_und_geburtsdatum():
    from datetime import date
    from textutil import age_on, parse_birthdate

    assert parse_birthdate("01.03.2010") == "2010-03-01" and parse_birthdate("") is None
    with pytest.raises(ValueError):
        parse_birthdate("31.02.2010")
    assert age_on("2010-03-01", date(2026, 2, 28)) == 15
    assert age_on("2010-03-01", date(2026, 3, 1)) == 16
    assert age_on(None, date(2026, 3, 1)) is None


def test_jugendschutz_sperrt_den_verkauf(client, admin, main, db):
    bier = client.post("/products", headers=admin, json={"name": "Bier-Test", "price": 2.0, "category": "Bier", "min_age": 16}).json()
    kind = client.post("/users", headers=admin, json={"username": "Kim Jung", "birthdate": f"{date.today().year - 10}-01-01"}).json()
    cart = {"user_id": kind["id"], "total": 2.0,
            "items": [{"product_id": bier["id"], "product_name": "Bier-Test", "price": 2.0}]}
    res = client.post("/transaction", headers=admin, json=cart)
    assert res.status_code == 400 and "ab 16" in res.json()["detail"]


def test_aenderungen_werden_gemeldet_lesen_nicht(client, admin, main, monkeypatch):
    from api import realtime

    sent = []
    monkeypatch.setattr(realtime.manager, "broadcast_sync", sent.append)
    client.post("/users", headers=admin, json={"username": "Live Test"})
    assert "data_changed" in sent
    sent.clear()
    for path in ("/users", "/products", "/transactions", "/categories", "/disputes"):
        assert client.get(path, headers=admin).status_code == 200
    assert "data_changed" not in sent


def _post_buy(client, admin, user, item, **extra):
    res = client.post("/transaction", headers=admin, json={
        "user_id": user.id, "total": item.price,
        "items": [{"product_id": item.id, "product_name": item.name, "price": item.price, "amount": 1}], **extra})
    assert res.status_code == 200, res.text
    return res.json()["transaction_id"]


def _stored(client, admin, txn_id):
    return next(t for t in client.get("/transactions", headers=admin).json() if t["id"] == txn_id)


def test_buchung_speichert_zahlart_und_art(client, admin, settings, db, member, product):
    item = product()
    settings(balance_enabled=True)
    gast = member()
    gast.username = "Gästeverkauf"
    db.commit()
    karte = _stored(client, admin, _post_buy(client, admin, gast, item, payment="karte"))
    assert (karte["kind"], karte["payment"]) == ("gast", "karte")
    mitglied = _stored(client, admin, _post_buy(client, admin, member(balance=10.0), item))
    assert (mitglied["kind"], mitglied["payment"]) == ("normal", "guthaben")
    fuer_andere = _stored(client, admin, _post_buy(client, admin, member(balance=10.0), item, kind="fuer_andere"))
    assert fuer_andere["kind"] == "fuer_andere"


def test_buchung_lehnt_unbekannte_zahlart_ab(client, admin, member, product):
    item = product()
    res = client.post("/transaction", headers=admin, json={
        "user_id": member().id, "total": item.price, "payment": "bitcoin",
        "items": [{"product_id": item.id, "product_name": item.name, "price": item.price, "amount": 1}]})
    assert res.status_code == 422


@pytest.fixture
def card_sale(client, admin, main, monkeypatch, settings, db, product):
    """Gastverkauf, dessen SumUp-Zahlung gestartet ist; status["value"] ist die Antwort von SumUp."""
    from api import transactions

    status = {"value": "PENDING"}
    monkeypatch.setattr(transactions, "sumup_create_checkout", lambda body, _: {"checkout_id": uuid.uuid4().hex})
    monkeypatch.setattr(transactions, "sumup_checkout_status", lambda cid, kind, _: {"status": status["value"]})
    client.post("/create_guest", headers=admin)
    guest = db.query(main.models.User).filter_by(username="Gästeverkauf").one()
    item = product(guest_price=3.0, stock=5, salestax=7.0)
    res = client.post("/transaction/checkout", headers=admin, json={"type": "terminal", "sale": {
        "user_id": guest.id, "total": 3.0,
        "items": [{"product_id": item.id, "product_name": item.name, "price": 3.0, "amount": 1}]}})
    assert res.status_code == 200, res.text
    return res.json()["checkout_id"], item, status


def _bookings_of(db, main, item):
    db.expire_all()
    return db.query(main.models.TransactionItem).filter_by(product_id=item.id).count()


def test_kartenzahlung_bucht_genau_einmal_auch_nach_preisaenderung(client, admin, main, db, card_sale):
    checkout_id, item, status = card_sale
    url = f"/transaction/checkout/{checkout_id}/status"
    assert client.get(url, headers=admin).json() == {"status": "PENDING", "transaction_id": None}
    assert _bookings_of(db, main, item) == 0

    item = db.get(main.models.Product, item.id)
    item.guest_price, item.salestax = 4.0, 19.0
    db.commit()
    status["value"] = "PAID"
    first = client.get(url, headers=admin).json()
    assert first["status"] == "PAID" and client.get(url, headers=admin).json() == first
    assert _bookings_of(db, main, item) == 1
    booked = _stored(client, admin, first["transaction_id"])
    assert (booked["total"], booked["payment"], booked["kind"]) == (3.0, "karte", "gast")


def test_kartenzahlung_wird_ohne_die_kasse_nachgebucht(main, db, card_sale):
    from api import transactions

    checkout_id, item, status = card_sale
    status["value"] = "PAID"
    transactions.reconcile_card_sales(db)
    transactions.reconcile_card_sales(db)
    assert _bookings_of(db, main, item) == 1


def test_fehlgeschlagene_kartenzahlung_bucht_nichts(client, admin, main, db, card_sale):
    checkout_id, item, status = card_sale
    status["value"] = "FAILED"
    url = f"/transaction/checkout/{checkout_id}/status"
    assert client.get(url, headers=admin).json()["status"] == "FAILED"
    assert client.get(url, headers=admin).status_code == 404
    assert _bookings_of(db, main, item) == 0


def test_kartenzahlung_nur_mit_gueltigem_warenkorb(client, admin, member, product):
    item = product()
    res = client.post("/transaction/checkout", headers=admin, json={"type": "terminal", "sale": {
        "user_id": member().id, "total": 2.0,
        "items": [{"product_id": item.id, "product_name": item.name, "price": 2.0, "amount": 1}]}})
    assert res.status_code == 400


def test_wiederholte_buchung_zaehlt_einmal(client, admin, settings, db, member, product):
    user, item = member(balance=10.0), product()
    settings(balance_enabled=True)
    key = uuid.uuid4().hex
    first = _post_buy(client, admin, user, item, client_id=key)
    assert _post_buy(client, admin, user, item, client_id=key) == first
    db.refresh(user)
    assert user.balance == 8.0


def test_tagesabschluss_trennt_zahlarten_und_behaelt_den_mwst_satz(client, admin, main, settings, db, member, product):
    def report():
        data = client.get("/tagesabschluss", headers=admin).json()
        rates = {row["rate"]: row["gross"] for row in data["vat_breakdown"]}
        return data, rates

    settings(balance_enabled=True)
    before, rates_before = report()
    item, other = product(salestax=5.5), product(salestax=5.5)  # zwei: gleicher Warenkorb gälte als Doppelkauf
    client.post("/create_guest", headers=admin)
    gast = db.query(main.models.User).filter_by(username="Gästeverkauf").one()
    _post_buy(client, admin, gast, item, payment="karte")
    _post_buy(client, admin, gast, other, payment="bar")
    _post_buy(client, admin, member(balance=10.0), item)
    item.salestax = 19.0
    db.commit()
    after, rates = report()
    for key in ("cash", "card", "balance"):
        assert after[f"{key}_total"] - before[f"{key}_total"] == pytest.approx(2.0)
        assert after[f"{key}_transactions"] - before[f"{key}_transactions"] == 1
    assert rates[5.5] - rates_before.get(5.5, 0) == pytest.approx(6.0)

    from io import BytesIO
    from openpyxl import load_workbook
    export = client.get("/tagesabschluss/export", headers=admin)
    cells = [c for row in load_workbook(BytesIO(export.content)).active.iter_rows(values_only=True) for c in row]
    assert "Mehrwertsteuer" in cells and "5.5 %" in cells and "Kartenzahlungen (Summe)" in cells


def test_fehlende_ean_werden_erzeugt(client, admin, db, product):
    with_code, without = product(ean="4260107220015"), product()
    res = client.post("/products/generate-eans", headers=admin)
    assert res.status_code == 200
    db.expire_all()
    db.refresh(with_code), db.refresh(without)
    assert with_code.ean == "4260107220015"
    code = without.ean
    assert len(code) == 13 and code.startswith("200")
    digits = sum(int(d) * (3 if i % 2 else 1) for i, d in enumerate(code[:12]))
    assert code[12] == str((10 - digits % 10) % 10)
    assert client.post("/products/generate-eans", headers=admin).json() == {"created": 0}
    assert client.post("/products/generate-eans").status_code in (401, 403)


def test_rueckgaengig_nimmt_frische_buchung_zurueck(client, admin, db, member, product):
    user, item = member(balance=10.0), product(stock=5)
    txn = buy(client, admin, user, item, 2)
    assert client.post(f"/transaction/{txn}/undo", headers=admin).status_code == 200
    db.expire_all()
    db.refresh(user), db.refresh(item)
    assert item.stock == 5
    assert client.post(f"/transaction/{txn}/undo", headers=admin).status_code == 404


def test_rueckgaengig_nur_kurz_und_nicht_bei_karte(client, admin, db, main, member, product):
    from datetime import timedelta
    user, item = member(balance=10.0), product()
    old = buy(client, admin, user, item, 1)
    row = db.get(main.models.Transaction, old)
    row.timestamp = row.timestamp - timedelta(minutes=2)
    db.commit()
    assert client.post(f"/transaction/{old}/undo", headers=admin).status_code == 400
    card = buy(client, admin, user, item, 2)  # andere Menge, sonst greift der Schutz vor Doppelkäufen
    row = db.get(main.models.Transaction, card)
    row.payment = "karte"
    db.commit()
    assert client.post(f"/transaction/{card}/undo", headers=admin).status_code == 400


def test_sammelbearbeitung_und_inventur(client, admin, db, main, product):
    a, b = product(guest_price=3.0), product()
    b.price = 1.0
    db.commit()
    cat = main.models.Category(name="Sammel-Test")
    db.add(cat), db.commit()
    res = client.post("/products/bulk", headers=admin, json={"ids": [a.id, b.id], "price_percent": 10, "category": "Sammel-Test"})
    assert res.json() == {"changed": 2}
    db.expire_all()
    db.refresh(a), db.refresh(b)
    assert (a.price, a.guest_price, b.price, a.category) == (2.2, 3.3, 1.1, "Sammel-Test")
    assert client.post("/products/bulk", headers=admin, json={"ids": [a.id], "category": "gibt-es-nicht"}).status_code == 400
    assert client.post("/products/bulk", headers=admin, json={"ids": [a.id], "price_percent": 900}).status_code == 422
    res = client.post("/products/stock-count", headers=admin, json={"items": [{"id": a.id, "stock": 7}, {"id": b.id, "stock": 0}]})
    assert res.json() == {"counted": 2, "changed": 2}
    db.expire_all()
    db.refresh(a), db.refresh(b)
    assert (a.stock, b.stock) == (7, 0)
    db.delete(cat), db.commit()


def test_ean_dauererfassung_sammelt_alle_scans(client, admin):
    assert client.post("/ean/start-capture", headers=admin, json={"multi": True}).status_code == 200
    for code in ("4260107220015", "4260107220114"):
        assert client.post("/ean/submit", headers=admin, json={"code": code}).json() == {"captured": True}
    poll = client.get("/ean/capture-poll", headers=admin).json()
    assert poll["active"] is True and poll["codes"] == ["4260107220015", "4260107220114"]
    assert client.get("/ean/capture-poll", headers=admin).json()["codes"] == []
    client.post("/ean/cancel-capture", headers=admin)
    assert client.post("/ean/submit", headers=admin, json={"code": "4260107220015"}).json() == {"captured": False}
    # Einzelerfassung bleibt wie bisher: ein Code, dann beendet
    client.post("/ean/start-capture", headers=admin)
    assert client.post("/ean/submit", headers=admin, json={"code": "1234567890128"}).json() == {"captured": True}
    assert client.get("/ean/capture-poll", headers=admin).json()["result"] == "1234567890128"
    client.post("/ean/cancel-capture", headers=admin)


def test_hochgeladenes_logo_wird_zum_tab_symbol(client, tmp_path, monkeypatch):
    from PIL import Image
    from api import pages
    monkeypatch.setattr(pages, "BRANDING_DIR", str(tmp_path))
    Image.new("RGBA", (400, 200), (200, 30, 30, 255)).save(tmp_path / "logo.png")
    web = tmp_path / "web"
    web.mkdir()
    (web / "index.html").write_text('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />'
                                    '<link rel="icon" type="image/svg+xml" href="/favicon.svg" />'
                                    '<link rel="shortcut icon" href="/favicon.ico" />', encoding="utf-8")
    monkeypatch.setattr(pages, "web_path", str(web))
    html = client.get("/").text
    assert '<link rel="icon" type="image/png" href="/favicon.png?v=' in html
    assert 'href="/apple-touch-icon.png?v=' in html
    res = client.get("/favicon.png")
    assert res.status_code == 200 and res.headers["content-type"] == "image/png"
    assert Image.open(__import__("io").BytesIO(res.content)).size == (128, 128)
