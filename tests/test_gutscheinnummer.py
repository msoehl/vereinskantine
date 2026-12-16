"""Nummernmuster je Gutscheinart."""


def test_muster(main):
    from vouchers import make_code
    assert make_code("SF-{JJJJ}-{NNN}", 2026, ["SF-2026-007", "SF-2025-099", "GS-ABCD2345"]) == "SF-2026-008"
    assert make_code("SF-{JJJJ}-{NNN}", 2027, ["SF-2026-007"]) == "SF-2027-001"
    code = make_code("", 2026, [])
    assert code.startswith("GS-") and len(code) == 11


def test_ungueltiges_muster_wird_abgelehnt(client, admin, settings):
    settings(voucher_types=[])
    t = {"name": "Rundflug", "price": 50, "code_pattern": "RF-{JJJJ}"}   # ohne Nummer nicht eindeutig
    assert client.post("/settings", headers=admin, json={"voucher_types": [t]}).status_code == 400
    t["code_pattern"] = "RF-{NNN}"
    assert client.post("/settings", headers=admin, json={"voucher_types": [t]}).status_code == 200
