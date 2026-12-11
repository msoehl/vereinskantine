"""Monatsbericht per E-Mail: Kantinenumsatz, Tankbelege und Gutscheine eines Monats.

Die Einstellungen liegen in settings.json, werden aber nur über die eigenen Routen ausgeliefert,
damit die Empfängeradressen nicht öffentlich sind."""
import logging
import re
import threading
import time
from datetime import datetime
from typing import Optional

from fastapi import Depends, HTTPException
from sqlalchemy.orm import Session

import mailer
import models
from database import SessionLocal, get_db
from models import get_local_now
from textutil import clean_text

logger = logging.getLogger(__name__)

DEFAULT_SETTINGS = {"report_enabled": False, "report_email": "", "report_last_month": ""}
SECRET_SETTINGS = ("report_email", "report_last_month")

_EMAIL = re.compile(r"[^@\s,;<>\"]+@[^@\s,;<>\"]+\.[^@\s,;<>\"]+")
_MONTH = re.compile(r"(20\d\d)-(0[1-9]|1[0-2])")
_MONTH_NAMES = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August",
                "September", "Oktober", "November", "Dezember"]
_MAX_RECIPIENTS = 5
_send_lock = threading.Lock()


def previous_month(now: datetime) -> str:
    year, month = (now.year, now.month - 1) if now.month > 1 else (now.year - 1, 12)
    return f"{year}-{month:02d}"


def _bounds(month: str) -> tuple:
    year, m = int(month[:4]), int(month[5:])
    return datetime(year, m, 1), datetime(year + m // 12, m % 12 + 1, 1)


def _euro(value: float) -> str:
    return f"{value:,.2f}".replace(",", " ").replace(".", ",").replace(" ", ".") + " €"


def _count(n: int, one: str, many: str) -> str:
    return f"{n} {one if n == 1 else many}"


def build(db: Session, settings: dict, month: str) -> tuple:
    """Betreff und Text des Berichts. Abgeschaltete Module fehlen."""
    start, end = _bounds(month)
    title = f"{_MONTH_NAMES[start.month - 1]} {start.year}"
    club = str(settings.get("club_name") or "")

    def in_month(column):
        return (column >= start, column < end)

    lines = [f"Monatsbericht {title}" + (f" – {club}" if club else ""), ""]

    transactions = db.query(models.Transaction).filter(*in_month(models.Transaction.timestamp)).all()
    lines += ["KANTINE",
              f"  Buchungen: {len(transactions)}",
              f"  Umsatz:    {_euro(sum(t.total or 0 for t in transactions))}"]
    products: dict = {}
    if transactions:
        items = (db.query(models.TransactionItem)
                 .join(models.Transaction, models.TransactionItem.transaction_id == models.Transaction.id)
                 .filter(*in_month(models.Transaction.timestamp)).all())
        for item in items:
            name = item.product_name or "Unbekannt"
            count, revenue = products.get(name, (0, 0.0))
            amount = item.amount or 1
            products[name] = (count + amount, revenue + (item.price or 0) * amount)
    if products:
        lines.append("  Meistverkauft:")
        for name, (count, revenue) in sorted(products.items(), key=lambda p: (-p[1][0], p[0]))[:5]:
            lines.append(f"    {count} × {name} ({_euro(revenue)})")

    if settings.get("fuel_enabled"):
        receipts = db.query(models.FuelReceipt).filter(*in_month(models.FuelReceipt.timestamp)).all()
        liters = f"{sum(r.liters for r in receipts):.1f}".replace(".", ",")
        lines += ["", "TANKSTELLE",
                  f"  {_count(len(receipts), 'Beleg', 'Belege')}, {liters} l, {_euro(sum(r.total for r in receipts))}"]
        for fuel in sorted({r.fuel_type for r in receipts}):
            of_type = [r for r in receipts if r.fuel_type == fuel]
            amount = f"{sum(r.liters for r in of_type):.1f}".replace(".", ",")
            lines.append(f"    {fuel}: {amount} l, {_euro(sum(r.total for r in of_type))}")

    if settings.get("voucher_enabled"):
        vouchers = db.query(models.Voucher).all()
        sold = [v for v in vouchers if start <= v.created_at.replace(tzinfo=None) < end]
        redeemed = [v for v in vouchers if v.redeemed_at and start <= v.redeemed_at.replace(tzinfo=None) < end]
        today = get_local_now().date().isoformat()
        unredeemed = [v for v in vouchers if not v.redeemed_at]
        still_open = [v for v in unredeemed if not v.valid_until or v.valid_until >= today]

        def total(rows):
            return f"{_count(len(rows), 'Gutschein', 'Gutscheine')}, {_euro(sum(v.value for v in rows))}"

        lines += ["", "GUTSCHEINE",
                  f"  Verkauft im {title}:   {total(sold)}",
                  f"  Eingelöst im {title}:  {total(redeemed)}",
                  f"  Heute noch offen:  {total(still_open)}"]
        if len(unredeemed) > len(still_open):
            lines.append(f"  Abgelaufen:        {total([v for v in unredeemed if v not in still_open])}")

    return f"Monatsbericht {title}" + (f" – {club}" if club else ""), "\n".join(lines) + "\n"


def _recipients(text: str) -> list:
    return [a for a in re.split(r"[,;\s]+", text or "") if a]


def register(app, ctx) -> None:
    def send(month: str) -> list:
        settings = ctx.read_settings()
        to = _recipients(settings.get("report_email"))
        if not to:
            raise HTTPException(status_code=400, detail="Bitte zuerst eine Empfängeradresse speichern")
        if not mailer.is_configured():
            raise HTTPException(status_code=400, detail="Der E-Mail-Versand ist noch nicht eingerichtet")
        db = SessionLocal()
        try:
            subject, body = build(db, settings, month)
        finally:
            db.close()
        try:
            mailer.send_text(to, subject, body, str(settings.get("club_name") or ""))
        except Exception as e:
            raise HTTPException(status_code=502, detail=f"Versand fehlgeschlagen: {e}")
        return to

    def remember(**values) -> None:
        with ctx.settings_update_lock:
            settings = ctx.read_settings()
            settings.pop("demo_mode", None)
            settings.update(values)
            ctx.write_settings(settings)

    def send_due() -> bool:
        """Schickt den Bericht des Vormonats, falls das noch aussteht."""
        with _send_lock:
            settings = ctx.read_settings()
            month = previous_month(get_local_now())
            if not settings.get("report_enabled") or str(settings.get("report_last_month") or "") >= month:
                return False
            send(month)
            remember(report_last_month=month)
            return True

    def loop() -> None:
        while True:
            time.sleep(60)
            try:
                if not ctx.demo_mode and send_due():
                    logger.info("Monatsbericht verschickt")
            except HTTPException as e:
                logger.warning(f"Monatsbericht nicht verschickt: {e.detail}")
            except Exception as e:
                logger.warning(f"Monatsbericht nicht verschickt: {e}")
            time.sleep(3540)  # stündlich, auch als Wiederholung nach einem Fehler

    threading.Thread(target=loop, daemon=True, name="monthly-report").start()

    def state() -> dict:
        settings = ctx.read_settings()
        return {"enabled": bool(settings.get("report_enabled")), "email": settings.get("report_email") or "",
                "mail_ready": mailer.is_configured(), "default_month": previous_month(get_local_now())}

    @app.get("/report")
    def get_report(_: str = Depends(ctx.require_administrator)):
        return state()

    @app.post("/report")
    def save_report(body: dict, _: str = Depends(ctx.require_administrator)):
        to = _recipients(clean_text(body.get("email"), 600))
        if len(to) > _MAX_RECIPIENTS or not all(_EMAIL.fullmatch(a) for a in to):
            raise HTTPException(status_code=400, detail=f"Bitte bis zu {_MAX_RECIPIENTS} gültige E-Mail-Adressen angeben, mit Komma getrennt")
        enabled = body.get("enabled") is True
        if enabled and not to:
            raise HTTPException(status_code=400, detail="Bitte eine Empfängeradresse angeben")
        values = {"report_enabled": enabled, "report_email": ", ".join(to)}
        # Beim Einschalten nicht sofort den alten Monat schicken, sondern erst nach Ende des laufenden
        if enabled and not ctx.read_settings().get("report_enabled"):
            values["report_last_month"] = previous_month(get_local_now())
        remember(**values)
        return state()

    @app.post("/report/send")
    def send_report(body: dict, _: str = Depends(ctx.require_administrator)):
        month = str(body.get("month") or previous_month(get_local_now()))
        if not _MONTH.fullmatch(month):
            raise HTTPException(status_code=400, detail="Bitte einen Monat wählen")
        if ctx.demo_mode:
            raise HTTPException(status_code=400, detail="Im Demo-Modus werden keine E-Mails verschickt")
        return {"sent_to": send(month)}

    app.state.send_due_report = send_due  # für Tests
