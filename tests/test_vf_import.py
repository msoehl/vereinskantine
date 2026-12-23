"""Mitgliederabgleich: welche Vereinsflieger-Rollen zählen und woher der Chip kommt."""


class _Response:
    def __init__(self, data):
        self.data = data

    def raise_for_status(self):
        pass

    def json(self):
        return self.data


def test_rolle_beginnt_mit_vereinskantine(main, db, monkeypatch):
    import services

    def member(number, lastname, role):
        return {"uid": str(number), "memberid": str(number), "firstname": "Rolle", "lastname": lastname,
                "roles": [role], "keymanagement": [{"title": "RFID-Transponder", "keyname": f"CHIP{number}"}]}

    members = [member(8801, "Eins", "Vereinskantine"), member(8802, "Zwei", "VereinsKantine"),
               member(8803, "Drei", "Vereinskantine Benutzer"), member(8804, "Vier", "Kantine"),
               member(8805, "Fünf", "Ehemals Vereinskantine")]
    monkeypatch.setattr(services, "get_vereinsflieger_token", lambda: "token")
    monkeypatch.setattr(services.requests, "post",
                        lambda *a, **k: _Response({str(i): m for i, m in enumerate(members)}))

    result = services.import_users_from_vereinsflieger(db)

    assert result["created"] == ["Rolle Eins", "Rolle Zwei", "Rolle Drei"]
    assert db.query(services.User).filter_by(username="Rolle Drei").one().rfid == "CHIP8803"
    db.query(services.User).filter(services.User.username.in_(result["created"])).delete()
    db.commit()


def test_artikel_auswahl_und_sperrliste(client, admin, main, db, monkeypatch):
    import services

    def article(number, price="1.50"):
        return {"articleid": str(number), "designation": f"VF Artikel {number}", "account": "4711",
                "description": "Test", "prices": [{"unitprice": price}]}

    articles = [article(9901), article(9902)]
    monkeypatch.setenv("VEREINSFLIEGER_ACC", "4711")
    monkeypatch.setattr(services, "get_vereinsflieger_token", lambda: "token")
    monkeypatch.setattr(services.requests, "post", lambda *a, **k: _Response({"articles": articles}))
    url = "/sync/articles/vereinsflieger"

    def status():
        db.expire_all()
        return {a["key"]: a["status"] for a in client.get(url, headers=admin).json()["articles"]}

    def product(number):
        db.expire_all()
        return db.query(main.models.Product).filter_by(name=f"VF Artikel {number}").first()

    assert status() == {"9901": "new", "9902": "new"}
    client.post(url, headers=admin, json={"selected": ["9901"], "offered": ["9901", "9902"]})
    assert status() == {"9901": "imported", "9902": "blocked"} and product(9902) is None

    articles.append(article(9903))  # kam nach der Anzeige dazu: nicht sperren
    client.post(url, headers=admin, json={"selected": ["9901"], "offered": ["9901", "9902"]})
    assert status()["9903"] == "new"

    client.delete(f"/products/{product(9901).id}", headers=admin)
    client.post(url, headers=admin)  # ohne Auswahl: Gelöschtes und Gesperrtes bleibt weg
    assert status()["9901"] == "deleted" and product(9902) is None

    client.post(url, headers=admin, json={"selected": ["9901", "9902"], "offered": ["9901", "9902", "9903"]})
    assert status() == {"9901": "imported", "9902": "imported", "9903": "blocked"}
