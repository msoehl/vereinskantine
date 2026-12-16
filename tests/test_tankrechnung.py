"""Gäste ohne Mitgliedskonto bekommen beim Tanken eine Rechnung."""


def test_rechnung_fuer_gast(client, admin, settings):
    settings(fuel_enabled=True, fuel_types=[{"name": "MoGas", "price": 2.0}], fuel_invoice_enabled=True,
             fuel_invoice_issuer="Testverein e.V.\nAm Platz 1", fuel_invoice_tax_id="12/345/67890",
             fuel_invoice_iban="DE00 0000 0000 0000 0000 00", kasse_token="test-kasse")
    kasse = {"X-Kasse-Token": "test-kasse"}
    body = {"registration": "D-TEST", "fuel_type": "MoGas", "liters": 10, "pilot_name": "Gast Pilot", "force": True}
    assert client.post("/fuel-receipts", json=body, headers=kasse).status_code == 400   # Angaben fehlen
    body |= {"invoice_street": "Weg 2", "invoice_city": "12345 Ort", "invoice_email": "gast@example.org",
             "invoice_payment": "transfer"}
    r = client.post("/fuel-receipts", json=body, headers=kasse)
    assert r.status_code == 200 and r.json()["invoice_number"].startswith("T")
    assert "email" not in client.get("/fuel-receipts/recent", headers=kasse).text
    rid = r.json()["id"]
    row = next(x for x in client.get("/fuel-receipts", headers=admin).json() if x["id"] == rid)
    assert row["invoice"]["email"] == "gast@example.org" and not row["invoice"]["sent"]   # kein SMTP im Test
    assert client.get(f"/fuel-receipts/{rid}/invoice", headers=admin).content.startswith(b"%PDF")
    client.delete(f"/fuel-receipts/{rid}", headers=admin)


def test_sumup_beleg_erst_nach_zahlung(client, main, settings, monkeypatch):
    from api import payments
    monkeypatch.setattr(payments, "_DEMO_MODE", True)
    settings(fuel_enabled=True, fuel_types=[{"name": "MoGas", "price": 2.0}], fuel_invoice_enabled=True,
             fuel_invoice_issuer="Testverein e.V.", fuel_invoice_tax_id="12/345/67890", kasse_token="test-kasse",
             sumup_enabled=True, sumup_checkout_enabled=True)
    kasse = {"X-Kasse-Token": "test-kasse"}
    body = {"registration": "D-SUMUP", "fuel_type": "MoGas", "liters": 5, "pilot_name": "Gast", "force": True,
            "invoice_street": "Weg 2", "invoice_city": "12345 Ort", "invoice_email": "gast@example.org",
            "invoice_payment": "card", "type": "web"}
    # „Karte“ ohne SumUp-Bestätigung gibt es nicht
    assert client.post("/fuel-receipts", json=body, headers=kasse).status_code == 400
    cid = client.post("/fuel-receipts/checkout", json=body, headers=kasse).json()["checkout_id"]
    status = f"/fuel-receipts/checkout/{cid}/status"
    assert client.get(status, headers=kasse).json() == {"status": "PENDING"}
    payments._demo_checkouts[cid] -= 10
    first = client.get(status, headers=kasse).json()
    assert first["receipt"]["total"] == 10.0 and first["receipt"]["invoice_number"]
    assert client.get(status, headers=kasse).json()["receipt"]["id"] == first["receipt"]["id"]   # nur ein Beleg


def test_eigenes_design(client, admin, settings):
    settings(fuel_invoice_issuer="Testverein e.V.", fuel_invoice_tax_id="1")
    starter = client.post("/fuel-invoice/starter", headers=admin).json()
    ok = client.post("/settings", headers=admin, json={"fuel_invoice_layout": starter["layout"],
                                                       "fuel_invoice_template": starter["template"]})
    assert ok.status_code == 200
    preview = client.post("/fuel-invoice/preview", headers=admin, json={})
    assert preview.status_code == 200 and preview.content.startswith(b"\x89PNG")
    # Pflichtangaben lassen sich nicht wegdesignen
    bad = {**starter["layout"], "texts": []}
    assert client.post("/settings", headers=admin, json={"fuel_invoice_layout": bad}).status_code == 400
