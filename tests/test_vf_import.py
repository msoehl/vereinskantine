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
