from datetime import datetime, date
from typing import Any, List, Optional, Tuple, cast

import json
import logging
import os
import re
import threading
import requests
from sqlalchemy import func
from sqlalchemy.orm import Session

logger = logging.getLogger("kantine")

from models import get_local_now
import models, schemas
from models import Transaction, TransactionItem, User, Product, FreedrinkPool
from vereinsflieger import get_vereinsflieger_token, export_sale
import easyverein as _easyverein


_SETTINGS_DEFAULTS: dict = {
    "vereinsflieger_enabled": False,
    "ev_enabled": False,
    "balance_enabled": False,
    "min_balance": 0,
}

def _get_settings() -> dict:
    try:
        with open("settings.json", "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        logger.warning("settings.json nicht lesbar – verwende Standardwerte")
        return dict(_SETTINGS_DEFAULTS)


def _vereinsflieger_enabled_from_settings() -> bool:
    return bool(_get_settings().get("vereinsflieger_enabled", False))


def _ev_enabled_from_settings() -> bool:
    return bool(_get_settings().get("ev_enabled", False))


def monthly_spent(db: Session, user_id: int) -> float:
    """Summe der bezahlten Käufe eines Benutzers im laufenden Monat (Ortszeit)."""
    now = get_local_now()
    month_start = datetime(now.year, now.month, 1, tzinfo=now.tzinfo)
    spent = db.query(func.sum(Transaction.total)).filter(
        Transaction.user_id == user_id,
        Transaction.timestamp >= month_start,
        Transaction.total > 0,
    ).scalar() or 0.0
    return round(float(spent), 2)


def adjust_balance(db: Session, user_id: int, delta: float, floor: Optional[float] = None) -> bool:
    """Ändert users.balance atomar um delta (ein UPDATE statt Lesen-Ändern-Schreiben).
    Mit floor schlägt die Änderung fehl, wenn das Ergebnis darunter läge. Gibt zurück, ob gebucht wurde.
    Die Session-Kopie des Benutzers wird danach verworfen, damit sie den neuen Stand neu lädt."""
    new_balance = func.round(func.coalesce(User.balance, 0.0) + delta, 2)
    query = db.query(User).filter(User.id == user_id)
    if floor is not None:
        query = query.filter(new_balance >= floor)
    updated = query.update({User.balance: new_balance}, synchronize_session=False)
    user = db.get(User, user_id)
    if user is not None:
        db.expire(user, ["balance"])
    return bool(updated)


def _group_items(items) -> dict[tuple[int, float], dict]:
    """Fasst Positionen nach (Produkt, Preis) zusammen. Freigetränke (Preis 0) und bezahlte
    Stücke desselben Produkts bleiben so getrennte Positionen."""
    groups: dict[tuple[int, float], dict] = {}
    for item in items:
        group = groups.setdefault((item.product_id, round(item.price, 2)), {"amount": 0, "item": item})
        group["amount"] += item.amount
    return groups


def _validate_transaction(trans: schemas.TransactionIn, db_user: Optional[User], db: Session) -> None:
    """Prüft die von der Kasse gesendeten Positionen gegen die Produktdaten."""
    if not db_user:
        raise ValueError("Benutzer nicht gefunden")
    if not trans.items:
        raise ValueError("Warenkorb ist leer")
    is_guest = db_user.username == "Gästeverkauf"
    if db_user.pos_enabled is False and not is_guest:
        raise ValueError("Kassenzugang für dieses Mitglied ist deaktiviert")
    member_price = False
    if trans.member_price_by is not None:
        if not is_guest:
            raise ValueError("Mitgliederpreis-Freigabe nur im Gästeverkauf möglich")
        if not _get_settings().get("guest_member_price_enabled", False):
            raise ValueError("Gästeverkauf zu Mitgliederpreisen ist deaktiviert")
        sponsor = db.get(User, trans.member_price_by)
        if not sponsor or sponsor.username == "Gästeverkauf" or sponsor.pos_enabled is False:
            raise ValueError("Freigebendes Mitglied ungültig")
        member_price = True
    computed = 0.0
    for item in trans.items:
        if item.amount < 1:
            raise ValueError("Ungültige Menge")
        product = db.get(Product, item.product_id)
        if not product or product.deleted_at is not None:
            raise ValueError(f"Produkt „{item.product_name}“ ist nicht mehr verfügbar")
        # Mitgliederpreis gilt nicht für reine Gastprodukte (price 0 + guest_price)
        guest_only = (product.price or 0) == 0 and product.guest_price is not None
        use_guest_price = is_guest and product.guest_price is not None and (not member_price or guest_only)
        expected = product.guest_price if use_guest_price else product.price
        is_free = item.price == 0 and product.is_freedrink and not is_guest
        if not is_free and abs(item.price - float(expected or 0)) > 0.005:
            raise ValueError(f"Preis für „{product.name}“ hat sich geändert – bitte Warenkorb neu zusammenstellen")
        computed += item.price * item.amount
    if abs(computed - trans.total) > 0.01:
        raise ValueError("Summe stimmt nicht mit den Positionen überein")


# Ein uvicorn-Prozess mit Threadpool: Budgetprüfung und Abbuchung pro Mitglied serialisieren
_user_locks: dict[int, threading.Lock] = {}
_user_locks_guard = threading.Lock()


def _user_lock(user_id: int) -> threading.Lock:
    with _user_locks_guard:
        lock = _user_locks.get(user_id)
        if lock is None:
            lock = threading.Lock()
            _user_locks[user_id] = lock
        return lock


def process_transaction(trans: schemas.TransactionIn, db: Session) -> int:
    """Save transaction to DB and apply pool logic. Returns transaction ID.
    Vereinsflieger export is NOT done here — call export_transaction_to_vereinsflieger separately.
    """
    with _user_lock(trans.user_id):
        db_user = db.get(User, trans.user_id)
        _validate_transaction(trans, db_user, db)

        is_guest = db_user.username == "Gästeverkauf"

        # Budget vor dem Anlegen prüfen – so zählt die neue Buchung nicht schon im Monatsverbrauch mit
        if trans.total > 0 and db_user.monthly_budget_limit is not None and not is_guest:
            spent = monthly_spent(db, db_user.id)
            if spent + trans.total > db_user.monthly_budget_limit:
                remaining = max(0.0, db_user.monthly_budget_limit - spent)
                raise ValueError(f"Monatliches Budget überschritten. Verbleibend: {remaining:.2f} €")

        # 1) create transaction header
        db_trans = Transaction(
            user_id=trans.user_id, username=db_user.username, total=trans.total, timestamp=get_local_now(),
            comment=trans.comment or None,
        )
        db.add(db_trans)
        db.flush()  # assigns ID without committing; keeps operation atomic
        db.refresh(db_trans)

        if trans.total > 0 and _get_settings().get("balance_enabled") and not is_guest:
            if db_user.max_overdraft is not None:
                floor = -float(db_user.max_overdraft)
            else:
                floor = float(_get_settings().get("min_balance", 0))
            # Atomar in SQL statt Lesen-Ändern-Schreiben: parallele Buchungen und Aufladungen
            # für dasselbe Mitglied dürfen sich nicht gegenseitig überschreiben
            if not adjust_balance(db, db_user.id, -trans.total, floor=floor):
                db.rollback()
                current = float(db.get(User, trans.user_id).balance or 0.0)
                raise ValueError(f"Nicht genug Guthaben. Aktuell: {current:.2f} €, Limit: {floor:.2f} €")

        # 2) group items by (product_id, price)
        for (product_id, _price), data in _group_items(trans.items).items():
            item = data["item"]
            amount = data["amount"]
            db_product = db.get(Product, product_id)

            db_item = TransactionItem(
                transaction_id=db_trans.id,
                product_id=product_id,
                # Name aus der Produktdatenbank, nicht vom Client: landet in Abschluss und Kontoauszug
                product_name=db_product.name if db_product else item.product_name,
                price=item.price,
                amount=amount,
            )
            db.add(db_item)

            # free drink pool logic + stock decrement

            if db_product and db_product.stock is not None:
                db_product.stock = max(0, db_product.stock - amount)

            if db_product and db_product.is_kast:
                pool_key = f"kast_{product_id}"
                pool = db.query(FreedrinkPool).filter_by(category=pool_key).first()
                if not pool:
                    pool = FreedrinkPool(category=pool_key, count=0)
                    db.add(pool)
                pool.count += amount * db_product.kast_drinks

            if db_product and db_product.is_freedrink and item.price == 0:
                import json as _json
                kast_ids: list = []
                if db_product.freedrink_kast_ids:
                    try:
                        kast_ids = _json.loads(db_product.freedrink_kast_ids)
                    except Exception:
                        pass
                remaining = amount
                for kid in kast_ids:
                    if remaining <= 0:
                        break
                    pool = db.query(FreedrinkPool).filter_by(category=f"kast_{kid}").first()
                    if pool and pool.count > 0:
                        deduct = min(remaining, pool.count)
                        pool.count = max(0, pool.count - deduct)
                        remaining -= deduct
                # Kostenpflichtiges Produkt gratis nur, solange der Pool reicht
                if remaining > 0 and (db_product.price or 0) > 0:
                    db.rollback()
                    raise ValueError(f"Nicht genügend Freigetränke für „{db_product.name}“ verfügbar")

        db.commit()
        return int(db_trans.id)


def export_transaction_to_vereinsflieger(trans: schemas.TransactionIn, db_factory: Any) -> None:
    """Export transaction items to Vereinsflieger in the background.
    Uses its own DB session so it can run independently after the HTTP response.
    """
    if not _vereinsflieger_enabled_from_settings():
        return

    db: Session = db_factory()
    try:
        db_user = db.query(User).filter(User.id == trans.user_id).first()

        is_gastverkauf = db_user and db_user.username == "Gästeverkauf"
        if is_gastverkauf:
            memberid = (
                int(db_user.ext_memberid)
                if db_user.ext_memberid is not None
                else None
            )
        else:
            memberid = (
                int(db_user.ext_memberid) if db_user and db_user.ext_memberid is not None else None
            )

        if not memberid:
            return

        accesstoken = get_vereinsflieger_token()

        for (product_id, _price), data in _group_items(trans.items).items():
            item = data["item"]
            amount = data["amount"]
            if item.price == 0:
                comment = "Kantinenkauf: (Bestand - Freigetränk)"
            elif trans.comment:
                comment = trans.comment
            else:
                comment = "Kantinenkauf: " + get_local_now().strftime("%H:%M:%S")
            try:
                price = 0 if is_gastverkauf else item.price
                export_sale(accesstoken, product_id, amount, price, memberid, comment, db)
            except Exception as e:
                logger.error(f"Vereinsflieger Export fehlgeschlagen für Produkt {product_id}: {e}")
    except Exception as e:
        logger.error(f"Vereinsflieger Hintergrund-Export abgebrochen: {e}")
    finally:
        db.close()


def export_transaction_to_easyverein(trans: schemas.TransactionIn, db_factory: Any) -> None:
    """Exportiert eine Transaktion als Buchungseintrag nach easyVerein (Hintergrund-Task)."""
    if not _ev_enabled_from_settings():
        return

    db: Session = db_factory()
    try:
        db_user = db.query(User).filter(User.id == trans.user_id).first()
        if not db_user or not db_user.ext_memberid:
            return

        # Beschreibung aus Artikelnamen zusammenbauen
        parts = []
        for data in _group_items(trans.items).values():
            item = data["item"]
            amount = data["amount"]
            parts.append(f"{item.product_name} x{amount}" + (" (frei)" if item.price == 0 else ""))
        description = "Kantinenkauf: " + ", ".join(parts) if parts else "Kantinenkauf"

        _easyverein.export_booking_entry(
            ev_member_id=int(db_user.ext_memberid),
            amount=trans.total,
            description=description,
            booking_date=date.today(),
        )
    except Exception as e:
        logger.error(f"easyVerein Export fehlgeschlagen: {e}")
    finally:
        db.close()


def import_users_from_vereinsflieger(db: Session) -> List[str]:
    """Importiert alle Mitglieder mit der Rolle "VereinsKantine" aus Vereinsflieger.

    RFID wird übernommen wenn vorhanden, ist aber keine Pflicht.
    Bereits existierende Benutzernamen werden übersprungen.
    """
    base_url = "https://www.vereinsflieger.de/interface/rest"
    accesstoken = get_vereinsflieger_token()

    member_response = requests.post(
        f"{base_url}/user/list", data={"accesstoken": accesstoken}, timeout=30
    )
    member_response.raise_for_status()
    raw_data = member_response.json()

    if not isinstance(raw_data, dict):
        raise ValueError("Mitgliederliste ist kein Dictionary")
    members = list(raw_data.values())

    created_users: List[str] = []
    for m in members:
        if not isinstance(m, dict):
            continue
        roles = m.get("roles", [])
        if not isinstance(roles, list) or "VereinsKantine" not in roles:
            continue
        firstname = m.get("firstname", "").strip()
        lastname = m.get("lastname", "").strip()
        if not firstname or not lastname:
            continue
        username = f"{firstname} {lastname}"
        uid = m.get("uid")
        if not uid:
            continue
        rfid = None
        keymanagement = m.get("keymanagement", []) or []
        for key in keymanagement:
            if key.get("title") == "Schlüssel 2":
                candidate = str(key.get("keyname") or "").strip()
                if candidate:
                    rfid = candidate
                break
        email = str(m.get("email") or "").strip()
        if not re.fullmatch(r"[^@\s,;<>\"]+@[^@\s,;<>\"]+\.[^@\s,;<>\"]+", email):
            email = None
        existing = db.query(User).filter_by(username=username).first()
        if existing:
            if email and not existing.email:  # fehlende Adresse nachtragen, vorhandene nie überschreiben
                existing.email = email
            continue
        # RFID-Eindeutigkeitscheck: schon vergeben → nicht setzen
        if rfid and db.query(User).filter_by(rfid=rfid).first():
            rfid = None
        user = User(
            username=username,
            rfid=rfid,
            password=None,
            ext_memberid=m.get("memberid"),
            email=email,
        )
        db.add(user)
        db.flush()  # gleichnamige Mitglieder sonst doppelt → IntegrityError beim Commit
        created_users.append(username)
    db.commit()
    return created_users


def sync_articles_from_vereinsflieger(db: Session) -> int:
    """Fetch current articles from Vereinsflieger and update local products.

    Only articles matching the configured account are processed.
    Returns the number of articles added/updated.
    """
    base_url = "https://www.vereinsflieger.de/interface/rest"
    account = os.getenv("VEREINSFLIEGER_ACC") or os.getenv("VFL_ACC")
    accesstoken = get_vereinsflieger_token()

    r = requests.post(f"{base_url}/articles/list", data={"accesstoken": accesstoken}, timeout=30)
    r.raise_for_status()
    articles_raw = r.json()

    if isinstance(articles_raw, dict):
        if "articles" in articles_raw:
            articles = articles_raw["articles"]
        else:
            articles = [
                v
                for v in articles_raw.values()
                if isinstance(v, dict) and "designation" in v
            ]
    elif isinstance(articles_raw, list):
        articles = articles_raw
    else:
        raise ValueError(f"Unerwartete Struktur: {type(articles_raw)}")

    synced_count = 0
    for art in articles:
        if not isinstance(art, dict):
            continue
        if art.get("account") != account:
            continue
        name = art.get("designation")
        category = art.get("description")
        prices = art.get("prices")
        if not isinstance(prices, list) or len(prices) == 0:
            continue
        first_price = prices[0]
        if not isinstance(first_price, dict) or "unitprice" not in first_price:
            continue
        price = first_price["unitprice"]
        existing = db.query(Product).filter_by(name=name).first()
        if existing:
            existing.price = price  # type: ignore[assignment]
            existing.category = category  # type: ignore[assignment]
            existing.vereinsflieger_articleid = art.get("articleid")  # type: ignore[assignment]
            sp = art.get("prices")
            if isinstance(sp, list) and len(sp) > 0 and isinstance(sp[0], dict):
                existing.salestax = sp[0].get("salestax", 7)  # type: ignore[assignment]
            else:
                existing.salestax = 7  # type: ignore[assignment]
        else:
            sp = art.get("prices")
            salestax_val = 7
            if isinstance(sp, list) and len(sp) > 0 and isinstance(sp[0], dict):
                salestax_val = sp[0].get("salestax", 7)
            db.add(
                Product(
                    name=name,
                    price=price,
                    category=category,
                    salestax=salestax_val,
                    vereinsflieger_articleid=art.get("articleid"),
                )
            )
            db.flush()  # doppelte Bezeichnung in der Liste → beim zweiten Mal aktualisieren
        synced_count += 1
    db.commit()
    return synced_count
