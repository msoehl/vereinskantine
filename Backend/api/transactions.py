"""Buchungen, Storno, Tagesabschluss und Auswertungen je Mitglied."""
import hashlib
import json
import models
import schemas
import threading
import time
import vf_queue
from api import maintenance
from database import get_db
from datetime import datetime
from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Request
from fastapi.responses import StreamingResponse
from models import Transaction, TransactionItem, get_local_now
from services import adjust_balance, monthly_spent, process_transaction
from sqlalchemy.orm import Session
from typing import Optional
from api.core import _DEMO_MODE, _read_settings, _xl_safe, log_activity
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

@router.get("/tagesabschluss")
def get_tagesabschluss(
    date: Optional[str] = None,
    db: Session = Depends(get_db),
    _: str = Depends(_require_admin),
):
    from datetime import date as _date, datetime as _dt
    if date:
        try:
            target_date = _date.fromisoformat(date)
        except ValueError:
            raise HTTPException(status_code=400, detail="Ungültiges Datumsformat. Erwartet: YYYY-MM-DD")
    else:
        target_date = get_local_now().date()

    local_now = get_local_now()
    tz = local_now.tzinfo
    day_start = _dt(target_date.year, target_date.month, target_date.day, 0, 0, 0, tzinfo=tz)
    day_end   = _dt(target_date.year, target_date.month, target_date.day, 23, 59, 59, 999999, tzinfo=tz)

    txns = (
        db.query(Transaction)
        .filter(Transaction.timestamp >= day_start, Transaction.timestamp <= day_end)
        .all()
    )

    settings = _read_settings()
    balance_enabled = settings.get("balance_enabled", False)

    total_revenue = 0.0
    transaction_count = len(txns)
    product_stats: dict = {}
    category_stats: dict = {}
    user_spending: dict = {}
    free_drinks_count = 0
    cash_transactions = 0
    balance_transactions = 0
    vat_stats: dict = {}  # {rate: {"gross": float, "net": float, "vat": float}}

    guest_user = db.query(models.User).filter_by(username="Gästeverkauf").first()
    guest_user_id = guest_user.id if guest_user else None

    for t in txns:
        total_revenue += t.total or 0.0

        # payment method proxy
        is_cash = (not balance_enabled) or (t.user_id == guest_user_id)
        if is_cash:
            cash_transactions += 1
        else:
            balance_transactions += 1

        # user spending
        user = db.get(models.User, t.user_id)
        uname = (user.username if user else None) or t.username or f"#{t.user_id}"
        user_spending[uname] = user_spending.get(uname, 0.0) + (t.total or 0.0)

        items = db.query(TransactionItem).filter(TransactionItem.transaction_id == t.id).all()
        for item in items:
            amt = item.amount or 1
            # check if freedrink
            prod = db.get(models.Product, item.product_id) if item.product_id else None
            if prod and prod.is_freedrink and item.price == 0:
                free_drinks_count += amt
                continue

            revenue = (item.price or 0.0) * amt
            pname = item.product_name or "Unbekannt"
            if pname not in product_stats:
                product_stats[pname] = {"count": 0, "revenue": 0.0}
            product_stats[pname]["count"] += amt
            product_stats[pname]["revenue"] += revenue

            cat = prod.category if prod else "Sonstige"
            if cat not in category_stats:
                category_stats[cat] = {"count": 0, "revenue": 0.0}
            category_stats[cat]["count"] += amt
            category_stats[cat]["revenue"] += revenue

            rate = float(prod.salestax) if prod and prod.salestax is not None else 19.0
            gross = revenue
            net = round(gross / (1 + rate / 100), 4)
            vat = round(gross - net, 4)
            if rate not in vat_stats:
                vat_stats[rate] = {"gross": 0.0, "net": 0.0, "vat": 0.0}
            vat_stats[rate]["gross"] += gross
            vat_stats[rate]["net"]   += net
            vat_stats[rate]["vat"]   += vat

    # Ø nur über bezahlte Buchungen – reine Freigetränk-Buchungen (0 €) drücken ihn sonst
    paid_count = sum(1 for t in txns if (t.total or 0) > 0)
    average_transaction = round(total_revenue / paid_count, 2) if paid_count > 0 else 0.0
    total_revenue = round(total_revenue, 2)

    by_product = sorted(
        [{"name": k, "count": v["count"], "revenue": round(v["revenue"], 2)} for k, v in product_stats.items()],
        key=lambda x: x["revenue"], reverse=True,
    )
    by_category = sorted(
        [{"category": k, "count": v["count"], "revenue": round(v["revenue"], 2)} for k, v in category_stats.items()],
        key=lambda x: x["revenue"], reverse=True,
    )

    top_user = None
    if user_spending:
        top_uname = max(user_spending, key=lambda k: user_spending[k])
        top_user = {"username": top_uname, "spent": round(user_spending[top_uname], 2)}

    vat_breakdown = sorted(
        [{"rate": k, "gross": round(v["gross"], 2), "net": round(v["net"], 2), "vat": round(v["vat"], 2)}
         for k, v in vat_stats.items()],
        key=lambda x: x["rate"],
    )

    return {
        "date": target_date.isoformat(),
        "total_revenue": total_revenue,
        "transaction_count": transaction_count,
        "average_transaction": average_transaction,
        "by_product": by_product,
        "by_category": by_category,
        "top_user": top_user,
        "free_drinks_count": free_drinks_count,
        "cash_transactions": cash_transactions,
        "balance_transactions": balance_transactions,
        "vat_breakdown": vat_breakdown,
    }

@router.get("/tagesabschluss/export")
def export_tagesabschluss(
    date: Optional[str] = None,
    db: Session = Depends(get_db),
    _: str = Depends(_require_admin),
):
    from datetime import date as _date
    import io

    # Reuse the same logic to get data
    if date:
        try:
            _date.fromisoformat(date)
        except ValueError:
            raise HTTPException(status_code=400, detail="Ungültiges Datumsformat. Erwartet: YYYY-MM-DD")

    # Call the report logic inline
    # We reproduce the query here to keep it self-contained
    from datetime import datetime as _dt
    if date:
        target_date = _date.fromisoformat(date)
    else:
        target_date = get_local_now().date()

    local_now = get_local_now()
    tz = local_now.tzinfo
    day_start = _dt(target_date.year, target_date.month, target_date.day, 0, 0, 0, tzinfo=tz)
    day_end   = _dt(target_date.year, target_date.month, target_date.day, 23, 59, 59, 999999, tzinfo=tz)

    txns = db.query(Transaction).filter(Transaction.timestamp >= day_start, Transaction.timestamp <= day_end).all()
    settings = _read_settings()
    balance_enabled = settings.get("balance_enabled", False)
    guest_user = db.query(models.User).filter_by(username="Gästeverkauf").first()
    guest_user_id = guest_user.id if guest_user else None

    total_revenue = 0.0
    product_stats: dict = {}
    category_stats: dict = {}
    user_spending: dict = {}
    free_drinks_count = 0
    cash_transactions = 0
    balance_transactions = 0

    for t in txns:
        total_revenue += t.total or 0.0
        is_cash = (not balance_enabled) or (t.user_id == guest_user_id)
        if is_cash:
            cash_transactions += 1
        else:
            balance_transactions += 1
        user = db.get(models.User, t.user_id)
        uname = (user.username if user else None) or t.username or f"#{t.user_id}"
        user_spending[uname] = user_spending.get(uname, 0.0) + (t.total or 0.0)
        items = db.query(TransactionItem).filter(TransactionItem.transaction_id == t.id).all()
        for item in items:
            amt = item.amount or 1
            prod = db.get(models.Product, item.product_id) if item.product_id else None
            if prod and prod.is_freedrink and item.price == 0:
                free_drinks_count += amt
                continue
            revenue = (item.price or 0.0) * amt
            pname = item.product_name or "Unbekannt"
            if pname not in product_stats:
                product_stats[pname] = {"count": 0, "revenue": 0.0}
            product_stats[pname]["count"] += amt
            product_stats[pname]["revenue"] += revenue
            cat = prod.category if prod else "Sonstige"
            if cat not in category_stats:
                category_stats[cat] = {"count": 0, "revenue": 0.0}
            category_stats[cat]["count"] += amt
            category_stats[cat]["revenue"] += revenue

    transaction_count = len(txns)
    # Ø nur über bezahlte Buchungen – reine Freigetränk-Buchungen (0 €) drücken ihn sonst
    paid_count = sum(1 for t in txns if (t.total or 0) > 0)
    average_transaction = round(total_revenue / paid_count, 2) if paid_count > 0 else 0.0
    total_revenue = round(total_revenue, 2)
    by_product = sorted(
        [{"name": k, "count": v["count"], "revenue": round(v["revenue"], 2)} for k, v in product_stats.items()],
        key=lambda x: x["revenue"], reverse=True,
    )
    by_category = sorted(
        [{"category": k, "count": v["count"], "revenue": round(v["revenue"], 2)} for k, v in category_stats.items()],
        key=lambda x: x["revenue"], reverse=True,
    )
    top_user = None
    if user_spending:
        top_uname = max(user_spending, key=lambda k: user_spending[k])
        top_user = {"username": top_uname, "spent": round(user_spending[top_uname], 2)}

    filename = f"tagesabschluss_{target_date.isoformat()}"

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
        ws.append([f"Tagesabschluss – {target_date.isoformat()}"])
        ws.merge_cells("A1:D1")
        ws["A1"].font = Font(bold=True, size=14)
        ws["A1"].alignment = Alignment(horizontal="left")
        ws.append([])

        ws.append(["Gesamtumsatz",       total_revenue])
        ws.append(["Transaktionen",      transaction_count])
        ws.append(["Ø Transaktionswert", average_transaction])
        ws.append(["Freigetränke",       free_drinks_count])
        ws.append(["Barzahlungen",       cash_transactions])
        ws.append(["Guthabenzahlungen",  balance_transactions])
        if top_user:
            ws.append(["Top-Kunde",      _xl_safe(top_user["username"])])
            ws.append(["Top-Kunde Umsatz", top_user["spent"]])
        for r_idx in range(3, ws.max_row + 1):
            cell = ws.cell(r_idx, 1)
            cell.font = Font(bold=True)
            val_cell = ws.cell(r_idx, 2)
            if isinstance(val_cell.value, float):
                val_cell.number_format = euro_fmt

        # ── Produkte ──
        add_section_title(ws, "Nach Produkt")
        add_header_row(ws, ["Produkt", "Anzahl", "Umsatz"])
        for p in by_product:
            ws.append([_xl_safe(p["name"]), p["count"], p["revenue"]])
            ws.cell(ws.max_row, 3).number_format = euro_fmt

        # ── Kategorien ──
        add_section_title(ws, "Nach Kategorie")
        add_header_row(ws, ["Kategorie", "Anzahl", "Umsatz"])
        for c in by_category:
            ws.append([_xl_safe(c["category"]), c["count"], c["revenue"]])
            ws.cell(ws.max_row, 3).number_format = euro_fmt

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
        writer.writerow([f"Tagesabschluss {target_date.isoformat()}"])
        writer.writerow([])
        writer.writerow(["Gesamtumsatz", f"{total_revenue:.2f} €"])
        writer.writerow(["Transaktionen", transaction_count])
        writer.writerow(["Ø Transaktionswert", f"{average_transaction:.2f} €"])
        writer.writerow(["Freigetränke", free_drinks_count])
        writer.writerow(["Barzahlungen", cash_transactions])
        writer.writerow(["Guthabenzahlungen", balance_transactions])
        if top_user:
            writer.writerow(["Top-Kunde", _xl_safe(top_user["username"]), f"{top_user['spent']:.2f} €"])
        writer.writerow([])
        writer.writerow(["Produkt", "Anzahl", "Umsatz"])
        for p in by_product:
            writer.writerow([_xl_safe(p["name"]), p["count"], f"{p['revenue']:.2f} €"])
        writer.writerow([])
        writer.writerow(["Kategorie", "Anzahl", "Umsatz"])
        for c in by_category:
            writer.writerow([_xl_safe(c["category"]), c["count"], f"{c['revenue']:.2f} €"])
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
    # Bereits per Karte bezahlte Käufe (payment "karte") werden auch im Wartungsmodus gebucht
    if trans.payment != "karte" and (text := maintenance.message(authorization)):
        raise HTTPException(status_code=503, detail=text)
    # Guthaben-, Budget- und Preisprüfung: services.process_transaction
    import hashlib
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
