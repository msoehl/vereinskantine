"""Die Belegliste markiert Zählerstände, die nicht zum vorherigen Beleg passen."""


def test_zaehlerluecken(client, admin, settings):
    settings(fuel_enabled=True, fuel_types=[{"name": "Lueckensprit", "price": 2.0}], kasse_token="test-kasse")
    ids = []
    # passt, ohne Zähler, passt samt dem Beleg ohne Zähler, 20 l fehlen, 5 l zu wenig
    for liters, counter in [(10, 100), (5, None), (10, 115), (10, 145), (10, 150)]:
        r = client.post("/fuel-receipts", headers={"X-Kasse-Token": "test-kasse"}, json={
            "registration": "D-GAP", "fuel_type": "Lueckensprit", "liters": liters, "counter": counter,
            "pilot_name": "Test", "force": True})
        assert r.status_code == 200, r.text
        ids.append(r.json()["id"])
    rows = {x["id"]: x for x in client.get("/fuel-receipts", headers=admin).json()}
    assert [rows[i]["counter_gap"] for i in ids] == [None, None, None, 20, -5]
    for i in ids:
        client.delete(f"/fuel-receipts/{i}", headers=admin)
