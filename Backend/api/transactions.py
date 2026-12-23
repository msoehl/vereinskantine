"""Buchungen, Storno, Tagesabschluss und Auswertungen je Mitglied."""
import hashlib
import json
import models
import schemas
import threading
import time
import vf_queue
from api import maintenance
from database import SessionLocal, get_db
from datetime import date as day, datetime, timedelta
from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Request
from fastapi.responses import StreamingResponse
from models import Transaction, TransactionItem, get_local_now
from services import _validate_transaction, adjust_balance, monthly_spent, process_transaction
from sqlalchemy.orm import Session
from typing import Optional
from api.core import _DEMO_MODE, _read_settings, _xl_safe, log_activity, logger
from api.payments import sumup_checkout_status, sumup_create_checkout
from api.realtime import manager
from api.sessions import _require_admin, _require_kasse_or_admin

router = APIRouter()


# Doppelkauf-Schutz: user_id → (timestamp, items_hash)
_last_transaction: dict[int, tuple[float, str]] = {}

_last_tx_lock   = threading.Lock()   # schützt _last_transaction (Doppelkauf-Schutz)

@router.get("/leaderboard")
def get_leaderboard(
    period: str = "month",
    metric: str = "revenue",
    limit: int = 10,
    db: Session = Depends(get_db),
):
    s = _read_settings()
    if not s.get("leaderboard_enabled", False):
        raise HTTPException(status_code=404, detail="Bestenliste nicht aktiviert")

    from sqlalchemy import func as _func, extract
    from models import User

    query = (
        db.query(
            Transaction.user_id,
            _func.count(Transaction.id).label("purchase_count"),
            _func.sum(Transaction.total).label("total_revenue"),
        )
        .group_by(Transaction.user_id)
    )

    if period == "month":
        now = get_local_now()
        query = query.filter(
            extract("year",  Transaction.timestamp) == now.year,
            extract("month", Transaction.timestamp) == now.month,
        )

    if metric == "revenue":
        query = query.order_by(_func.sum(Transaction.total).desc())
    else:
        query = query.order_by(_func.count(Transaction.id).desc())

    rows = query.limit(limit + 5).all()  # fetch extra to cover filtered-out users

    HIDDEN = {"Gästeverkauf", "admin"}
    result = []
    for row in rows:
        if len(result) >= limit:
            break
        user = db.get(User, row.user_id)
        if not user or user.username in HIDDEN:
            continue
        result.append({
            "username": user.username,
            "revenue": float(row.total_revenue or 0),
            "count": int(row.purchase_count or 0),
        })
    return result

@router.get("/transactions")
def get_transactions(
    month: Optional[str] = None,
    db: Session = Depends(get_db),
    _: str = Depends(_require_admin),
):
    """Liefert Transaktionen, optional gefiltert nach Monat (Format: YYYY-MM)."""
    query = db.query(Transaction).order_by(Transaction.timestamp.desc())
    if month:
        try:
            y, m = int(month[:4]), int(month[5:7])
            month_start = datetime(y, m, 1)
            month_end   = datetime(y + 1, 1, 1) if m == 12 else datetime(y, m + 1, 1)
            query = query.filter(
                Transaction.timestamp >= month_start,
                Transaction.timestamp < month_end,
            )
        except (ValueError, IndexError):
            pass
    transactions = query.all()
    result = []
    for t in transactions:
        items = db.query(TransactionItem).filter(TransactionItem.transaction_id == t.id).all()
        result.append({
            "id": t.id,
            "user_id": t.user_id,
            "username": t.username,
            "total": t.total,
            "timestamp": t.timestamp,
            "comment": t.comment or "",
            "payment": t.payment,
            "kind": t.kind,
            "items": [
                {
                    "product_id": item.product_id,
                    "product_name": item.product_name,
                    "price": item.price,
                    "amount": item.amount,
                } for item in items
            ]
        })
    return result

@router.get("/users/{user_id}/transactions")
def get_user_transactions(user_id: int, limit: int = 20, db: Session = Depends(get_db), _: None = Depends(_require_kasse_or_admin)):
    txns = (
        db.query(Transaction)
        .filter(Transaction.user_id == user_id)
        .order_by(Transaction.timestamp.desc())
        .limit(limit)
        .all()
    )
    result = []
    for t in txns:
        items = db.query(TransactionItem).filter(TransactionItem.transaction_id == t.id).all()
        result.append({
            "id": t.id,
            "total": t.total,
            "timestamp": t.timestamp,
            "items": [
                {"product_name": i.product_name, "price": i.price, "amount": i.amount}
                for i in items
            ],
        })
    return result

@router.get("/users/{user_id}/budget-status")
def get_budget_status(user_id: int, db: Session = Depends(get_db), _: None = Depends(_require_kasse_or_admin)):
    """Gibt das Monatsbudget und den bisherigen Verbrauch zurück."""
    user = db.get(models.User, user_id)
    if not user or user.monthly_budget_limit is None:
        return {"limit": None, "spent": 0.0, "remaining": None}
    spent = monthly_spent(db, user_id)
    remaining = round(max(0.0, user.monthly_budget_limit - spent), 2)
    return {"limit": user.monthly_budget_limit, "spent": spent, "remaining": remaining}

@router.get("/users/{user_id}/favorites")
def get_user_favorites(user_id: int, limit: int = 4, db: Session = Depends(get_db), _: None = Depends(_require_kasse_or_admin)):
    """Gibt die am häufigsten gekauften Produkte eines Mitglieds zurück."""
    from sqlalchemy import func
    rows = (
        db.query(TransactionItem.product_name, func.sum(TransactionItem.amount).label("total"))
        .join(Transaction, Transaction.id == TransactionItem.transaction_id)
        .filter(Transaction.user_id == user_id)
        .group_by(TransactionItem.product_name)
        .order_by(func.sum(TransactionItem.amount).desc())
        .limit(limit)
        .all()
    )
    # Nur Produkte zurückgeben die noch existieren
    result = []
    for product_name, _ in rows:
        prod = db.query(models.Product).filter(models.Product.name == product_name, models.Product.deleted_at == None).first()
        if prod:
            result.append({
                "id": prod.id, "name": prod.name, "price": prod.price,
                "category": prod.category, "salestax": prod.salestax,
                "is_kast": prod.is_kast, "kast_drinks": prod.kast_drinks,
                "is_freedrink": prod.is_freedrink, "guest_price": prod.guest_price,
                "image_url": prod.image_url, "ean": prod.ean, "stock": prod.stock,
            })
    return result

@router.delete("/transactions/{transaction_id}")
def delete_transaction(
    transaction_id: int,
    request: Request,
    db: Session = Depends(get_db),
    admin_user: str = Depends(_require_admin),
):
    # Solange storniert wird, darf der Verkauf nicht gleichzeitig an Vereinsflieger gehen
    with vf_queue.locked():
        result = _cancel_transaction(transaction_id, db, admin_user)
    manager.broadcast_sync("users_changed")
    return result

UNDO_SECONDS = 30  # so lange darf die Kasse eine eben gebuchte Buchung selbst zurücknehmen


@router.post("/transaction/{transaction_id}/undo")
def undo_transaction(
    transaction_id: int,
    db: Session = Depends(get_db),
    _: None = Depends(_require_kasse_or_admin),
):
    """Rückgängig direkt nach dem Buchen an der Kasse, ohne Verwalter. Nur für frische Buchungen,
    Kartenzahlungen nicht: dort muss das Geld in SumUp selbst zurückgebucht werden."""
    txn = db.get(Transaction, transaction_id)
    if not txn:
        raise HTTPException(status_code=404, detail="Buchung nicht gefunden")
    if txn.payment == "karte":
        raise HTTPException(status_code=400, detail="Kartenzahlungen lassen sich hier nicht zurücknehmen")
    now = get_local_now()
    if txn.timestamp is not None and txn.timestamp.tzinfo is None:
        now = now.replace(tzinfo=None)  # SQLite speichert die Zeit ohne Zeitzone
    if txn.timestamp is None or (now - txn.timestamp).total_seconds() > UNDO_SECONDS:
        raise HTTPException(status_code=400, detail="Zu spät: Die Buchung kann nur der Verwalter stornieren")
    with vf_queue.locked():
        result = _cancel_transaction(transaction_id, db, "Kasse (Rückgängig)")
    manager.broadcast_sync("users_changed")
    return result

def _cancel_transaction(transaction_id: int, db: Session, admin_user: str) -> dict:
    txn = db.get(Transaction, transaction_id)
    if not txn:
        raise HTTPException(status_code=404, detail="Transaktion nicht gefunden")

    items = db.query(TransactionItem).filter(TransactionItem.transaction_id == transaction_id).all()

    # Pool- und Bestandsbuchungen aus services.process_transaction umkehren
    for item in items:
        db_product = db.get(models.Product, item.product_id)
        if not db_product:
            continue
        if db_product.stock is not None:
            db_product.stock += item.amount if item.stock_deducted is None else item.stock_deducted
        if db_product.is_freedrink and item.price == 0:
            # Beim Kauf wurde aus den Kasten-Pools in Listenreihenfolge abgebucht; welcher Pool
            # wie viel beigetragen hat, ist nicht gespeichert → in den ersten vorhandenen zurück
            try:
                kast_ids = json.loads(db_product.freedrink_kast_ids or "[]")
            except ValueError:
                kast_ids = []
            for kid in kast_ids:
                pool = db.query(models.FreedrinkPool).filter_by(category=f"kast_{kid}").first()
                if pool:
                    pool.count += item.amount
                    break
        if db_product.is_kast:
            pool = db.query(models.FreedrinkPool).filter_by(category=f"kast_{db_product.id}").first()
            if pool:
                pool.count = max(0, pool.count - item.amount * db_product.kast_drinks)

    for item in items:
        db.delete(item)

    charged = txn.balance_charged
    if charged is None:  # Buchung von vor diesem Merkmal
        charged = bool(_read_settings().get("balance_enabled"))
    if txn.total and txn.total > 0 and charged:
        txn_user = db.get(models.User, txn.user_id)
        if txn_user and txn_user.username != "Gästeverkauf":
            adjust_balance(db, txn_user.id, txn.total)

    db.delete(txn)
    vf_queue.cancel(db, transaction_id)
    db.commit()

    log_activity(db, "delete", "transaction", transaction_id, str(transaction_id),
                 f'Transaktion #{transaction_id} storniert (€ {txn.total:.2f})',
                 user=admin_user)
    return {"message": f"Transaktion #{transaction_id} storniert"}

def _payment_of(t: Transaction, guest_id: Optional[int], balance_enabled: bool) -> str:
    """bar | karte | guthaben. Buchungen von früher haben keine Zahlart gespeichert."""
    if t.payment in ("bar", "karte", "guthaben"):
        return t.payment
    if "Kartenzahlung" in (t.comment or ""):
        return "karte"
    return "bar" if not balance_enabled or t.user_id == guest_id else "guthaben"

def _daily_report(db: Session, date: Optional[str]) -> dict:
    """Tagesabschluss für Ansicht und Export."""
    if date:
        try:
            target_date = day.fromisoformat(date)
        except ValueError:
            raise HTTPException(status_code=400, detail="Ungültiges Datumsformat. Erwartet: YYYY-MM-DD")
    else:
        target_date = get_local_now().date()

    tz = get_local_now().tzinfo
    day_start = datetime(target_date.year, target_date.month, target_date.day, 0, 0, 0, tzinfo=tz)
    day_end   = datetime(target_date.year, target_date.month, target_date.day, 23, 59, 59, 999999, tzinfo=tz)
    txns = db.query(Transaction).filter(Transaction.timestamp >= day_start, Transaction.timestamp <= day_end).all()

    balance_enabled = bool(_read_settings().get("balance_enabled", False))
    guest = db.query(models.User).filter_by(username="Gästeverkauf").first()
    guest_id = guest.id if guest else None

    total_revenue = 0.0
    payments = {name: {"count": 0, "total": 0.0} for name in ("bar", "karte", "guthaben")}
    product_stats: dict = {}
    category_stats: dict = {}
    user_spending: dict = {}
    free_drinks_count = 0
    vat_stats: dict = {}  # {Satz: Brutto}

    for t in txns:
        total_revenue += t.total or 0.0
        payment = payments[_payment_of(t, guest_id, balance_enabled)]
        payment["count"] += 1
        payment["total"] += t.total or 0.0

        user = db.get(models.User, t.user_id)
        uname = (user.username if user else None) or t.username or f"#{t.user_id}"
        user_spending[uname] = user_spending.get(uname, 0.0) + (t.total or 0.0)

        for item in db.query(TransactionItem).filter(TransactionItem.transaction_id == t.id).all():
            amt = item.amount or 1
            prod = db.get(models.Product, item.product_id) if item.product_id else None
            if prod and prod.is_freedrink and item.price == 0:
                free_drinks_count += amt
                continue

            revenue = (item.price or 0.0) * amt
            for stats, key in ((product_stats, item.product_name or "Unbekannt"),
                               (category_stats, prod.category if prod else "Sonstige")):
                entry = stats.setdefault(key, {"count": 0, "revenue": 0.0})
                entry["count"] += amt
                entry["revenue"] += revenue

            rate = item.salestax
            if rate is None:
                rate = prod.salestax if prod and prod.salestax is not None else 19.0
            vat_stats[float(rate)] = vat_stats.get(float(rate), 0.0) + revenue

    # Ø nur über bezahlte Buchungen – reine Freigetränk-Buchungen (0 €) drücken ihn sonst
    paid_count = sum(1 for t in txns if (t.total or 0) > 0)

    def ranked(stats: dict, label: str) -> list:
        return sorted([{label: k, "count": v["count"], "revenue": round(v["revenue"], 2)} for k, v in stats.items()],
                      key=lambda x: x["revenue"], reverse=True)

    vat_breakdown = []
    for rate, gross in sorted(vat_stats.items()):
        net = round(gross / (1 + rate / 100), 2)
        vat_breakdown.append({"rate": rate, "gross": round(gross, 2), "net": net, "vat": round(gross - net, 2)})

    top_user = None
    if user_spending:
        top_uname = max(user_spending, key=lambda k: user_spending[k])
        top_user = {"username": top_uname, "spent": round(user_spending[top_uname], 2)}

    return {
        "date": target_date.isoformat(),
        "total_revenue": round(total_revenue, 2),
        "transaction_count": len(txns),
        "average_transaction": round(total_revenue / paid_count, 2) if paid_count else 0.0,
        "by_product": ranked(product_stats, "name"),
        "by_category": ranked(category_stats, "category"),
        "top_user": top_user,
        "free_drinks_count": free_drinks_count,
        "cash_transactions": payments["bar"]["count"],
        "cash_total": round(payments["bar"]["total"], 2),
        "card_transactions": payments["karte"]["count"],
        "card_total": round(payments["karte"]["total"], 2),
        "balance_transactions": payments["guthaben"]["count"],
        "balance_total": round(payments["guthaben"]["total"], 2),
        "vat_breakdown": vat_breakdown,
    }

@router.get("/tagesabschluss")
def get_tagesabschluss(
    date: Optional[str] = None,
    db: Session = Depends(get_db),
    _: str = Depends(_require_admin),
):
    return _daily_report(db, date)

_PAYMENT_ROWS = (("Barzahlungen", "cash"), ("Kartenzahlungen", "card"), ("Guthabenzahlungen", "balance"))

@router.get("/tagesabschluss/export")
def export_tagesabschluss(
    date: Optional[str] = None,
    db: Session = Depends(get_db),
    _: str = Depends(_require_admin),
):
    import io

    report = _daily_report(db, date)
    filename = f"tagesabschluss_{report['date']}"

    try:
        import openpyxl
        from openpyxl import Workbook
        from openpyxl.styles import Font, PatternFill, Alignment, Border, Side

        wb = Workbook()
        ws = wb.active
        ws.title = "Tagesabschluss"

        header_fill = PatternFill("solid", fgColor="0F172A")
        header_font = Font(bold=True, color="FFFFFF", size=11)
        section_fill = PatternFill("solid", fgColor="E2E8F0")
        section_font = Font(bold=True, size=11)
        thin_border = Border(
            bottom=Side(style="thin", color="CBD5E1"),
        )
        euro_fmt = '#,##0.00 "€"'

        def add_header_row(ws, values, widths=None):
            row = ws.append
            ws.append(values)
            r = ws.max_row
            for i, v in enumerate(values, 1):
                cell = ws.cell(r, i)
                cell.font = header_font
                cell.fill = header_fill
                cell.alignment = Alignment(horizontal="center")

        def add_section_title(ws, title, cols=4):
            ws.append([])
            ws.append([title])
            r = ws.max_row
            ws.merge_cells(start_row=r, start_column=1, end_row=r, end_column=cols)
            cell = ws.cell(r, 1)
            cell.font = section_font
            cell.fill = section_fill

        # ── Zusammenfassung ──
        ws.append([f"Tagesabschluss – {report['date']}"])
        ws.merge_cells("A1:D1")
        ws["A1"].font = Font(bold=True, size=14)
        ws["A1"].alignment = Alignment(horizontal="left")
        ws.append([])

        ws.append(["Gesamtumsatz",       report["total_revenue"]])
        ws.append(["Transaktionen",      report["transaction_count"]])
        ws.append(["Ø Transaktionswert", report["average_transaction"]])
        ws.append(["Freigetränke",       report["free_drinks_count"]])
        for label, key in _PAYMENT_ROWS:
            ws.append([f"{label} (Anzahl)", report[f"{key}_transactions"]])
            ws.append([f"{label} (Summe)",  float(report[f"{key}_total"])])
        if report["top_user"]:
            ws.append(["Top-Kunde",      _xl_safe(report["top_user"]["username"])])
            ws.append(["Top-Kunde Umsatz", report["top_user"]["spent"]])
        for r_idx in range(3, ws.max_row + 1):
            cell = ws.cell(r_idx, 1)
            cell.font = Font(bold=True)
            val_cell = ws.cell(r_idx, 2)
            if isinstance(val_cell.value, float):
                val_cell.number_format = euro_fmt

        # ── Produkte ──
        add_section_title(ws, "Nach Produkt")
        add_header_row(ws, ["Produkt", "Anzahl", "Umsatz"])
        for p in report["by_product"]:
            ws.append([_xl_safe(p["name"]), p["count"], p["revenue"]])
            ws.cell(ws.max_row, 3).number_format = euro_fmt

        # ── Kategorien ──
        add_section_title(ws, "Nach Kategorie")
        add_header_row(ws, ["Kategorie", "Anzahl", "Umsatz"])
        for c in report["by_category"]:
            ws.append([_xl_safe(c["category"]), c["count"], c["revenue"]])
            ws.cell(ws.max_row, 3).number_format = euro_fmt

        # ── Mehrwertsteuer ──
        add_section_title(ws, "Mehrwertsteuer")
        add_header_row(ws, ["MwSt-Satz", "Netto", "MwSt-Betrag", "Brutto"])
        for v in report["vat_breakdown"]:
            ws.append([f"{v['rate']:g} %", v["net"], v["vat"], v["gross"]])
            for column in (2, 3, 4):
                ws.cell(ws.max_row, column).number_format = euro_fmt

        ws.column_dimensions["A"].width = 28
        ws.column_dimensions["B"].width = 12
        ws.column_dimensions["C"].width = 16
        ws.column_dimensions["D"].width = 16

        buf = io.BytesIO()
        wb.save(buf)
        buf.seek(0)
        return StreamingResponse(
            buf,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="{filename}.xlsx"'},
        )
    except ImportError:
        # Fallback: CSV
        import csv
        buf = io.StringIO()
        writer = csv.writer(buf, delimiter=";")
        writer.writerow([f"Tagesabschluss {report['date']}"])
        writer.writerow([])
        writer.writerow(["Gesamtumsatz", f"{report['total_revenue']:.2f} €"])
        writer.writerow(["Transaktionen", report["transaction_count"]])
        writer.writerow(["Ø Transaktionswert", f"{report['average_transaction']:.2f} €"])
        writer.writerow(["Freigetränke", report["free_drinks_count"]])
        for label, key in _PAYMENT_ROWS:
            writer.writerow([label, report[f"{key}_transactions"], f"{report[f'{key}_total']:.2f} €"])
        if report["top_user"]:
            writer.writerow(["Top-Kunde", _xl_safe(report["top_user"]["username"]), f"{report['top_user']['spent']:.2f} €"])
        writer.writerow([])
        writer.writerow(["Produkt", "Anzahl", "Umsatz"])
        for p in report["by_product"]:
            writer.writerow([_xl_safe(p["name"]), p["count"], f"{p['revenue']:.2f} €"])
        writer.writerow([])
        writer.writerow(["Kategorie", "Anzahl", "Umsatz"])
        for c in report["by_category"]:
            writer.writerow([_xl_safe(c["category"]), c["count"], f"{c['revenue']:.2f} €"])
        writer.writerow([])
        writer.writerow(["MwSt-Satz", "Netto", "MwSt-Betrag", "Brutto"])
        for v in report["vat_breakdown"]:
            writer.writerow([f"{v['rate']:g} %", f"{v['net']:.2f} €", f"{v['vat']:.2f} €", f"{v['gross']:.2f} €"])
        buf.seek(0)
        return StreamingResponse(
            iter([buf.getvalue()]),
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="{filename}.csv"'},
        )

@router.post("/transaction")
def create_transaction(
    trans: schemas.TransactionIn,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    _: None = Depends(_require_kasse_or_admin),
    authorization: Optional[str] = Header(default=None),
):
    # Die Antwort ging verloren und die Kasse schickt dieselbe Buchung noch einmal
    if trans.client_id:
        done = db.query(Transaction.id).filter(Transaction.client_id == trans.client_id).scalar()
        if done:
            return {"message": "Transaktion gespeichert", "transaction_id": done}
    # Bereits per Karte bezahlte Käufe (payment "karte") werden auch im Wartungsmodus gebucht
    if trans.payment != "karte" and (text := maintenance.message(authorization)):
        raise HTTPException(status_code=503, detail=text)
    # Guthaben-, Budget- und Preisprüfung: services.process_transaction
    items_key = hashlib.md5(str(sorted((item.product_id, item.amount) for item in trans.items)).encode()).hexdigest()
    with _last_tx_lock:
        last = _last_transaction.get(trans.user_id)
        if last and (time.time() - last[0]) < 2.0 and last[1] == items_key:
            raise HTTPException(status_code=429, detail="Doppelter Kauf erkannt – bitte warten.")
        _last_transaction[trans.user_id] = (time.time(), items_key)
    try:
        txn_id = process_transaction(trans, db)
    except ValueError as e:
        # Abgelehnte Buchung zählt nicht als Kauf – ein sofortiger korrigierter Versuch soll durchgehen
        with _last_tx_lock:
            if _last_transaction.get(trans.user_id, (0, ""))[1] == items_key:
                _last_transaction.pop(trans.user_id, None)
        raise HTTPException(status_code=400, detail=str(e))
    background_tasks.add_task(vf_queue.send_open, _read_settings(), _DEMO_MODE)
    manager.broadcast_sync("users_changed")
    return {"message": "Transaktion gespeichert", "transaction_id": txn_id}

# ── Gastverkauf mit Kartenzahlung ────────────────────────────────────────────
# Der Server merkt sich den Warenkorb vor dem Bezahlen und bucht ihn selbst, sobald SumUp „bezahlt“ meldet.

_card_lock = threading.Lock()  # eine Zahlung wird genau einmal gebucht
_CARD_RECONCILE_SECONDS = 30
_CARD_RECONCILE_HOURS = 24

def _settle_card_sale(checkout_id: str, db: Session) -> tuple[str, Optional[int]]:
    """Status der Zahlung; bei PAID wird gebucht. Rückgabe: (Status, Buchungsnummer)."""
    with _card_lock:
        db.expire_all()
        info = db.get(models.PendingSale, checkout_id)
        if info is None:
            raise HTTPException(status_code=404, detail="Zahlung nicht gefunden")
        if info.transaction_id:
            return "PAID", info.transaction_id
        if not info.paid:
            status = sumup_checkout_status(checkout_id, info.kind, None)["status"]
            if status in ("FAILED", "EXPIRED"):
                db.delete(info)
                db.commit()
            if status != "PAID":
                return status, None
            info.paid = True  # gemerkt, falls das Buchen erst beim nächsten Versuch gelingt
            db.commit()
        txn_id = process_transaction(schemas.TransactionIn.model_validate_json(info.data), db, paid=info)
    manager.broadcast_sync("users_changed")
    manager.broadcast_sync("data_changed")
    return "PAID", txn_id

@router.post("/transaction/checkout")
def create_card_sale(body: schemas.SaleCheckoutIn, db: Session = Depends(get_db), _: None = Depends(_require_kasse_or_admin)):
    """Prüft den Warenkorb und startet dann erst die Kartenzahlung."""
    sale = body.sale.model_copy(update={"payment": "karte"})
    user = db.get(models.User, sale.user_id)
    if not user or user.username != "Gästeverkauf" or sale.total <= 0:
        raise HTTPException(status_code=400, detail="Kartenzahlung gibt es nur im Gästeverkauf")
    try:
        _validate_transaction(sale, user, db)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    checkout = sumup_create_checkout(
        schemas.SumupCheckoutIn(amount=sale.total, type=body.type, description="Kantinenkauf"), None)
    if not checkout.get("checkout_id"):
        raise HTTPException(status_code=502, detail="SumUp hat keine Zahlung angelegt")
    db.add(models.PendingSale(checkout_id=checkout["checkout_id"], kind=body.type, data=sale.model_dump_json()))
    db.commit()
    return checkout

@router.get("/transaction/checkout/{checkout_id}/status")
def card_sale_status(checkout_id: str, background_tasks: BackgroundTasks, db: Session = Depends(get_db),
                     _: None = Depends(_require_kasse_or_admin)):
    status, txn_id = _settle_card_sale(checkout_id, db)
    if txn_id:
        background_tasks.add_task(vf_queue.send_open, _read_settings(), _DEMO_MODE)
    return {"status": status, "transaction_id": txn_id}

def reconcile_card_sales(db: Session) -> None:
    """Bucht Zahlungen, nach denen die Kasse nicht mehr fragt (Neustart, Netz weg, abgebrochen)."""
    since = get_local_now().replace(tzinfo=None) - timedelta(hours=_CARD_RECONCILE_HOURS)
    open_ids = [c for (c,) in db.query(models.PendingSale.checkout_id).filter(
        models.PendingSale.transaction_id.is_(None), models.PendingSale.created_at >= since).all()]
    for checkout_id in open_ids:
        try:
            _settle_card_sale(checkout_id, db)
        except Exception as e:
            db.rollback()  # sonst scheitern alle weiteren Abgleiche dieses Durchlaufs
            logger.warning(f"SumUp: Kartenzahlung {checkout_id} nicht abgeglichen: {e}")

def _card_reconcile_loop() -> None:
    while True:
        time.sleep(_CARD_RECONCILE_SECONDS)
        try:
            db = SessionLocal()
            try:
                reconcile_card_sales(db)
            finally:
                db.close()
        except Exception as e:
            logger.warning(f"SumUp-Abgleich der Kasse fehlgeschlagen: {e}")

threading.Thread(target=_card_reconcile_loop, daemon=True, name="card-reconcile").start()
