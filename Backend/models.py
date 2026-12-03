from sqlalchemy import Column, Integer, String, Float, ForeignKey, DateTime, Boolean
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
    freedrink_kast_ids = Column(String, nullable=True)   # JSON-Liste von Kasten-Produkt-IDs, z.B. "[3,7]"
    deleted_at = Column(DateTime, nullable=True)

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
    items = relationship("TransactionItem", back_populates="transaction")

class TransactionItem(Base):
    __tablename__ = "transaction_items"
    id = Column(Integer, primary_key=True)
    transaction_id = Column(Integer, ForeignKey("transactions.id"))
    product_id = Column(Integer)
    product_name = Column(String)
    price = Column(Float)
    amount = Column(Integer, default=1)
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