"""Veranstaltungsmodus: eigene Preisliste je Fest, Handys als Kassen, Abrechnung je Fest.

Fest-Verkäufe liegen in eigenen Tabellen. Sie ändern weder Guthaben noch den Lagerbestand der
Kantine und tauchen nicht im Tagesabschluss der Kantine auf.

Auf Wunsch führt ein Fest einen eigenen Bestand: je Artikel die mitgebrachte Menge. Der Rest
ergibt sich aus den nicht stornierten Verkäufen. Verkauft werden kann auch bei Rest 0.

Die Handys melden sich nicht an. Sie bekommen per QR-Code einen Zugang, der nur für dieses
eine Fest gilt und mit dem Beenden des Fests ungültig wird. Der Schlüssel steht im Teil hinter
dem # der Adresse und landet so in keinem Server-Log."""
import io
import logging
import re
import secrets
import threading
import time
from typing import Optional

from fastapi import Depends, Header, HTTPException, Request, Response
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

import models
import schemas
from database import get_db
from models import get_local_now
from phonelink import qr_link
from textutil import clean_text

logger = logging.getLogger("kantine")

DEFAULT_SETTINGS = {"event_enabled": False}
EDITABLE_SETTINGS = ("event_enabled",)

PAYMENTS = {"bar": "Bar", "karte": "Karte"}
_MAX_ITEMS = 100
_MAX_LINES = 50
_MAX_AMOUNT = 999
_MAX_PRICE_CENTS = 100_000
_MAX_STOCK = 100_000
_CLIENT_ID = re.compile(r"[A-Za-z0-9\-]{8,64}")

# SumUp-Zahlungen, die vom Handy angestoßen wurden: checkout_id → Veranstaltung, Betrag, Art, benutzt
_checkouts: dict = {}
_checkouts_lock = threading.Lock()


def _cents(value) -> int:
    try:
        cents = round(float(str(value).replace(",", ".")) * 100)
    except (TypeError, ValueError, OverflowError):
        raise HTTPException(status_code=400, detail="Ungültiger Preis")
    if not 0 <= cents <= _MAX_PRICE_CENTS:
        raise HTTPException(status_code=400, detail="Der Preis muss zwischen 0 und 1000 € liegen")
    return cents


def _stock(value) -> Optional[int]:
    if value is None or value == "":
        return None
    if type(value) is not int or not 0 <= value <= _MAX_STOCK:
        raise HTTPException(status_code=400, detail=f"Der Bestand muss eine ganze Zahl von 0 bis {_MAX_STOCK} sein")
    return value


def _sold(event: models.Event) -> dict:
    """Verkaufte Stück je Artikel-ID, ohne stornierte Verkäufe."""
    sold: dict = {}
    for sale in event.sales:
        if sale.voided_at is None:
            for line in sale.lines:
                sold[line.item_id] = sold.get(line.item_id, 0) + line.amount
    return sold


def _items_out(event: models.Event) -> list:
    sold = _sold(event) if event.track_stock else {}
    result = []
    for i in sorted(event.items, key=lambda i: (i.sort_order, i.id)):
        row = {"id": i.id, "name": i.name, "price": i.price_cents / 100}
        if event.track_stock:
            row["stock"] = i.stock
            row["remaining"] = None if i.stock is None else i.stock - sold.get(i.id, 0)
        result.append(row)
    return result


def _sale_out(sale: models.EventSale) -> dict:
    return {
        "id": sale.id,
        "time": sale.timestamp.isoformat(),
        "cashier": sale.cashier,
        "payment": sale.payment,
        "total": sale.total_cents / 100,
        "voided": sale.voided_at is not None,
        "lines": [{"name": l.name, "price": l.price_cents / 100, "amount": l.amount} for l in sale.lines],
    }


def _stats(event: models.Event) -> dict:
    """Abrechnung: stornierte Verkäufe zählen nirgends mit."""
    valid = [s for s in event.sales if s.voided_at is None]
    items: dict = {}
    cashiers: dict = {}
    total = {"bar": 0, "karte": 0}
    for sale in valid:
        total[sale.payment] += sale.total_cents
        c = cashiers.setdefault(sale.cashier, {"bar": 0, "karte": 0, "count": 0})
        c[sale.payment] += sale.total_cents
        c["count"] += 1
        for line in sale.lines:
            key = (line.name, line.price_cents)
            items[key] = items.get(key, 0) + line.amount
    return {
        "total": (total["bar"] + total["karte"]) / 100,
        "bar": total["bar"] / 100,
        "karte": total["karte"] / 100,
        "count": len(valid),
        "voided": len(event.sales) - len(valid),
        "items": [{"name": n, "price": p / 100, "amount": a, "total": p * a / 100}
                  for (n, p), a in sorted(items.items(), key=lambda kv: (-kv[1], kv[0]))],
        "cashiers": [{"name": n, "count": c["count"], "bar": c["bar"] / 100, "karte": c["karte"] / 100,
                      "total": (c["bar"] + c["karte"]) / 100}
                     for n, c in sorted(cashiers.items(), key=lambda kv: kv[0].lower())],
    }


def _event_out(event: models.Event) -> dict:
    stats = _stats(event)
    return {
        "id": event.id,
        "name": event.name,
        "created": event.created_at.isoformat(),
        "closed": event.closed_at.isoformat() if event.closed_at else None,
        "track_stock": bool(event.track_stock),
        "total": stats["total"],
        "count": stats["count"],
    }


def _new_code(db: Session) -> str:
    """Sechsstelliger Code, unter den offenen Veranstaltungen eindeutig."""
    used = {c for (c,) in db.query(models.Event.code).filter(models.Event.closed_at.is_(None)).all() if c}
    while True:
        code = f"{secrets.randbelow(1_000_000):06d}"
        if code not in used:
            return code


_join_failures: dict = {}  # IP → Zeitpunkte falscher Codes, bremst das Durchprobieren
_JOIN_MAX_FAILURES = 8
_JOIN_WINDOW_SECONDS = 600


def register(app, ctx) -> None:

    def require_enabled() -> None:
        if not ctx.read_settings().get("event_enabled"):
            raise HTTPException(status_code=404, detail="Veranstaltungen sind nicht aktiviert")

    def get_event(db: Session, event_id: int) -> models.Event:
        event = db.get(models.Event, event_id)
        if not event:
            raise HTTPException(status_code=404, detail="Veranstaltung nicht gefunden")
        return event

    def event_by_token(
        x_event_token: Optional[str] = Header(default=None),
        db: Session = Depends(get_db),
    ) -> models.Event:
        event = None
        if ctx.read_settings().get("event_enabled") and x_event_token and len(x_event_token) <= 100:
            event = db.query(models.Event).filter(models.Event.token == x_event_token).first()
        if not event or event.closed_at:
            raise HTTPException(status_code=401, detail="Die Veranstaltung ist beendet oder der Link ist nicht mehr gültig")
        return event

    def clean_name(value) -> str:
        name = clean_text(value, 60)
        if not name:
            raise HTTPException(status_code=400, detail="Bitte einen Namen angeben")
        return name

    # ── Admin ──

    @app.get("/events")
    def list_events(_: str = Depends(ctx.require_admin), db: Session = Depends(get_db)):
        require_enabled()
        events = db.query(models.Event).order_by(models.Event.id.desc()).all()
        return [_event_out(e) for e in events]

    @app.post("/events")
    def create_event(data: dict, user: str = Depends(ctx.require_administrator), db: Session = Depends(get_db)):
        require_enabled()
        event = models.Event(name=clean_name(data.get("name")), token=secrets.token_urlsafe(18), code=_new_code(db),
                             created_at=get_local_now(), track_stock=data.get("track_stock") is True)
        source = str(data.get("source") or "")
        if source == "products":
            # Gäste zahlen den Gastpreis, falls es einen gibt
            products = (db.query(models.Product).filter(models.Product.deleted_at.is_(None))
                        .order_by(models.Product.category, models.Product.sort_order, models.Product.id).all())
            rows = [(p.name, p.guest_price if p.guest_price is not None else p.price) for p in products]
            rows = [(n, v) for n, v in rows if v and 0 < v <= _MAX_PRICE_CENTS / 100][:_MAX_ITEMS]
            event.items = [models.EventItem(name=clean_text(n, 60), price_cents=round(v * 100), sort_order=i)
                           for i, (n, v) in enumerate(rows)]
        elif source.isdigit():
            old = get_event(db, int(source))
            event.items = [models.EventItem(name=i.name, price_cents=i.price_cents, sort_order=i.sort_order,
                                            stock=i.stock if event.track_stock else None)
                           for i in old.items]
        db.add(event)
        db.commit()
        ctx.log_activity(db, "create", "event", event.id, event.name, f'Veranstaltung "{event.name}" angelegt', user=user)
        return _event_out(event)

    @app.get("/events/{event_id}")
    def event_detail(event_id: int, _: str = Depends(ctx.require_admin), db: Session = Depends(get_db)):
        require_enabled()
        event = get_event(db, event_id)
        sales = sorted(event.sales, key=lambda s: s.id, reverse=True)[:100]
        return {**_event_out(event), "items": _items_out(event), "stats": _stats(event),
                "sales": [_sale_out(s) for s in sales]}

    @app.put("/events/{event_id}")
    def update_event(event_id: int, data: dict, user: str = Depends(ctx.require_administrator), db: Session = Depends(get_db)):
        require_enabled()
        event = get_event(db, event_id)
        if "name" in data:
            event.name = clean_name(data.get("name"))
        if "items" in data:
            rows = data.get("items")
            if not isinstance(rows, list) or len(rows) > _MAX_ITEMS:
                raise HTTPException(status_code=400, detail=f"Höchstens {_MAX_ITEMS} Artikel")
            existing = {i.id: i for i in event.items}
            items, names = [], set()
            for position, row in enumerate(rows):
                if not isinstance(row, dict):
                    raise HTTPException(status_code=400, detail="Ungültiger Artikel")
                name = clean_name(row.get("name"))
                if name.lower() in names:
                    raise HTTPException(status_code=400, detail=f'"{name}" steht doppelt in der Preisliste')
                names.add(name.lower())
                row_id = row.get("id")
                item = (existing.pop(row_id, None) if isinstance(row_id, int) else None) or models.EventItem()
                item.name, item.price_cents, item.sort_order = name, _cents(row.get("price")), position
                if event.track_stock and "stock" in row:
                    item.stock = _stock(row.get("stock"))
                items.append(item)
            event.items = items  # übrige werden gelöscht, Verkäufe behalten Name und Preis
        db.commit()
        ctx.log_activity(db, "update", "event", event.id, event.name, f'Veranstaltung "{event.name}" geändert', user=user)
        return {**_event_out(event), "items": _items_out(event)}

    @app.post("/events/{event_id}/close")
    def close_event(event_id: int, user: str = Depends(ctx.require_administrator), db: Session = Depends(get_db)):
        require_enabled()
        event = get_event(db, event_id)
        if not event.closed_at:
            event.closed_at = get_local_now()
            db.commit()
            ctx.log_activity(db, "update", "event", event.id, event.name, f'Veranstaltung "{event.name}" beendet', user=user)
        return _event_out(event)

    @app.post("/events/{event_id}/reopen")
    def reopen_event(event_id: int, user: str = Depends(ctx.require_administrator), db: Session = Depends(get_db)):
        require_enabled()
        event = get_event(db, event_id)
        if event.closed_at:
            event.closed_at = None
            event.token = secrets.token_urlsafe(18)  # alte QR-Codes bleiben ungültig
            event.code = _new_code(db)
            db.commit()
            ctx.log_activity(db, "update", "event", event.id, event.name, f'Veranstaltung "{event.name}" wieder geöffnet', user=user)
        return _event_out(event)

    @app.post("/events/{event_id}/new-link")
    def new_link(event_id: int, user: str = Depends(ctx.require_administrator), db: Session = Depends(get_db)):
        require_enabled()
        event = get_event(db, event_id)
        event.token = secrets.token_urlsafe(18)
        event.code = _new_code(db)
        db.commit()
        ctx.log_activity(db, "update", "event", event.id, event.name, f'Veranstaltung "{event.name}": neuer Zugang für Handys', user=user)
        return {"status": "ok"}

    @app.delete("/events/{event_id}")
    def delete_event(event_id: int, user: str = Depends(ctx.require_administrator), db: Session = Depends(get_db)):
        require_enabled()
        event = get_event(db, event_id)
        if event.sales:
            raise HTTPException(status_code=400, detail="Veranstaltungen mit Verkäufen können nicht gelöscht werden")
        name = event.name
        db.delete(event)
        db.commit()
        ctx.log_activity(db, "delete", "event", event_id, name, f'Veranstaltung "{name}" gelöscht', user=user)
        return {"status": "ok"}

    # Nur Administratoren: der QR-Code erlaubt das Kassieren
    @app.get("/events/{event_id}/qr")
    def event_qr(event_id: int, origin: str, _: str = Depends(ctx.require_administrator), db: Session = Depends(get_db)):
        require_enabled()
        event = get_event(db, event_id)
        if event.closed_at:
            raise HTTPException(status_code=400, detail="Die Veranstaltung ist beendet")
        if not event.code:  # Veranstaltungen von vor dem Code bekommen ihn beim ersten Öffnen
            event.code = _new_code(db)
            db.commit()
        return {**qr_link(origin, f"/fest#{event.token}"), "code": event.code}

    @app.get("/events/{event_id}/export")
    def export_event(event_id: int, _: str = Depends(ctx.require_admin), db: Session = Depends(get_db)):
        require_enabled()
        event = get_event(db, event_id)
        stats = _stats(event)
        from openpyxl import Workbook
        from openpyxl.styles import Font

        wb = Workbook()

        def sheet(ws, header, rows, money=()):
            ws.append(header)
            for cell in ws[ws.max_row]:
                cell.font = Font(bold=True)
            for row in rows:
                ws.append([ctx.xl_safe(v) for v in row])
                for col in money:
                    ws.cell(ws.max_row, col).number_format = '#,##0.00 "€"'
            for col in ws.columns:
                width = max(len(str(c.value if c.value is not None else "")) for c in col)
                ws.column_dimensions[col[0].column_letter].width = min(max(width + 3, 10), 50)

        ws = wb.active
        ws.title = "Abrechnung"
        sheet(ws, ["Kassiert von", "Verkäufe", "Bar", "Karte", "Gesamt"],
              [[c["name"], c["count"], c["bar"], c["karte"], c["total"]] for c in stats["cashiers"]]
              + [["Summe", stats["count"], stats["bar"], stats["karte"], stats["total"]]], money=(3, 4, 5))
        sheet(wb.create_sheet("Artikel"), ["Artikel", "Preis", "Anzahl", "Umsatz"],
              [[i["name"], i["price"], i["amount"], i["total"]] for i in stats["items"]], money=(2, 4))
        if event.track_stock:
            sold = _sold(event)
            sheet(wb.create_sheet("Bestand"), ["Artikel", "Mitgebracht", "Verkauft", "Rest"],
                  [[i["name"], i["stock"], sold.get(i["id"], 0), i["remaining"]]
                   for i in _items_out(event) if i["stock"] is not None])
        sheet(wb.create_sheet("Verkäufe"), ["Zeit", "Kassiert von", "Zahlart", "Artikel", "Betrag", "Storniert"],
              [[s.timestamp.strftime("%d.%m.%Y %H:%M"), s.cashier, PAYMENTS[s.payment],
                ", ".join(f"{l.amount}× {l.name}" for l in s.lines), s.total_cents / 100,
                "ja" if s.voided_at else ""]
               for s in sorted(event.sales, key=lambda s: s.id)], money=(5,))
        buf = io.BytesIO()
        wb.save(buf)
        filename = re.sub(r"[^A-Za-z0-9_-]+", "_", event.name).strip("_") or str(event.id)
        return Response(
            buf.getvalue(),
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="fest_{filename}.xlsx"'},
        )

    # ── Handy-Kasse ──

    def own_summary(db: Session, event: models.Event, cashier: str) -> dict:
        sales = (db.query(models.EventSale)
                 .filter(models.EventSale.event_id == event.id, models.EventSale.cashier == cashier)
                 .order_by(models.EventSale.id.desc()).all())
        valid = [s for s in sales if s.voided_at is None]
        return {
            "bar": sum(s.total_cents for s in valid if s.payment == "bar") / 100,
            "karte": sum(s.total_cents for s in valid if s.payment == "karte") / 100,
            "sales": [_sale_out(s) for s in sales[:20]],
        }

    # ── Kartenzahlung über SumUp (wie an der Kasse) ──

    def card_types() -> list:
        """Welche SumUp-Wege das Handy anbieten darf. Leer: Karte wird nur von Hand verbucht."""
        settings = ctx.read_settings()
        if not settings.get("sumup_enabled"):
            return []
        return [t for t, key in (("terminal", "sumup_terminal_enabled"), ("web", "sumup_checkout_enabled"))
                if settings.get(key)]

    def build_lines(event: models.Event, rows) -> tuple:
        if not isinstance(rows, list) or not 0 < len(rows) <= _MAX_LINES:
            raise HTTPException(status_code=400, detail="Der Warenkorb ist leer")
        items = {i.id: i for i in event.items}
        lines = []
        for row in rows:
            item_id = row.get("item_id") if isinstance(row, dict) else None
            amount = row.get("amount") if isinstance(row, dict) else None
            if type(amount) is not int or not 0 < amount <= _MAX_AMOUNT:
                raise HTTPException(status_code=400, detail="Ungültige Anzahl")
            item = items.get(item_id) if type(item_id) is int else None
            if not item:
                raise HTTPException(status_code=409, detail="Die Preisliste wurde geändert. Bitte Warenkorb prüfen.")
            lines.append(models.EventSaleLine(item_id=item.id, name=item.name, price_cents=item.price_cents, amount=amount))
        return lines, sum(l.price_cents * l.amount for l in lines)

    @app.post("/fest-api/checkout")
    def phone_checkout(data: dict, event: models.Event = Depends(event_by_token)):
        kind = data.get("type")
        if kind not in card_types():
            raise HTTPException(status_code=400, detail="Diese Kartenzahlung ist nicht aktiviert")
        _, total = build_lines(event, data.get("lines"))
        if _cents_or_none(data.get("total")) != total:
            raise HTTPException(status_code=409, detail="Die Preise wurden geändert. Bitte Betrag prüfen.")
        checkout = ctx.sumup_create(schemas.SumupCheckoutIn(
            amount=total / 100, type=kind, description=f"{event.name}"[:100]))
        cid = checkout.get("checkout_id")
        if not cid:
            raise HTTPException(status_code=502, detail="SumUp hat keine Zahlung angelegt")
        with _checkouts_lock:
            # Alte Einträge verwerfen, damit die Liste nicht wächst
            for old in [k for k, v in _checkouts.items() if time.time() - v["at"] > 6 * 3600]:
                del _checkouts[old]
            _checkouts[cid] = {"event": event.id, "total": total, "type": kind, "at": time.time(), "used": False}
        return checkout

    def own_checkout(event: models.Event, checkout_id: str) -> dict:
        info = _checkouts.get(checkout_id)
        if not info or info["event"] != event.id:
            raise HTTPException(status_code=404, detail="Zahlung nicht gefunden")
        return info

    @app.get("/fest-api/checkout/{checkout_id}/status")
    def phone_checkout_status(checkout_id: str, event: models.Event = Depends(event_by_token)):
        info = own_checkout(event, checkout_id)
        try:
            return {"status": ctx.sumup_status(checkout_id, info["type"])}
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(status_code=502, detail="SumUp antwortet nicht")

    @app.post("/fest-api/checkout/{checkout_id}/cancel")
    def phone_checkout_cancel(checkout_id: str, event: models.Event = Depends(event_by_token)):
        info = own_checkout(event, checkout_id)
        if info["type"] == "terminal":
            try:
                ctx.sumup_terminate()
            except Exception:
                raise HTTPException(status_code=502, detail="Das Kartenlesegerät antwortet nicht")
        return {"ok": True}

    @app.post("/fest-api/join")
    def phone_join(data: dict, request: Request, db: Session = Depends(get_db)):
        """Anmeldung mit dem Code der Veranstaltung. Gibt den Zugang zurück, den das Handy sich merkt."""
        if not ctx.read_settings().get("event_enabled"):
            raise HTTPException(status_code=404, detail="Veranstaltungen sind nicht aktiviert")
        ip = request.client.host if request.client else ""
        now = time.time()
        recent = [t for t in _join_failures.get(ip, []) if now - t < _JOIN_WINDOW_SECONDS]
        if len(recent) >= _JOIN_MAX_FAILURES:
            raise HTTPException(status_code=429, detail="Zu viele falsche Codes. Bitte in ein paar Minuten noch einmal versuchen.")
        code = "".join(ch for ch in str(data.get("code") or "") if ch.isdigit())
        event = db.query(models.Event).filter(models.Event.code == code, models.Event.closed_at.is_(None)).first() if len(code) == 6 else None
        if not event:
            _join_failures[ip] = recent + [now]
            raise HTTPException(status_code=404, detail="Dieser Code gehört zu keiner offenen Veranstaltung")
        _join_failures.pop(ip, None)
        return {"token": event.token}

    @app.get("/fest-api/state")
    def phone_state(event: models.Event = Depends(event_by_token)):
        return {"name": event.name, "club": str(ctx.read_settings().get("club_name") or ""),
                "items": _items_out(event), "card": card_types()}

    @app.get("/fest-api/sales")
    def phone_sales(cashier: str, event: models.Event = Depends(event_by_token), db: Session = Depends(get_db)):
        return own_summary(db, event, clean_text(cashier, 40))

    @app.post("/fest-api/sales")
    def phone_sell(data: dict, event: models.Event = Depends(event_by_token), db: Session = Depends(get_db)):
        cashier = clean_text(data.get("cashier"), 40)
        if not cashier:
            raise HTTPException(status_code=400, detail="Bitte gib deinen Namen an")
        payment = data.get("payment")
        if payment not in PAYMENTS:
            raise HTTPException(status_code=400, detail="Unbekannte Zahlart")
        client_id = str(data.get("client_id") or "")
        if not _CLIENT_ID.fullmatch(client_id):
            raise HTTPException(status_code=400, detail="Ungültige Anfrage")

        def existing():
            return (db.query(models.EventSale)
                    .filter(models.EventSale.event_id == event.id, models.EventSale.client_id == client_id).first())

        # Bei wackligem WLAN schickt das Handy denselben Verkauf noch einmal – nicht doppelt buchen
        sale = existing()
        if sale:
            return _sale_out(sale)

        lines, total = build_lines(event, data.get("lines"))
        # Das Handy zeigt sonst einen anderen Betrag an, als gebucht wird
        if _cents_or_none(data.get("total")) != total:
            raise HTTPException(status_code=409, detail="Die Preise wurden geändert. Bitte Betrag prüfen.")
        checkout_id = str(data.get("checkout_id") or "")
        if payment == "karte" and card_types():
            # Mit SumUp wird Karte nur gebucht, wenn SumUp „bezahlt“ meldet
            info = own_checkout(event, checkout_id)
            if info["total"] != total:
                raise HTTPException(status_code=409, detail="Der Betrag passt nicht zur Zahlung.")
            if info["used"]:
                raise HTTPException(status_code=409, detail="Diese Zahlung wurde schon verbucht.")
            try:
                paid = ctx.sumup_status(checkout_id, info["type"]) == "PAID"
            except Exception:
                raise HTTPException(status_code=502, detail="SumUp antwortet nicht")
            if not paid:
                raise HTTPException(status_code=402, detail="Die Zahlung ist noch nicht bestätigt.")
        sale = models.EventSale(event_id=event.id, client_id=client_id, cashier=cashier, payment=payment,
                                total_cents=total, timestamp=get_local_now(), lines=lines)
        db.add(sale)
        try:
            db.commit()
            if checkout_id in _checkouts:
                _checkouts[checkout_id]["used"] = True
        except IntegrityError:  # derselbe Verkauf kam gleichzeitig zweimal an
            db.rollback()
            sale = existing()
            if not sale:
                raise
        return _sale_out(sale)

    @app.post("/fest-api/sales/{sale_id}/void")
    def phone_void(sale_id: int, data: dict, event: models.Event = Depends(event_by_token), db: Session = Depends(get_db)):
        sale = db.get(models.EventSale, sale_id)
        if not sale or sale.event_id != event.id or sale.cashier != clean_text(data.get("cashier"), 40):
            raise HTTPException(status_code=404, detail="Verkauf nicht gefunden")
        if not sale.voided_at:
            sale.voided_at = get_local_now()
            db.commit()
            ctx.log_activity(db, "delete", "event_sale", sale.id, event.name,
                             f'Veranstaltung "{event.name}": {sale.cashier} hat einen Verkauf über '
                             f'{sale.total_cents / 100:.2f} € storniert', user=sale.cashier)
        return _sale_out(sale)


def _cents_or_none(value) -> Optional[int]:
    try:
        return round(float(value) * 100)
    except (TypeError, ValueError, OverflowError):
        return None
