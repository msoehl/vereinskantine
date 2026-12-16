"""Wartungsmodus sperrt Kasse und Handyseiten, nicht die Verwaltung."""


def test_wartungsmodus_sperrt_kasse(client, admin, settings):
    settings(maintenance_enabled=True, maintenance_text="Gleich wieder da")
    for path in ("/vouchers/redeem", "/fest-api/join", "/konto-api/login", "/tank-api/receipts", "/lock/open"):
        r = client.post(path, json={})
        assert (r.status_code, r.json()["detail"]) == (503, "Gleich wieder da"), path
    assert client.post("/lock/open", headers=admin).status_code != 503
    assert client.get("/settings").status_code == 200
    settings(maintenance_enabled=False)
    assert client.post("/konto-api/login", json={}).status_code != 503


def test_nur_kartenzahlung_wird_noch_gebucht(client, settings):
    settings(maintenance_enabled=True, kasse_token="test-kasse")
    headers = {"X-Kasse-Token": "test-kasse"}
    body = {"user_id": 999999, "total": 1.0, "items": []}
    assert client.post("/transaction", headers=headers, json=body).status_code == 503
    assert client.post("/transaction", headers=headers, json={**body, "payment": "karte"}).status_code != 503
