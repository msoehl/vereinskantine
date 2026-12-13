"""Verwalter machen das Tagesgeschäft, dürfen sich aber nicht selbst höher stufen."""
import itertools
import time

import pytest

_names = itertools.count()


@pytest.fixture
def verwalter(main):
    from api import sessions
    token = "test-verwalter-token"
    sessions._active_sessions[sessions._session_key(token)] = {"username": "kassenwart", "role": "Verwalter", "last_seen": time.time()}
    return {"Authorization": f"Bearer {token}"}


def add(main, db, **values):
    user = main.models.User(username=f"Rechte {next(_names)}", **values)
    db.add(user)
    db.commit()
    return user


def test_verwalter_pflegt_mitglieder(client, verwalter):
    name = f"Neu {next(_names)}"
    res = client.post("/users", headers=verwalter, json={"username": name})
    assert res.status_code == 200
    user_id = res.json()["id"]
    assert client.put(f"/users/{user_id}", headers=verwalter, json={"username": name + " x", "role": "Mitglied"}).status_code == 200
    assert client.delete(f"/users/{user_id}", headers=verwalter).status_code == 200


@pytest.mark.parametrize("values", [{"role": "Administrator"}, {"role": "Verwalter"}, {"password": "geheim123"}, {"admin_enabled": True}])
def test_verwalter_stuft_niemanden_hoeher(client, verwalter, main, db, values):
    assert client.post("/users", headers=verwalter, json={"username": f"X {next(_names)}", **values}).status_code == 403
    member = add(main, db)
    assert client.put(f"/users/{member.id}", headers=verwalter, json={"username": member.username, **values}).status_code == 403


@pytest.mark.parametrize("role", ["Administrator", "Verwalter"])
def test_verwalter_laesst_hoehere_konten_in_ruhe(client, verwalter, main, db, role):
    other = add(main, db, role=role, admin_enabled=True)
    assert client.put(f"/users/{other.id}", headers=verwalter, json={"username": "gekapert"}).status_code == 403
    assert client.delete(f"/users/{other.id}", headers=verwalter).status_code == 403
    assert client.post("/kasse/reset-pin", headers=verwalter, json={"user_id": other.id}).status_code == 403


@pytest.mark.parametrize("path", ["/env", "/admin/backup", "/member-phone", "/admin/kasse-tokens"])
def test_verwalter_bleibt_aus_der_technik_draussen(client, verwalter, path):
    assert client.get(path, headers=verwalter, params={"origin": "http://x"}).status_code == 403
