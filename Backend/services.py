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
import vereinsflieger
from textutil import age_on
import vf_queue
from textutil import number
from vereinsflieger import get_vereinsflieger_token


_SETTINGS_DEFAULTS: dict = {
    "vereinsflieger_enabled": False,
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
        # Nur Rundungsrauschen zulassen: eine Toleranz je Stück summiert sich bei großen Mengen
        if not is_free and (item.price < 0 or abs(item.price - float(expected or 0)) > 1e-6):
            raise ValueError(f"Preis für „{product.name}“ hat sich geändert – bitte Warenkorb neu zusammenstellen")
        # Jugendschutz; ohne hinterlegtes Geburtsdatum und im Gästeverkauf nicht prüfbar
        age = None if is_guest else age_on(db_user.birthdate, get_local_now().date())
        if age is not None and age < (product.min_age or 0):
            raise ValueError(f"„{product.name}“ gibt es erst ab {product.min_age} Jahren")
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


def process_transaction(trans: schemas.TransactionIn, db: Session,
                        paid: Optional[models.PendingSale] = None) -> int:
    """Save transaction to DB and apply pool logic. Returns transaction ID.
    Für Vereinsflieger wird der Verkauf nur vorgemerkt; gesendet wird über vf_queue.send_open.
    `paid`: schon bezahlte Kartenzahlung. Ihr Warenkorb wurde vor dem Bezahlen geprüft und wird
    gebucht, auch wenn sich Preise inzwischen geändert haben.
    """
    with _user_lock(trans.user_id):
        db_user = db.get(User, trans.user_id)
        if paid is None:
            _validate_transaction(trans, db_user, db)
        elif not db_user:
            raise ValueError("Benutzer nicht gefunden")

        is_guest = db_user.username == "Gästeverkauf"

        # Budget vor dem Anlegen prüfen – so zählt die neue Buchung nicht schon im Monatsverbrauch mit
        if trans.total > 0 and db_user.monthly_budget_limit is not None and not is_guest:
            spent = monthly_spent(db, db_user.id)
            if spent + trans.total > db_user.monthly_budget_limit:
                remaining = max(0.0, db_user.monthly_budget_limit - spent)
                raise ValueError(f"Monatliches Budget überschritten. Verbleibend: {remaining:.2f} €")

        # 1) create transaction header
        db_trans = Transaction(
            user_id=trans.user_id, username=db_user.username, total=trans.total,
            timestamp=paid.created_at if paid else get_local_now(),
            comment=trans.comment or None, balance_charged=False, client_id=trans.client_id,
            payment=trans.payment, kind="gast" if is_guest else (trans.kind or "normal"),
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
            db_trans.balance_charged = True
            db_trans.payment = "guthaben"

        # 2) group items by (product_id, price)
        vf_lines = []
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
                salestax=db_product.salestax if db_product else None,
            )
            db.add(db_item)
            vf_lines.append((db_product, db_item.product_name, item.price, amount))

            # free drink pool logic + stock decrement

            if db_product and db_product.stock is not None:
                db_item.stock_deducted = max(0, min(amount, db_product.stock))
                db_product.stock = max(0, db_product.stock - amount)
            else:
                db_item.stock_deducted = 0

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

        if _vereinsflieger_enabled_from_settings():
            vf_queue.enqueue(db, db_trans.id, db_user, vf_lines, trans.comment)

        if paid is not None:
            paid.transaction_id = db_trans.id  # im selben Commit: die Zahlung wird nie zweimal gebucht
        db.commit()
        return int(db_trans.id)


def _rfid_of(member: dict) -> Optional[str]:
    for key in member.get("keymanagement", []) or []:
        if isinstance(key, dict) and key.get("title") == "RFID-Transponder":
            return str(key.get("keyname") or "").strip() or None
    return None


def _has_left(member: dict) -> bool:
    end = str(member.get("memberend") or "")[:10]
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", end) or end.startswith("0000"):
        return False
    return end < get_local_now().date().isoformat()


def import_users_from_vereinsflieger(db: Session) -> dict:
    """Gleicht die Mitglieder mit Vereinsflieger ab.

    Neu angelegt werden Mitglieder mit einer Rolle, die mit "Vereinskantine" beginnt (Groß- und
    Kleinschreibung egal). Bei vorhandenen werden ein
    geänderter Chip übernommen und fehlende Angaben ergänzt. Wer ausgetreten ist (Austrittsdatum
    in der Vergangenheit), wird deaktiviert – außer Administratoren.
    Rückgabe: {"created": [Namen], "updated": [Namen], "deactivated": [Namen]}.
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
    members = [m for m in raw_data.values() if isinstance(m, dict)]

    result: dict = {"created": [], "updated": [], "deactivated": []}
    for m in members:
        firstname = str(m.get("firstname") or "").strip()
        lastname = str(m.get("lastname") or "").strip()
        username = f"{firstname} {lastname}".strip()
        raw_id = str(m.get("memberid") or "").strip()
        memberid = int(raw_id) if raw_id.isdigit() and int(raw_id) > 0 else None
        by_id = db.query(User).filter(User.ext_memberid == memberid).first() if memberid else None
        # Das Gästekonto trägt oft eine Mitgliedsnummer für die Buchung – es ist kein Mitglied
        if by_id and by_id.username == "Gästeverkauf":
            by_id = None

        if _has_left(m):
            # Nur über die Mitgliedsnummer: bei Namensgleichheit träfe es sonst den Falschen
            if by_id and by_id.role != "Administrator" and (by_id.pos_enabled or by_id.admin_enabled):
                by_id.pos_enabled = False
                by_id.admin_enabled = False
                result["deactivated"].append(by_id.username)
            continue

        roles = m.get("roles", [])
        if not isinstance(roles, list) or not any(str(r).lower().startswith("vereinskantine") for r in roles):
            continue
        if not firstname or not lastname or not m.get("uid"):
            continue
        rfid = _rfid_of(m)
        email = str(m.get("email") or "").strip()
        if not re.fullmatch(r"[^@\s,;<>\"]+@[^@\s,;<>\"]+\.[^@\s,;<>\"]+", email):
            email = None

        user = by_id or db.query(User).filter_by(username=username).first()
        if user:
            changed = False
            if rfid and rfid != user.rfid:
                owner = db.query(User).filter_by(rfid=rfid).first()
                if not owner:
                    user.rfid = rfid
                    changed = True
            if email and not user.email:  # fehlende Adresse nachtragen, vorhandene nie überschreiben
                user.email = email
                changed = True
            if memberid and not user.ext_memberid:
                user.ext_memberid = memberid
                changed = True
            if changed:
                db.flush()
                result["updated"].append(user.username)
            continue
        # RFID-Eindeutigkeitscheck: schon vergeben → nicht setzen
        if rfid and db.query(User).filter_by(rfid=rfid).first():
            rfid = None
        db.add(User(username=username, rfid=rfid, password=None, ext_memberid=memberid, email=email))
        db.flush()  # gleichnamige Mitglieder sonst doppelt → IntegrityError beim Commit
        result["created"].append(username)
    db.commit()
    return result


def _importable_articles() -> list:
    """Die Artikel des eingestellten Kontos mit heute gültigem Preis, je Artikel ein Eintrag."""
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

    result = []
    for art in articles:
        if not isinstance(art, dict):
            continue
        if art.get("account") != account:
            continue
        name = art.get("designation")
        current = vereinsflieger.current_price(art.get("prices"))
        if not name or not current:
            continue
        price = number(current["unitprice"])
        if price is None or price < 0:
            continue
        salestax = number(current.get("salestax"))
        if salestax is None:
            salestax = 7
        # Zweiter Preis desselben Artikels in Vereinsflieger = Gastpreis. Gibt es nur einen Preis,
        # bleibt ein von Hand eingetragener Gastpreis erhalten.
        guest = vereinsflieger.guest_price_entry(art.get("prices"))
        result.append({
            "key": str(art.get("articleid") or name), "name": name, "category": art.get("description"),
            "price": price, "guest_price": number(guest["unitprice"]) if guest else None,
            "salestax": salestax, "raw": art,
        })
    return result


def preview_articles_from_vereinsflieger(db: Session) -> list:
    """Was der Import anbieten kann. status: new | imported | deleted | blocked."""
    blocked = {key for (key,) in db.query(models.BlockedArticle.article_key)}
    products = {p.name: p for p in db.query(Product)}
    result = []
    for article in _importable_articles():
        product = products.get(article["name"])
        if article["key"] in blocked:
            status = "blocked"
        elif product is None:
            status = "new"
        else:
            status = "deleted" if product.deleted_at is not None else "imported"
        result.append({**{k: article[k] for k in ("key", "name", "category", "price", "guest_price")}, "status": status})
    return sorted(result, key=lambda a: (str(a["category"] or "").lower(), a["name"].lower()))


def sync_articles_from_vereinsflieger(db: Session, selected: Optional[list] = None,
                                      offered: Optional[list] = None) -> int:
    """Fetch current articles from Vereinsflieger and update local products.

    Only articles matching the configured account are processed.
    `selected`: diese werden importiert. Die übrigen aus `offered` (die angezeigte Liste) kommen auf die
    Sperrliste; was seitdem neu dazukam, bleibt unberührt. Ohne Auswahl wird alles importiert, was weder
    gesperrt noch gelöscht ist.
    Returns the number of articles added/updated.
    """
    with_stock = bool(_get_settings().get("vereinsflieger_stock_enabled"))
    blocked = {b.article_key: b for b in db.query(models.BlockedArticle)}
    chosen = None if selected is None else set(selected)
    shown = set(offered or [])
    synced_count = 0
    for article in _importable_articles():
        key, name = article["key"], article["name"]
        if chosen is None:
            if key in blocked:
                continue
        elif key not in chosen:
            if key in shown and key not in blocked:
                blocked[key] = models.BlockedArticle(article_key=key, name=name)
                db.add(blocked[key])
            continue
        elif key in blocked:
            db.delete(blocked.pop(key))

        art = article["raw"]
        price, guest_price = article["price"], article["guest_price"]
        category, salestax = article["category"], article["salestax"]
        existing = db.query(Product).filter_by(name=name).first()
        if existing and existing.deleted_at is not None:
            if chosen is None:
                continue
            existing.deleted_at = None  # ausdrücklich ausgewählt: wieder sichtbar
        if existing:
            existing.price = price  # type: ignore[assignment]
            if guest_price is not None:
                existing.guest_price = guest_price  # type: ignore[assignment]
            existing.category = category  # type: ignore[assignment]
            existing.vereinsflieger_articleid = art.get("articleid")  # type: ignore[assignment]
            existing.salestax = salestax  # type: ignore[assignment]
        else:
            existing = Product(name=name, price=price, category=category, salestax=salestax,
                               guest_price=guest_price, vereinsflieger_articleid=art.get("articleid"))
            db.add(existing)
            db.flush()  # doppelte Bezeichnung in der Liste → beim zweiten Mal aktualisieren
        if with_stock:
            _apply_stock(db, existing, art)
        synced_count += 1
    db.commit()
    return synced_count


def _apply_stock(db: Session, product: Product, article: dict) -> bool:
    """Übernimmt den Bestand eines Bestandsartikels. Noch nicht übertragene Verkäufe kennt
    Vereinsflieger nicht, sie werden abgezogen."""
    stock = number(article.get("stock"))
    if str(article.get("stockarticle")) != "1" or stock is None:
        return False
    new = max(0, int(stock) - vf_queue.open_amount(db, product.id))
    changed = new != product.stock
    product.stock = new
    return changed


def refresh_stock_from_vereinsflieger(db: Session) -> int:
    """Holt nur die Lagerbestände der verknüpften Produkte. Rückgabe: Anzahl Änderungen."""
    articles = {str(a.get("articleid")): a for a in vereinsflieger.fetch_articles(get_vereinsflieger_token())}
    changed = 0
    products = db.query(Product).filter(Product.vereinsflieger_articleid.isnot(None), Product.deleted_at.is_(None))
    for product in products.all():
        article = articles.get(str(product.vereinsflieger_articleid))
        if article and _apply_stock(db, product, article):
            changed += 1
    db.commit()
    return changed
