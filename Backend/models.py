from sqlalchemy import Column, Integer, String, Float, ForeignKey, DateTime, Boolean, UniqueConstraint, LargeBinary
from sqlalchemy.orm import relationship, DeclarativeBase
from datetime import datetime, timezone, timedelta

def get_local_now():
    """Return current time in local timezone (Germany CET/CEST)"""
    # German timezone: UTC+1 (CET) or UTC+2 (CEST in summer)
    # For simplicity, we use the local system timezone
    return datetime.now(timezone.utc).astimezone()




class Base(DeclarativeBase):
    pass

class Product(Base):
    __tablename__ = "products"
    id = Column(Integer, primary_key=True, index=True)
    vereinsflieger_articleid = Column(String, nullable=True)
    name = Column(String, unique=True)
    price = Column(Float)
    category = Column(String, nullable=True)
    salestax = Column(Float, default=19.0)
    is_kast = Column(Boolean, default=False)
    kast_drinks = Column(Integer, default=24)
    is_freedrink = Column(Boolean, default=False)
    guest_price = Column(Float, nullable=True)
    sort_order = Column(Integer, default=0)
    image_url = Column(String, nullable=True)
    ean = Column(String, nullable=True, unique=True)
    stock = Column(Integer, nullable=True)  # None = Lagerbestand nicht verfolgt
    min_stock = Column(Integer, nullable=True)  # darunter erscheint das Produkt in Warnung und Einkaufsliste, leer = Standardwert
    freedrink_kast_ids = Column(String, nullable=True)   # JSON-Liste von Kasten-Produkt-IDs, z.B. "[3,7]"
    deleted_at = Column(DateTime, nullable=True)
    min_age = Column(Integer, default=0)                # Jugendschutz: 0 = frei, sonst 16 oder 18

class FreedrinkPool(Base):
    __tablename__ = "freedrink_pool"
    category = Column(String, primary_key=True)
    count = Column(Integer, default=0)
    
class Transaction(Base):
    __tablename__ = "transactions"
    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id"))
    username = Column(String, nullable=True)  # Name zum Buchungszeitpunkt – bleibt nach Löschen des Benutzers lesbar
    total = Column(Float)
    timestamp = Column(DateTime, default=lambda: get_local_now())
    comment = Column(String, nullable=True)
    balance_charged = Column(Boolean, nullable=True)  # wurde Guthaben abgebucht? leer = Buchung von früher
    payment = Column(String, nullable=True)           # bar | karte | guthaben, leer = unbekannt (Buchung von früher)
    kind = Column(String, nullable=True)              # normal | gast | fuer_andere, leer = Buchung von früher
    client_id = Column(String, nullable=True, unique=True, index=True)  # von der Kasse vergeben, verhindert Doppelbuchungen
    items = relationship("TransactionItem", back_populates="transaction")

class TransactionItem(Base):
    __tablename__ = "transaction_items"
    id = Column(Integer, primary_key=True)
    transaction_id = Column(Integer, ForeignKey("transactions.id"))
    product_id = Column(Integer)
    product_name = Column(String)
    price = Column(Float)
    amount = Column(Integer, default=1)
    stock_deducted = Column(Integer, nullable=True)  # so viel ging vom Bestand ab, leer = Buchung von früher
    salestax = Column(Float, nullable=True)          # MwSt-Satz zum Buchungszeitpunkt
    transaction = relationship("Transaction", back_populates="items")

class User(Base):
    __tablename__ = "users"
    id = Column(Integer, primary_key=True, index=True)
    username = Column(String, unique=True, index=True)
    rfid = Column(String, unique=True, index=True, nullable=True)
    password = Column(String, nullable=True)
    ext_memberid = Column(Integer, nullable=True)
    freigetraenke = Column(Integer, default=0)
    role = Column(String, default="Mitglied")          # Administrator | Verwalter | Mitglied
    pos_enabled = Column(Boolean, default=True)         # Darf Kasse benutzen
    admin_enabled = Column(Boolean, default=False)      # Darf Admin-Panel benutzen
    kassen_pin = Column(String, nullable=True)          # 4-stelliger PIN (gehasht) für manuellen Login
    balance = Column(Float, default=0.0, nullable=False)
    monthly_budget_limit = Column(Float, nullable=True) # None = kein Limit
    max_overdraft = Column(Float, nullable=True)         # None = globales min_balance gilt
    email = Column(String, nullable=True)
    birthdate = Column(String, nullable=True)           # JJJJ-MM-TT, für den Jugendschutz
    mail_lowbalance = Column(Boolean, default=True)      # Warnung bei knappem Guthaben erwünscht
    mail_statement = Column(Boolean, default=False)      # monatlicher Kontoauszug erwünscht
    lowbalance_warned = Column(Boolean, default=False)   # schon gewarnt, bis wieder genug drauf ist
    statement_month = Column(String, nullable=True)      # zuletzt verschickter Kontoauszug (JJJJ-MM)

class Category(Base):
    __tablename__ = "categories"
    name = Column(String, primary_key=True)
    color = Column(String, default="#3b82f6")
    sort_order = Column(Integer, default=0)

class TerminalName(Base):
    __tablename__ = "terminal_names"
    name         = Column(String, primary_key=True)  # technischer Name (z.B. "KasseWeb")
    display_name = Column(String, nullable=False)

class PendingTopup(Base):
    """SumUp-Guthabenaufladung, die noch nicht (oder gerade) gutgeschrieben wurde.
    In der DB statt im Speicher, damit eine bezahlte Aufladung einen Neustart übersteht."""
    __tablename__ = "pending_topups"
    checkout_id = Column(String, primary_key=True)
    user_id     = Column(Integer, nullable=False)
    amount      = Column(Float, nullable=False)
    credited    = Column(Boolean, nullable=False, default=False)
    created_at  = Column(DateTime, default=lambda: get_local_now())

class PendingSale(Base):
    """SumUp-Zahlung für einen Gastverkauf. Der Warenkorb steht schon beim Anlegen der Zahlung fest und wird
    auch dann gebucht, wenn die Kasse nicht mehr nachfragt."""
    __tablename__ = "pending_sales"
    checkout_id    = Column(String, primary_key=True)
    kind           = Column(String, nullable=False)                 # "terminal" oder "web"
    data           = Column(String, nullable=False)                 # JSON: geprüfte Buchung
    created_at     = Column(DateTime, default=lambda: get_local_now(), index=True)
    paid           = Column(Boolean, nullable=False, default=False)
    transaction_id = Column(Integer, nullable=True)                 # gesetzt, sobald gebucht

class BlockedArticle(Base):
    """Vereinsflieger-Artikel, der beim Artikel-Import abgewählt wurde."""
    __tablename__ = "blocked_articles"
    article_key = Column(String, primary_key=True)   # Artikelnummer, ohne eine die Bezeichnung
    name        = Column(String, nullable=False)

class Dispute(Base):
    """Ein Mitglied beanstandet eine eigene Buchung. Nummern von Buchungen werden nach einem Storno
    neu vergeben, deshalb gehört der Zeitpunkt der Buchung mit zur Zuordnung."""
    __tablename__ = "disputes"
    id             = Column(Integer, primary_key=True)
    transaction_id = Column(Integer, nullable=False)
    txn_time       = Column(String, nullable=False)
    user_id        = Column(Integer, nullable=False)
    reason         = Column(String, nullable=False, default="")
    status         = Column(String, nullable=False, default="open")  # open | accepted | rejected
    resolved_by    = Column(String)
    created_at     = Column(DateTime, default=lambda: get_local_now())

class ActivityLog(Base):
    __tablename__ = "activity_logs"
    id = Column(Integer, primary_key=True, index=True)
    action_type = Column(String)  # "add", "edit", "delete", "import"
    entity_type = Column(String)  # "product", "user", "transaction"
    entity_id = Column(Integer, nullable=True)
    entity_name = Column(String, nullable=True)
    description = Column(String)
    timestamp = Column(DateTime, default=lambda: get_local_now(), index=True)
    user = Column(String, nullable=True)  # username who performed the action


class Aircraft(Base):
    """Flugzeug, das an der Tankstelle betankt wird (Vereins-, Privat- oder fremdes Flugzeug)."""
    __tablename__ = "aircraft"
    id            = Column(Integer, primary_key=True, index=True)
    registration  = Column(String, unique=True, nullable=False)   # Kennzeichen, z.B. "D-EABC"
    type          = Column(String, nullable=True)                 # Muster, z.B. "C172"
    customer_type = Column(String, default="club", nullable=False)  # club | private | foreign
    tank_capacity = Column(Float, nullable=True)                  # Tankinhalt in Litern (Plausibilitätsprüfung)
    fuel_type     = Column(String, nullable=True)                 # Standard-Kraftstoff
    active        = Column(Boolean, default=True, nullable=False)


class FuelReceipt(Base):
    """Tankbeleg. Kennzeichen und Pilotenname werden als Text mitgespeichert, damit der Beleg
    nach dem Löschen von Flugzeug oder Benutzer lesbar bleibt."""
    __tablename__ = "fuel_receipts"
    id              = Column(Integer, primary_key=True)
    aircraft_id     = Column(Integer, nullable=True)
    registration    = Column(String, nullable=False)
    customer_type   = Column(String, default="club", nullable=False)
    fuel_type       = Column(String, nullable=False)
    liters          = Column(Float, nullable=False)
    price_per_liter = Column(Float, nullable=False)
    total           = Column(Float, nullable=False)
    pilot_user_id   = Column(Integer, nullable=True)
    pilot_name      = Column(String, nullable=True)
    comment         = Column(String, nullable=True)
    timestamp       = Column(DateTime, default=lambda: get_local_now(), index=True)
    exported        = Column(Boolean, default=False, nullable=False)  # nach Vereinsflieger gebucht
    receipt_no      = Column(String, nullable=True, index=True)       # Belegnummer vom Papierbeleg
    counter         = Column(Float, nullable=True)                    # Zählerstand der Tankuhr nach dem Tanken
    vf_key          = Column(String, nullable=True, index=True)       # Schlüssel eines importierten Vereinsflieger-Verkaufs


class FuelInvoice(Base):
    """Rechnung zu einem Tankbeleg. Bleibt auch erhalten, wenn der Beleg gelöscht wird."""
    __tablename__ = "fuel_invoices"
    __table_args__ = {"sqlite_autoincrement": True}   # eine Rechnungsnummer wird nie zweimal vergeben
    id         = Column(Integer, primary_key=True)
    receipt_id = Column(Integer, nullable=False, index=True)
    number     = Column(String, nullable=True)
    email      = Column(String, nullable=False)
    payment    = Column(String, nullable=False)          # transfer | card
    pdf        = Column(LargeBinary, nullable=True)
    sent_at    = Column(DateTime, nullable=True)
    error      = Column(String, nullable=True)


class PendingFuelPayment(Base):
    """Offene SumUp-Zahlung fürs Tanken. Der Beleg steht schon beim Anlegen der Zahlung fest und
    entsteht auch dann, wenn das Terminal nicht mehr nachfragt."""
    __tablename__ = "pending_fuel_payments"
    checkout_id = Column(String, primary_key=True)
    method      = Column(String, nullable=False)                   # sumup_terminal | sumup_web
    data        = Column(String, nullable=False)                   # JSON: geprüfter Beleg und Rechnungsangaben
    created_at  = Column(DateTime, default=lambda: get_local_now(), index=True)
    receipt_id  = Column(Integer, nullable=True)                   # gesetzt, sobald bezahlt


class Voucher(Base):
    """Verkaufter Gutschein. Gehört nicht zum Kantinenverkauf. Art und Wert werden als Text
    mitgespeichert, damit der Gutschein nach Änderungen der Einstellungen lesbar bleibt."""
    __tablename__ = "vouchers"
    id              = Column(Integer, primary_key=True)
    code            = Column(String, unique=True, nullable=False, index=True)
    product_name    = Column(String, nullable=False)
    value           = Column(Float, nullable=False)
    payment_method  = Column(String, nullable=False)               # cash | sumup_terminal | sumup_web
    checkout_id     = Column(String, unique=True, nullable=True)   # SumUp-Checkout, nur einmal verwendbar
    sold_by         = Column(String, nullable=True)                # wer den Barverkauf bestätigt hat
    buyer_name      = Column(String, nullable=False)
    buyer_firstname = Column(String, nullable=True)                # getrennt nur, wenn nach Vereinsflieger übertragen wird
    buyer_lastname  = Column(String, nullable=True)
    recipient_name  = Column(String, nullable=True)
    guest_name      = Column(String, nullable=True)
    street          = Column(String, nullable=True)
    zipcode         = Column(String, nullable=True)
    town            = Column(String, nullable=True)
    phone           = Column(String, nullable=True)
    email           = Column(String, nullable=True)                # Käufer
    recipient_email = Column(String, nullable=True)                # Beschenkter, bekommt das PDF ebenfalls
    extra           = Column(String, nullable=True)                # JSON: [{label, value}]
    mail_status     = Column(String, nullable=True)                # sent | failed
    mail_error      = Column(String, nullable=True)
    created_at      = Column(DateTime, default=lambda: get_local_now(), index=True)
    redeemed_at     = Column(DateTime, nullable=True)
    redeemed_by     = Column(String, nullable=True)                # wer das Einlösen bestätigt hat
    vf_status       = Column(Integer, nullable=True)               # zuletzt an Vereinsflieger gemeldeter Status, leer = nicht übertragen
    vf_error        = Column(String, nullable=True)
    valid_years     = Column(Integer, nullable=True)               # Gültigkeit beim Verkauf; 0 = unbegrenzt, leer = 3

    @property
    def valid_until(self) -> str:
        """Letzter gültiger Tag (JJJJ-MM-TT), gerechnet ab Ende des Ausstellungsjahres; leer = unbegrenzt."""
        years = 3 if self.valid_years is None else self.valid_years
        return f"{self.created_at.year + years}-12-31" if years else ""


class PendingVoucher(Base):
    """Offene SumUp-Zahlung für einen Gutschein. Art, Betrag und Angaben stehen schon beim Anlegen
    der Zahlung fest – eine Zahlung kann so nur genau diesen Gutschein erzeugen."""
    __tablename__ = "pending_vouchers"
    checkout_id = Column(String, primary_key=True)
    method      = Column(String, nullable=False)                   # sumup_terminal | sumup_web
    data        = Column(String, nullable=False)                   # JSON der geprüften Angaben
    created_at  = Column(DateTime, default=lambda: get_local_now(), index=True)
    voucher_id  = Column(Integer, nullable=True)                   # gesetzt, sobald bezahlt


class Event(Base):
    """Veranstaltung mit eigener Preisliste. Handys kassieren über den Zugang `token`."""
    __tablename__ = "events"
    id = Column(Integer, primary_key=True)
    name = Column(String, nullable=False)
    token = Column(String, nullable=False, unique=True)
    code = Column(String, nullable=True)  # kurzer Code zum Anmelden in der Handy-Kasse, ersetzt den QR-Code
    created_at = Column(DateTime, nullable=False)
    closed_at = Column(DateTime, nullable=True)
    track_stock = Column(Boolean, nullable=False, default=False)
    items = relationship("EventItem", cascade="all, delete-orphan")
    sales = relationship("EventSale", cascade="all, delete-orphan")
    checkouts = relationship("EventCheckout", cascade="all, delete-orphan")

class EventItem(Base):
    __tablename__ = "event_items"
    id = Column(Integer, primary_key=True)
    event_id = Column(Integer, ForeignKey("events.id"), nullable=False, index=True)
    name = Column(String, nullable=False)
    price_cents = Column(Integer, nullable=False)
    sort_order = Column(Integer, default=0)
    stock = Column(Integer, nullable=True)  # mitgebrachte Menge, leer = wird nicht gezählt
    min_age = Column(Integer, default=0)     # nur ein Hinweis für die Helfer, gesperrt wird nichts

class EventSale(Base):
    __tablename__ = "event_sales"
    __table_args__ = (UniqueConstraint("event_id", "client_id"),)
    id = Column(Integer, primary_key=True)
    event_id = Column(Integer, ForeignKey("events.id"), nullable=False, index=True)
    client_id = Column(String, nullable=False)  # vom Handy vergeben, verhindert Doppelbuchungen
    cashier = Column(String, nullable=False)
    payment = Column(String, nullable=False)    # "bar" oder "karte"
    total_cents = Column(Integer, nullable=False)
    timestamp = Column(DateTime, nullable=False)
    voided_at = Column(DateTime, nullable=True)
    lines = relationship("EventSaleLine", cascade="all, delete-orphan")

class EventSaleLine(Base):
    __tablename__ = "event_sale_lines"
    id = Column(Integer, primary_key=True)
    sale_id = Column(Integer, ForeignKey("event_sales.id"), nullable=False, index=True)
    item_id = Column(Integer, nullable=True)  # für den Bestand, bleibt beim Umbenennen gültig
    name = Column(String, nullable=False)
    price_cents = Column(Integer, nullable=False)
    amount = Column(Integer, nullable=False)


class EventCheckout(Base):
    """Beim Fest begonnene SumUp-Zahlung. Steht in der Datenbank, damit eine Zahlung auch dann gebucht
    wird, wenn das Handy abbricht oder der Server neu startet."""
    __tablename__ = "event_checkouts"
    checkout_id = Column(String, primary_key=True)
    event_id = Column(Integer, ForeignKey("events.id"), nullable=False, index=True)
    kind = Column(String, nullable=False)       # "terminal" oder "web"
    total_cents = Column(Integer, nullable=False)
    cashier = Column(String, nullable=False)
    lines = Column(String, nullable=False)      # JSON: Positionen zum Zeitpunkt der Zahlung
    created_at = Column(DateTime, nullable=False)
    paid = Column(Boolean, nullable=False, default=False)
    sale_id = Column(Integer, nullable=True)    # gebuchter Verkauf

class VfSale(Base):
    """Kantinenverkauf, der nach Vereinsflieger gebucht werden soll (siehe vf_queue.py)."""
    __tablename__ = "vf_sales"
    id = Column(Integer, primary_key=True)
    transaction_id = Column(Integer, nullable=True, index=True)
    reverses = Column(Integer, nullable=True)  # Gegenbuchung zu diesem Eintrag
    product_id = Column(Integer, nullable=True)
    product_name = Column(String, nullable=False)
    amount = Column(Integer, nullable=False)
    price = Column(Float, nullable=False)
    salestax = Column(Float, nullable=True)
    memberid = Column(Integer, nullable=False)
    comment = Column(String, nullable=False)
    bookingdate = Column(String, nullable=False)
    created_at = Column(DateTime, nullable=False)
    sent_at = Column(DateTime, nullable=True, index=True)
    attempts = Column(Integer, nullable=False, default=0)
    error = Column(String, nullable=True)
