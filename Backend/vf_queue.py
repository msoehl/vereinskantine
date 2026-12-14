"""Warteschlange für Kantinenverkäufe nach Vereinsflieger.

Jeder Verkauf wird zusammen mit der Buchung in der Datenbank vorgemerkt und so lange gesendet,
bis Vereinsflieger ihn angenommen hat – auch wenn gerade kein Internet da ist. Ein Storno
entfernt den Eintrag, solange nichts gesendet wurde; sonst folgt eine Gegenbuchung mit
negativer Menge.

Doppelte Buchungen: Bricht die Verbindung nach dem Senden ab, weiß die Kantine nicht, ob der
Verkauf angekommen ist. Jeder Eintrag trägt deshalb eine Kennung im Kommentar; vor einem
zweiten Versuch wird in Vereinsflieger danach gesucht.

Vereinsflieger erlaubt 500 Anfragen je Tag und App-Key. Deshalb wird die Anmeldung eine Stunde
lang wiederverwendet, und Fehlgeschlagenes wird in wachsenden Abständen erneut versucht."""
import logging
import os
import re
import threading
import time
from typing import Optional

from fastapi import BackgroundTasks, Depends, HTTPException
from sqlalchemy.orm import Session

import models
import vereinsflieger
from database import SessionLocal, get_db
from models import get_local_now

logger = logging.getLogger("kantine")

DEFAULT_SETTINGS = {"vereinsflieger_stock_enabled": False}
EDITABLE_SETTINGS = ("vereinsflieger_stock_enabled",)

# Immer nur ein Sender; Storno wartet, bis der laufende Eintrag fertig ist
_lock = threading.RLock()
_run_lock = threading.Lock()
_MAX_FAILURES = 3  # danach ist vermutlich Vereinsflieger oder das Netz weg
_SESSION_SECONDS = 3600
_RETRY_FIRST, _RETRY_MAX = 600, 3600

_session = {"token": None, "until": 0.0, "login": None}
_retry: dict = {}  # Schlüssel -> (frühestens wieder, letzter Abstand); nach einem Neustart leer


def _due(key) -> bool:
    return time.monotonic() >= _retry.get(key, (0, 0))[0]


def _postpone(key) -> None:
    delay = min(_retry.get(key, (0, _RETRY_FIRST / 2))[1] * 2, _RETRY_MAX)
    _retry[key] = (time.monotonic() + delay - 5, delay)  # 5 s Luft für den 10-Minuten-Takt


def _token(fresh: bool = False):
    """(Token, wiederverwendet?). Neue Zugangsdaten gelten sofort."""
    login = tuple(os.getenv(prefix + name) for prefix in ("VEREINSFLIEGER_", "VFL_")
                  for name in ("USERNAME", "PASSWORD", "APPKEY", "CID"))
    if not fresh and _session["login"] == login and time.monotonic() < _session["until"]:
        return _session["token"], True
    token = vereinsflieger.get_vereinsflieger_token()
    _session.update(token=token, until=time.monotonic() + _SESSION_SECONDS, login=login)
    return token, False


def _spid() -> int:
    value = os.getenv("VEREINSFLIEGER_SPHERE") or os.getenv("VFL_SPHERE") or "1"
    return int(value) if value.isdigit() else 1


def enqueue(db: Session, transaction_id: int, user: models.User, lines: list, comment: Optional[str]) -> None:
    """Merkt die Positionen eines Verkaufs vor. `lines`: [(Produkt, Name, Einzelpreis, Menge)].
    Ohne commit – gehört zur selben Datenbank-Transaktion wie der Verkauf."""
    if not user.ext_memberid:
        return  # ohne Mitgliedsnummer kann Vereinsflieger nichts buchen
    guest = user.username == "Gästeverkauf"
    now = get_local_now()
    for product, name, price, amount in lines:
        if price == 0:
            text = "Kantinenkauf: (Bestand - Freigetränk)"
        else:
            text = comment or "Kantinenkauf: " + now.strftime("%H:%M:%S")
        db.add(models.VfSale(
            transaction_id=transaction_id, product_id=product.id if product else None, product_name=name,
            amount=amount, price=0 if guest else price,
            salestax=product.salestax if product else 7,
            memberid=int(user.ext_memberid), comment=text[:200],
            bookingdate=now.date().isoformat(), created_at=now, attempts=0,
        ))


def cancel(db: Session, transaction_id: int) -> None:
    """Beim Stornieren eines Verkaufs aufrufen, ohne commit. Der Aufrufer hält `locked()`."""
    rows = db.query(models.VfSale).filter(models.VfSale.transaction_id == transaction_id).all()
    for row in rows:
        # SQLite vergibt die Nummer eines gelöschten Verkaufs neu – die Verknüpfung muss weg,
        # sonst würde das Storno des nächsten Verkaufs diesen hier noch einmal zurücknehmen
        row.transaction_id = None
        if row.sent_at is None and not row.attempts:
            db.delete(row)  # nie gesendet: es gibt nichts zurückzunehmen
            continue
        db.add(models.VfSale(
            reverses=row.id, product_id=row.product_id,
            product_name=row.product_name, amount=-row.amount, price=row.price, salestax=row.salestax,
            memberid=row.memberid, comment=f"Storno Kantinenkauf {_reference(row)}"[:200],
            bookingdate=get_local_now().date().isoformat(), created_at=get_local_now(), attempts=0,
        ))


def locked():
    return _lock


def open_amount(db: Session, product_id: int) -> int:
    """Verkaufte Stücke, von denen Vereinsflieger noch nichts weiß."""
    rows = db.query(models.VfSale.amount).filter(models.VfSale.product_id == product_id,
                                                 models.VfSale.sent_at.is_(None)).all()
    return sum(a for (a,) in rows)


def _reference(row: models.VfSale) -> str:
    return f"#K{row.id}-{row.created_at:%y%m%d%H%M%S}"


def _arrived(token: str, row: models.VfSale) -> bool:
    """Steht der Eintrag schon in Vereinsflieger? Wirft, wenn das nicht prüfbar ist."""
    pattern = re.compile(re.escape(_reference(row)) + r"\]")
    sales = vereinsflieger.fetch_sales(token, row.bookingdate, row.bookingdate)
    return any(pattern.search(str(s.get("comment") or "")) for s in sales)


def _mark_failed(db: Session, row: models.VfSale, error: str) -> None:
    if not row.error:  # nur beim ersten Mal ins Aktivitätsprotokoll
        db.add(models.ActivityLog(
            action_type="export_error", entity_type="transaction", entity_id=row.transaction_id,
            entity_name=row.product_name, timestamp=get_local_now(),
            description=f"Vereinsflieger-Export fehlgeschlagen: {row.product_name} x{row.amount} "
                        f"für Mitglied {row.memberid} – {error}. Wird erneut versucht."[:500]))
    row.error = error[:300]


def send_open(settings: dict, demo: bool = False, force: bool = False) -> dict:
    """Sendet alle fälligen Einträge, mit `force` (Knopf „Jetzt übertragen“) alle offenen.
    Rückgabe: {sent, failed}."""
    result = {"sent": 0, "failed": 0}
    if demo or not settings.get("vereinsflieger_enabled"):
        return result
    with _run_lock:
        db = SessionLocal()
        try:
            if force:
                _retry.clear()
            # SQLite vergibt Nummern gelöschter Einträge neu – deshalb zählt auch die Uhrzeit
            keys = {i: (i, created) for i, created in db.query(models.VfSale.id, models.VfSale.created_at)
                    .filter(models.VfSale.sent_at.is_(None)).order_by(models.VfSale.id).all()}
            ids = [i for i, key in keys.items() if _due(key)]
            if not ids or not _due("login"):
                return result
            try:
                token, reused = _token()
            except Exception as e:
                _postpone("login")
                logger.error(f"Vereinsflieger-Login fehlgeschlagen, {len(ids)} Verkäufe warten: {e}")
                for row in db.query(models.VfSale).filter(models.VfSale.id.in_(ids)).all():
                    _mark_failed(db, row, f"Anmeldung bei Vereinsflieger nicht möglich: {e}")
                db.commit()
                result["failed"] = len(ids)
                return result
            _retry.pop("login", None)
            failures = 0
            for row_id in ids:
                with _lock:
                    db.expire_all()
                    row = db.get(models.VfSale, row_id)
                    if not row or row.sent_at:
                        continue
                    original = db.get(models.VfSale, row.reverses) if row.reverses else None
                    if original and not original.sent_at:
                        continue  # die Gegenbuchung erst nach dem Verkauf
                    attempts = row.attempts
                    error = _send(db, token, row)
                    if error and reused and ("HTTP 401" in error or "401 Client Error" in error):
                        # Sitzung abgelaufen: einmal neu anmelden. Abgelehnt heißt nicht angekommen.
                        try:
                            token, reused = _token(fresh=True)
                        except Exception as e:
                            error = f"Anmeldung bei Vereinsflieger nicht möglich: {e}"
                        else:
                            row.attempts = attempts
                            error = _send(db, token, row)
                    if error is None:
                        _retry.pop(keys[row_id], None)
                        row.sent_at, row.error = get_local_now(), None
                        result["sent"] += 1
                        failures = 0
                    else:
                        _postpone(keys[row_id])
                        _mark_failed(db, row, error)
                        result["failed"] += 1
                        failures += 1
                        logger.error(f"Vereinsflieger-Export {row.product_name} x{row.amount}: {error}")
                    db.commit()
                if failures >= _MAX_FAILURES:
                    break
        finally:
            db.close()
    return result


def _send(db: Session, token: str, row: models.VfSale) -> Optional[str]:
    """None bei Erfolg, sonst die Fehlermeldung."""
    product = db.get(models.Product, row.product_id) if row.product_id else None
    articleid = product.vereinsflieger_articleid if product else None
    if not articleid:
        return "Der Artikel hat keine Vereinsflieger-Artikelnummer"
    if row.attempts:
        try:
            if _arrived(token, row):
                return None
        except Exception as e:
            return f"Nicht prüfbar, ob der Verkauf schon angekommen ist: {e}"
    row.attempts += 1
    db.commit()  # vor dem Senden: nach einem Absturz wird erst geprüft, dann gesendet
    return vereinsflieger.send_sale(token, {
        "bookingdate": row.bookingdate, "articleid": articleid, "amount": row.amount,
        "memberid": row.memberid, "comment": f"{row.comment} [{_reference(row)}]", "spid": _spid(),
        "totalprice": round(row.price * row.amount, 2), "salestax": row.salestax,
    })


def register(app, ctx, refresh_stock) -> None:
    def run(force: bool = False) -> dict:
        return send_open(ctx.read_settings(), ctx.demo_mode, force)

    def loop():
        time.sleep(60)
        rounds = 0
        while True:
            try:
                run()
                if rounds % 6 == 0:  # Lagerbestand stündlich
                    s = ctx.read_settings()
                    if (not ctx.demo_mode and s.get("vereinsflieger_enabled")
                            and s.get("vereinsflieger_stock_enabled")):
                        refresh_stock()
            except Exception as e:
                logger.error(f"Vereinsflieger-Abgleich fehlgeschlagen: {e}")
            rounds += 1
            time.sleep(600)

    threading.Thread(target=loop, daemon=True, name="vereinsflieger-queue").start()

    def state(db: Session) -> dict:
        query = db.query(models.VfSale).filter(models.VfSale.sent_at.is_(None))
        rows = query.order_by(models.VfSale.id).limit(20).all()
        return {"open": query.count(), "entries": [
            {"id": r.id, "time": r.created_at.isoformat(), "product": r.product_name, "amount": r.amount,
             "memberid": r.memberid, "error": r.error} for r in rows]}

    @app.get("/vereinsflieger/queue")
    def get_queue(_: str = Depends(ctx.require_admin), db: Session = Depends(get_db)):
        return state(db)

    @app.post("/vereinsflieger/queue/send")
    def send_queue(_: str = Depends(ctx.require_admin), db: Session = Depends(get_db)):
        if ctx.demo_mode:
            raise HTTPException(status_code=400, detail="Im Demo-Modus gibt es keine Verbindung zu Vereinsflieger")
        result = run(force=True)
        return {**result, **state(db)}

    @app.delete("/vereinsflieger/queue/{entry_id}")
    def discard(entry_id: int, user: str = Depends(ctx.require_admin), db: Session = Depends(get_db)):
        with _lock:
            row = db.get(models.VfSale, entry_id) if 0 < entry_id < 2 ** 31 else None
            if not row or row.sent_at:
                raise HTTPException(status_code=404, detail="Eintrag nicht gefunden")
            name, amount = row.product_name, row.amount
            db.query(models.VfSale).filter(models.VfSale.reverses == row.id).delete()
            db.delete(row)
            db.commit()
        ctx.log_activity(db, "delete", "vereinsflieger", entry_id, name,
                         f"Nicht übertragenen Verkauf verworfen: {name} x{amount}", user)
        return state(db)
