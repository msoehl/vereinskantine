"""Benutzer, Guthaben, Kontoauszug und Import."""
import math
import models
import re
import schemas
from database import get_db
from datetime import datetime, timedelta
from fastapi import APIRouter, Depends, File, Header, HTTPException, Request, UploadFile
from fastapi.responses import StreamingResponse
from models import ActivityLog, Transaction, TransactionItem, get_local_now
from textutil import parse_birthdate
from services import adjust_balance, import_users_from_vereinsflieger
from sqlalchemy.orm import Session
from typing import Optional
from api.demo import BLOCKED_TEXT, DEMO_ACCOUNTS
from api.core import _DEMO_MODE, _read_settings, _xl_safe, log_activity, pwd_context
from api.realtime import manager
from api.sessions import _drop_sessions, _get_session, _require_admin, _require_kasse_or_admin

router = APIRouter()


def _staff(authorization: Optional[str] = Header(default=None), _: str = Depends(_require_admin)) -> dict:
    """Verwalter oder Administrator, mit Rolle: {"username", "role"}."""
    return _get_session(authorization)


def _members_only(actor: dict, target: Optional[models.User] = None, values: Optional[dict] = None) -> None:
    """Verwalter pflegen nur Mitglieder. Wer Rollen, Passwörter oder höhere Konten ändern dürfte,
    könnte sich selbst zum Administrator machen."""
    if actor["role"] == "Administrator":
        return
    values = values or {}
    if (target and (target.role != "Mitglied" or target.username == "Gästeverkauf")) \
            or values.get("role", "Mitglied") != "Mitglied" or values.get("password") \
            or (values.get("admin_enabled") and not (target and target.admin_enabled)):
        raise HTTPException(status_code=403, detail="Verwalter dürfen nur Mitglieder anlegen und bearbeiten")


@router.post("/import-users/csv")
async def import_users_from_csv(
    request: Request,
    file: UploadFile = File(...),
    col_vorname: str = "Vorname",
    col_nachname: str = "Nachname",
    col_rfid: str = "",
    col_mitgliedsnr: str = "",
    db: Session = Depends(get_db),
    actor: dict = Depends(_staff),
):
    """CSV-Import für Mitglieder. Spaltenbezeichnungen per Query-Parameter konfigurierbar."""
    import csv
    import io

    content = await file.read()
    try:
        text = content.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = content.decode("latin-1")

    # Trennzeichen aus der Kopfzeile ablesen: deutsches Excel exportiert mit Semikolon
    header = text.split("\n", 1)[0]
    delimiter = max(",;\t", key=header.count)
    reader = csv.DictReader(io.StringIO(text), delimiter=delimiter)
    if reader.fieldnames is None:
        raise HTTPException(status_code=400, detail="CSV-Datei leer oder ohne Kopfzeile")

    created_users: list[str] = []
    skipped: list[str] = []
    mail_column = next((name for name in reader.fieldnames
                        if (name or "").strip().lower() in ("e-mail", "email", "mail", "e-mail-adresse", "emailadresse")), None)

    birth_column = next((name for name in reader.fieldnames
                         if (name or "").strip().lower() in ("geburtsdatum", "geburtstag", "geb.datum")), None)

    for row in reader:
        firstname = (row.get(col_vorname) or "").strip()
        lastname = (row.get(col_nachname) or "").strip()
        if not firstname or not lastname:
            skipped.append(str(row))
            continue
        username = f"{firstname} {lastname}"
        rfid = (row.get(col_rfid) or "").strip() if col_rfid else None
        memberid_raw = (row.get(col_mitgliedsnr) or "").strip() if col_mitgliedsnr else None
        memberid: int | None = None
        if memberid_raw:
            try:
                memberid = int(memberid_raw)
            except ValueError:
                pass

        try:
            email = _clean_email(row.get(mail_column)) if mail_column else None
        except HTTPException:
            email = None

        try:
            birthdate = parse_birthdate(row.get(birth_column)) if birth_column else None
        except ValueError:
            birthdate = None

        existing = db.query(models.User).filter_by(username=username).first()
        if existing:
            if birthdate and not existing.birthdate:
                existing.birthdate = birthdate
            if email and not existing.email:  # fehlende Adresse nachtragen, vorhandene nie überschreiben
                existing.email = email
            skipped.append(username)
            continue
        if rfid and db.query(models.User).filter_by(rfid=rfid).first():
            rfid = None

        db.add(models.User(username=username, rfid=rfid or None, password=None, ext_memberid=memberid, email=email,
                           birthdate=birthdate))
        db.flush()  # sonst sieht die Prüfung oben Doppelte innerhalb derselben Datei nicht
        created_users.append(username)

    db.commit()
    log_activity(db, "import", "user", None, None, f'{len(created_users)} Benutzer per CSV importiert', user=actor["username"])
    manager.broadcast_sync("users_changed")
    return {"imported": created_users, "skipped": len(skipped)}

@router.get("/users", response_model=list[schemas.UserOut])
def get_users(db: Session = Depends(get_db), _: None = Depends(_require_kasse_or_admin)):
    return db.query(models.User).all()

def _check_user_unique(db: Session, username: str, rfid: Optional[str], exclude_id: Optional[int] = None) -> None:
    """username und rfid sind in der DB eindeutig → verständliche 400 statt IntegrityError."""
    if not username or not username.strip():
        raise HTTPException(status_code=400, detail="Benutzername darf nicht leer sein")
    query = db.query(models.User)
    if exclude_id is not None:
        query = query.filter(models.User.id != exclude_id)
    if query.filter(models.User.username == username).first():
        raise HTTPException(status_code=400, detail=f"Benutzername „{username}“ ist bereits vergeben")
    if rfid:
        other = query.filter(models.User.rfid == rfid).first()
        if other:
            raise HTTPException(status_code=400, detail=f"RFID ist bereits „{other.username}“ zugeordnet")

def _clean_email(value: Optional[str]) -> Optional[str]:
    address = (value or "").strip()
    if not address:
        return None
    if len(address) > 200 or not re.fullmatch(r"[^@\s,;<>\"]+@[^@\s,;<>\"]+\.[^@\s,;<>\"]+", address):
        raise HTTPException(status_code=400, detail="Bitte eine gültige E-Mail-Adresse angeben")
    return address

@router.post("/users", response_model=schemas.UserOut)
def create_user(user: schemas.UserCreate, request: Request, db: Session = Depends(get_db), actor: dict = Depends(_staff)):
    _members_only(actor, values=user.model_dump())
    _check_user_unique(db, user.username, user.rfid)
    user.email = _clean_email(user.email)
    if user.password:
        hashed = pwd_context.hash(user.password)
    else:
        hashed = None
    db_user = models.User(**{**user.model_dump(), "password": hashed})
    db.add(db_user)
    db.commit()
    db.refresh(db_user)
    log_activity(db, "add", "user", db_user.id, db_user.username, f'Benutzer "{db_user.username}" mit RFID "{db_user.rfid}" erstellt', user=actor["username"])
    manager.broadcast_sync("users_changed")
    return db_user

def _ensure_other_active_admin(db: Session, user_id: int) -> None:
    """Verhindert, dass der letzte aktive Administrator gelöscht, deaktiviert oder herabgestuft wird."""
    other = db.query(models.User).filter(
        models.User.role == "Administrator",
        models.User.admin_enabled == True,
        models.User.id != user_id,
    ).first()
    if not other:
        raise HTTPException(status_code=400, detail="Der letzte aktive Administrator kann nicht entfernt werden")

@router.put("/users/{id}", response_model=schemas.UserOut)
def update_user(id: int, user: schemas.UserUpdate, request: Request, db: Session = Depends(get_db), actor: dict = Depends(_staff)):
    db_user = db.get(models.User, id)
    if not db_user:
        raise HTTPException(status_code=404, detail="Benutzer nicht gefunden")
    update_data = user.model_dump(exclude_unset=True)
    _members_only(actor, db_user, update_data)
    if "email" in update_data:
        update_data["email"] = _clean_email(update_data["email"])
        if update_data["email"] != db_user.email:
            db_user.lowbalance_warned = False  # die neue Adresse hat noch keine Warnung bekommen
    for flag in ("mail_lowbalance", "mail_statement"):
        if update_data.get(flag, False) is None:
            del update_data[flag]
    if db_user.role == "Administrator" and db_user.admin_enabled and (
        update_data.get("role", db_user.role) != "Administrator"
        or not update_data.get("admin_enabled", db_user.admin_enabled)
    ):
        _ensure_other_active_admin(db, id)
    _check_user_unique(db, update_data.get("username", db_user.username), update_data.get("rfid"), exclude_id=id)
    old_username = db_user.username
    # Diese Änderungen betreffen die Anmeldung → bestehende Sitzungen beenden
    logout_needed = bool(update_data.get("password")) or any(
        k in update_data and update_data[k] != getattr(db_user, k)
        for k in ("username", "role", "admin_enabled")
    )
    if _DEMO_MODE and db_user.username in DEMO_ACCOUNTS and logout_needed:
        raise HTTPException(status_code=403, detail=BLOCKED_TEXT)
    if "password" in update_data:
        raw_pw = update_data["password"]
        if raw_pw:
            update_data["password"] = pwd_context.hash(raw_pw)
        else:
            del update_data["password"]
    if "kassen_pin" in update_data:
        # null → PIN zurücksetzen; anderer Wert wird ignoriert (PIN nur per /kasse/set-pin setzen)
        if update_data["kassen_pin"] is not None:
            del update_data["kassen_pin"]
    for attr, value in update_data.items():
        setattr(db_user, attr, value)
    db.commit()
    db.refresh(db_user)
    if logout_needed:
        _drop_sessions(old_username)
    log_activity(db, "edit", "user", db_user.id, db_user.username, f'Benutzer "{db_user.username}" (ID: {id}) aktualisiert', user=actor["username"])
    manager.broadcast_sync("users_changed")
    return db_user

# Passt zu den Protokolleinträgen aus update_balance() und _settle_topup()
_BALANCE_LOG_RE = re.compile(r"^Guthaben (aufgeladen|abgebucht): \+?(\d+(?:\.\d+)?) €")

@router.get("/users/{user_id}/kontoauszug")
def get_kontoauszug(
    user_id: int,
    month: Optional[str] = None,
    db: Session = Depends(get_db),
    _: str = Depends(_require_admin),
):
    """Gibt alle Transaktionen eines Benutzers für einen Monat zurück (YYYY-MM)."""
    from datetime import date as _date, datetime as _dt
    db_user = db.get(models.User, user_id)
    if not db_user:
        raise HTTPException(status_code=404, detail="Benutzer nicht gefunden")

    if month:
        try:
            year, mon = int(month[:4]), int(month[5:7])
            datetime(year, mon, 1)  # lehnt z. B. Monat 13 ab
        except Exception:
            raise HTTPException(status_code=400, detail="Ungültiges Format. Erwartet: YYYY-MM")
    else:
        now = get_local_now()
        year, mon = now.year, now.month

    tz = get_local_now().tzinfo
    import calendar
    last_day = calendar.monthrange(year, mon)[1]
    month_start = _dt(year, mon, 1, 0, 0, 0, tzinfo=tz)
    month_end   = _dt(year, mon, last_day, 23, 59, 59, 999999, tzinfo=tz)

    txns = (
        db.query(Transaction)
        .filter(Transaction.user_id == user_id,
                Transaction.timestamp >= month_start,
                Transaction.timestamp <= month_end)
        .order_by(Transaction.timestamp)
        .all()
    )

    # Guthaben rückwärts berechnen: vom aktuellen Stand alle späteren Änderungen abziehen.
    # Änderungen sind Käufe sowie Aufladungen/Abbuchungen (nur im Aktivitätsprotokoll erfasst).
    changes = [
        (t.timestamp, -t.total) for t in db.query(Transaction)
        .filter(Transaction.user_id == user_id,
                Transaction.timestamp >= month_start,
                Transaction.total > 0)
        .all()
    ]
    for entry in db.query(ActivityLog).filter(ActivityLog.entity_type == "user",
                                              ActivityLog.entity_id == user_id,
                                              ActivityLog.timestamp >= month_start).all():
        found = _BALANCE_LOG_RE.match(entry.description or "")
        if found:
            amount = float(found.group(2))
            changes.append((entry.timestamp, amount if found.group(1) == "aufgeladen" else -amount))

    rows = []
    current = float(db_user.balance or 0.0)
    for t in txns:
        balance_after  = round(current - sum(delta for ts, delta in changes if ts > t.timestamp), 2)
        balance_before = round(balance_after + (t.total or 0.0), 2)
        items_str = ", ".join(
            f"{i.product_name} x{i.amount}" for i in
            db.query(TransactionItem).filter(TransactionItem.transaction_id == t.id).all()
        )
        rows.append({
            "id": t.id,
            "timestamp": t.timestamp.isoformat(),
            "total": t.total,
            "comment": t.comment or "",
            "items": items_str,
            "balance_before": balance_before,
            "balance_after": balance_after,
        })

    total_spent = round(sum(t["total"] for t in rows if t["total"] > 0), 2)
    return {
        "user_id": user_id,
        "username": db_user.username,
        "month": f"{year:04d}-{mon:02d}",
        "transactions": rows,
        "total_spent": total_spent,
        "current_balance": float(db_user.balance or 0.0),
    }

@router.get("/users/{user_id}/kontoauszug/export")
def export_kontoauszug(
    user_id: int,
    month: Optional[str] = None,
    db: Session = Depends(get_db),
    _: str = Depends(_require_admin),
):
    import io
    import calendar
    from datetime import datetime as _dt
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill, Alignment, Border, Side

    db_user = db.get(models.User, user_id)
    if not db_user:
        raise HTTPException(status_code=404, detail="Benutzer nicht gefunden")

    if month:
        try:
            year, mon = int(month[:4]), int(month[5:7])
            datetime(year, mon, 1)  # lehnt z. B. Monat 13 ab
        except Exception:
            raise HTTPException(status_code=400, detail="Ungültiges Format. Erwartet: YYYY-MM")
    else:
        now = get_local_now()
        year, mon = now.year, now.month

    # Reuse JSON endpoint logic via direct call
    data = get_kontoauszug(user_id=user_id, month=f"{year:04d}-{mon:02d}", db=db, _=_)

    wb = Workbook()
    ws = wb.active
    ws.title = "Kontoauszug"

    header_fill = PatternFill("solid", fgColor="1E293B")
    header_font = Font(bold=True, color="FFFFFF", size=11)
    thin = Border(bottom=Side(style="thin", color="CBD5E1"))

    ws.append([_xl_safe(f"Kontoauszug – {db_user.username}"), f"{year:04d}-{mon:02d}"])
    ws["A1"].font = Font(bold=True, size=13)
    ws.append([])
    ws.append(["Datum", "Transaktions-ID", "Artikel", "Betrag (€)", "Guthaben vorher (€)", "Guthaben nachher (€)", "Kommentar"])
    for cell in ws[3]:
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="center")

    for row in data["transactions"]:
        ws.append([
            row["timestamp"][:16].replace("T", " "),
            row["id"],
            _xl_safe(row["items"]),
            row["total"],
            row["balance_before"],
            row["balance_after"],
            _xl_safe(row["comment"]),
        ])
        for cell in ws[ws.max_row]:
            cell.border = thin

    ws.append([])
    ws.append(["Gesamt ausgegeben:", data["total_spent"], "", "", "Aktuelles Guthaben:", data["current_balance"]])
    ws[ws.max_row][0].font = Font(bold=True)

    col_widths = [20, 16, 45, 14, 20, 22, 30]
    for i, w in enumerate(col_widths, 1):
        ws.column_dimensions[ws.cell(row=1, column=i).column_letter].width = w

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    filename = f"kontoauszug_{re.sub(r'[^A-Za-z0-9_-]', '_', db_user.username)}_{year:04d}-{mon:02d}.xlsx"
    return StreamingResponse(
        buf,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )

@router.post("/users/{user_id}/balance")
def update_balance(
    user_id: int,
    body: schemas.BalanceUpdate,
    request: Request,
    db: Session = Depends(get_db),
    admin_user: str = Depends(_require_admin),
):
    """Guthaben aufladen (positiver Betrag) oder abbuchen (negativer Betrag)."""
    db_user = db.get(models.User, user_id)
    if not db_user:
        raise HTTPException(status_code=404, detail="Benutzer nicht gefunden")
    if not db_user.pos_enabled:
        raise HTTPException(status_code=400, detail="Nur Benutzer mit Kassenzugang können Guthaben haben")
    if db_user.username == "Gästeverkauf":
        raise HTTPException(status_code=400, detail="Gästeverkauf-Benutzer können kein Guthaben haben")
    amount = body.amount
    if not math.isfinite(amount) or abs(amount) > 10000:
        raise HTTPException(status_code=400, detail="Ungültiger Betrag")
    floor = None
    if amount < 0:
        if db_user.max_overdraft is not None:
            floor = -float(db_user.max_overdraft)
        else:
            floor = float(_read_settings().get("min_balance", 0))
    if not adjust_balance(db, db_user.id, amount, floor=floor):
        db.rollback()
        raise HTTPException(status_code=400, detail=f"Guthaben kann nicht unter {floor:.2f} € sinken")
    db.commit()
    db.refresh(db_user)
    action = "aufgeladen" if amount >= 0 else "abgebucht"
    log_activity(db, "edit", "user", db_user.id, db_user.username,
                 f'Guthaben {action}: {abs(amount):.2f} € (neu: {db_user.balance:.2f} €)',
                 user=admin_user)
    manager.broadcast_sync("users_changed")
    return {"balance": db_user.balance}

@router.delete("/users/{user_id}")
def delete_user(user_id: int, request: Request, db: Session = Depends(get_db), actor: dict = Depends(_staff)):
    user = db.query(models.User).filter(models.User.id == user_id).first()
    if user:
        _members_only(actor, user)
    if _DEMO_MODE and user and user.username in DEMO_ACCOUNTS:
        raise HTTPException(status_code=403, detail=BLOCKED_TEXT)
    if user and db.query(Transaction).filter(Transaction.user_id == user_id).first():
        # Buchungen verweisen per Fremdschlüssel auf den Benutzer und sollen für die
        # Abrechnung erhalten bleiben
        raise HTTPException(
            status_code=400,
            detail=f"„{user.username}“ hat bereits Buchungen und kann nicht gelöscht werden. "
                   "Stattdessen den Kassenzugang deaktivieren.",
        )
    if user and user.role == "Administrator" and user.admin_enabled:
        _ensure_other_active_admin(db, user_id)
    if user and db.query(models.PendingTopup).filter(
        models.PendingTopup.user_id == user_id, models.PendingTopup.credited == False,
        models.PendingTopup.created_at >= get_local_now() - timedelta(hours=24),
    ).first():
        # Offene Aufladung würde sonst später einem neuen Benutzer mit derselben ID gutgeschrieben
        raise HTTPException(
            status_code=400,
            detail=f"„{user.username}“ hat eine offene Kartenaufladung und kann gerade nicht gelöscht werden.",
        )
    if user:
        username = user.username
        db.delete(user)
        db.commit()
        _drop_sessions(username)
        log_activity(db, "delete", "user", user_id, username, f'Benutzer "{username}" (ID: {user_id}) gelöscht', user=actor["username"])
        manager.broadcast_sync("users_changed")
        return {"message": "Benutzer gelöscht"}
    else:
        raise HTTPException(status_code=404, detail="Benutzer nicht gefunden")

_DEMO_VFL_USERS = [
    {"id": 1001, "firstname": "Max",    "lastname": "Mustermann", "email": "max@demo.de",    "memberid": "1001"},
    {"id": 1002, "firstname": "Anna",   "lastname": "Beispiel",   "email": "anna@demo.de",   "memberid": "1002"},
    {"id": 1003, "firstname": "Klaus",  "lastname": "Demo",       "email": "klaus@demo.de",  "memberid": "1003"},
    {"id": 1004, "firstname": "Sophie", "lastname": "Muster",     "email": "sophie@demo.de", "memberid": "1004"},
    {"id": 1005, "firstname": "Felix",  "lastname": "Test",       "email": "felix@demo.de",  "memberid": "1005"},
]

@router.post("/import-users/vereinsflieger")
def import_users_from_vereinsflieger_endpoint(request: Request, db: Session = Depends(get_db), actor: dict = Depends(_staff)):
    if _DEMO_MODE:
        imported = []
        for u in _DEMO_VFL_USERS:
            username = f"{u['firstname']} {u['lastname']}"
            exists = db.query(models.User).filter(models.User.username == username).first()
            if not exists:
                db.add(models.User(username=username, role="Mitglied", pos_enabled=True,
                                   rfid=f"DEMO{u['memberid']}", admin_enabled=False))
                imported.append(username)
        db.commit()
        if imported:
            manager.broadcast_sync("users_changed")
        log_activity(db, "import", "user", None, None, f'{len(imported)} Demo-Benutzer importiert', user=actor["username"])
        return {"imported": imported}
    try:
        result = import_users_from_vereinsflieger(db)
        summary = (f'Vereinsflieger-Abgleich: {len(result["created"])} neu, {len(result["updated"])} aktualisiert, '
                   f'{len(result["deactivated"])} deaktiviert')
        if result["deactivated"]:
            summary += f' ({", ".join(result["deactivated"])})'
        log_activity(db, "import", "user", None, None, summary[:500], user=actor["username"])
        manager.broadcast_sync("users_changed")
        return {"imported": result["created"], "updated": result["updated"], "deactivated": result["deactivated"]}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
