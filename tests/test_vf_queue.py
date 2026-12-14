"""Sparsam mit den 500 Anfragen je Tag: Anmeldung wiederverwenden, Fehler seltener wiederholen."""
import pytest

ON = {"vereinsflieger_enabled": True}


@pytest.fixture
def queue(main, db, monkeypatch):
    import models
    import vf_queue

    calls = {"login": 0, "send": 0}
    answers = []

    def login():
        calls["login"] += 1
        return f"token{calls['login']}"

    def send(queue_, token, row):
        calls["send"] += 1
        return answers.pop(0) if answers else None

    monkeypatch.setattr(vf_queue.vereinsflieger, "get_vereinsflieger_token", login)
    monkeypatch.setattr(vf_queue, "_send", send)
    monkeypatch.setattr(vf_queue, "_retry", {})
    monkeypatch.setattr(vf_queue, "_session", {"token": None, "until": 0.0, "login": None})

    def add():
        now = models.get_local_now()
        db.add(models.VfSale(product_name="Test", amount=1, price=1, salestax=7, memberid=1,
                             comment="x", bookingdate=now.date().isoformat(), created_at=now, attempts=0))
        db.commit()

    yield vf_queue, add, calls, answers
    db.query(models.VfSale).delete()
    db.commit()


def test_anmeldung_wird_wiederverwendet(queue):
    vf_queue, add, calls, _ = queue
    for _ in range(3):
        add()
        assert vf_queue.send_open(ON)["sent"] == 1
    assert calls == {"login": 1, "send": 3}


def test_fehler_wird_erst_spaeter_wiederholt(queue):
    vf_queue, add, calls, answers = queue
    answers.append("HTTP 400: kaputt")
    add()
    assert vf_queue.send_open(ON)["failed"] == 1
    assert vf_queue.send_open(ON) == {"sent": 0, "failed": 0}
    assert calls["send"] == 1
    assert vf_queue.send_open(ON, force=True)["sent"] == 1


def test_abgelaufene_sitzung_meldet_neu_an(queue):
    vf_queue, add, calls, answers = queue
    add()
    vf_queue.send_open(ON)
    answers.append("HTTP 401: abgelaufen")
    add()
    assert vf_queue.send_open(ON)["sent"] == 1
    assert calls == {"login": 2, "send": 3}
