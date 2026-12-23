from pydantic import BaseModel, ConfigDict, Field, model_validator, field_validator
from typing import List, Any, Literal
from datetime import date, datetime
from textutil import age_on, parse_birthdate
from typing import Optional


def _min_age(v: int) -> int:
    if v not in (0, 16, 18):
        raise ValueError("Altersgrenze muss 0, 16 oder 18 sein")
    return v


class InputModel(BaseModel):
    """Basis für Eingaben: NaN und Infinity ablehnen. Sie umgehen jeden Preis- und
    Betragsvergleich und lassen sich danach nicht mehr als JSON ausliefern."""
    model_config = ConfigDict(allow_inf_nan=False)


class ProductOut(BaseModel):
    id: int
    name: str
    price: float
    category: str
    salestax: float
    vereinsflieger_articleid: Optional[str] = None
    is_kast: bool = False
    kast_drinks: int = 24
    is_freedrink: bool = False
    guest_price: Optional[float] = None
    image_url: Optional[str] = None
    ean: Optional[str] = None
    stock: Optional[int] = None
    min_stock: Optional[int] = None
    freedrink_kast_ids: Optional[str] = None  # JSON-Liste, z.B. "[3,7]"
    min_age: int = 0

    model_config = ConfigDict(from_attributes=True)

class ProductCreate(InputModel):
    name: str
    price: float
    category: str
    vereinsflieger_articleid: Optional[str] = None
    salestax: float = 7.0
    is_kast: bool = False
    kast_drinks: int = 24
    is_freedrink: bool = False
    guest_price: Optional[float] = None
    ean: Optional[str] = None
    stock: Optional[int] = None
    min_stock: Optional[int] = None
    freedrink_kast_ids: Optional[str] = None  # JSON-Liste, z.B. "[3,7]"
    min_age: int = 0

    _check_min_age = field_validator("min_age")(_min_age)

    @field_validator("price")
    @classmethod
    def price_non_negative(cls, v: float) -> float:
        if v < 0:
            raise ValueError("Preis darf nicht negativ sein")
        return v

    @field_validator("guest_price")
    @classmethod
    def guest_price_non_negative(cls, v: Optional[float]) -> Optional[float]:
        if v is not None and v < 0:
            raise ValueError("Gastpreis darf nicht negativ sein")
        return v


class ProductUpdate(InputModel):
    name: str
    price: float
    category: str
    vereinsflieger_articleid: str = ""
    salestax: float = 7.0
    is_kast: bool = False
    kast_drinks: int = 24
    is_freedrink: bool = False
    guest_price: Optional[float] = None
    ean: Optional[str] = None
    stock: Optional[int] = None
    min_stock: Optional[int] = None
    freedrink_kast_ids: Optional[str] = None  # JSON-Liste, z.B. "[3,7]"
    min_age: int = 0

    _check_min_age = field_validator("min_age")(_min_age)

    @field_validator("price")
    @classmethod
    def price_non_negative(cls, v: float) -> float:
        if v < 0:
            raise ValueError("Preis darf nicht negativ sein")
        return v

    @field_validator("guest_price")
    @classmethod
    def guest_price_non_negative(cls, v: Optional[float]) -> Optional[float]:
        if v is not None and v < 0:
            raise ValueError("Gastpreis darf nicht negativ sein")
        return v


class TransactionItem(InputModel):
    product_id: int
    product_name: str
    price: float
    amount: int = 1

class TransactionIn(InputModel):
    user_id: int
    total: float
    items: List[TransactionItem]
    comment: Optional[str] = ""
    # Gästeverkauf zu Mitgliederpreisen: ID des Mitglieds, das den Rabatt freigegeben hat
    member_price_by: Optional[int] = None
    # Wie bezahlt wurde und um welche Art Kauf es geht; ohne Angabe bleibt es leer bzw. wird vom Server abgeleitet
    payment: Optional[Literal["bar", "karte"]] = None
    kind: Optional[Literal["normal", "fuer_andere"]] = None
    # Von der Kasse vergeben: dieselbe Buchung noch einmal geschickt wird nicht doppelt gebucht
    client_id: Optional[str] = Field(default=None, pattern=r"^[A-Za-z0-9-]{8,64}$")

class ArticleSelectionIn(InputModel):
    """Auswahl beim Artikel-Import: was importiert wird und was zur Auswahl stand."""
    selected: List[str]
    offered: List[str]

class SaleCheckoutIn(InputModel):
    """Kartenzahlung an der Kasse: Zahlungsweg und die Buchung, die bei Erfolg entsteht."""
    type: Literal["terminal", "web"]
    sale: TransactionIn
    
class TransactionFull(BaseModel):
    id: int
    user_id: int
    username: str
    product_id: int
    product_name: str
    timestamp: datetime
    model_config = ConfigDict(from_attributes=True)

class LoginRequest(BaseModel):
    username: str
    password: str

class UserCreate(InputModel):
    username: str
    rfid: Optional[str] = None
    password: Optional[str] = None
    ext_memberid: Optional[int] = None
    role: str = "Mitglied"
    pos_enabled: bool = True
    admin_enabled: bool = False
    monthly_budget_limit: Optional[float] = None
    max_overdraft: Optional[float] = None
    email: Optional[str] = None
    mail_lowbalance: bool = True
    mail_statement: bool = False
    birthdate: Optional[str] = None

    _check_birthdate = field_validator("birthdate")(parse_birthdate)

class UserUpdate(InputModel):
    username: str
    rfid: Optional[str] = None
    password: Optional[str] = None
    ext_memberid: Optional[int] = None
    role: Optional[str] = None
    pos_enabled: Optional[bool] = None
    admin_enabled: Optional[bool] = None
    kassen_pin: Optional[str] = None  # null = PIN zurücksetzen
    monthly_budget_limit: Optional[float] = None
    max_overdraft: Optional[float] = None
    email: Optional[str] = None
    mail_lowbalance: Optional[bool] = None
    mail_statement: Optional[bool] = None
    birthdate: Optional[str] = None  # leer = löschen

    _check_birthdate = field_validator("birthdate")(parse_birthdate)


class UserOut(BaseModel):
    id: int
    username: str
    rfid: Optional[str]
    freigetraenke: int
    ext_memberid: Optional[int] = None
    role: str = "Mitglied"
    pos_enabled: bool = True
    admin_enabled: bool = False
    kassen_pin_set: bool = False  # true wenn PIN gesetzt, ohne den Hash zu übertragen
    balance: float = 0.0
    monthly_budget_limit: Optional[float] = None
    max_overdraft: Optional[float] = None
    age: Optional[int] = None  # nur das Alter: das Geburtsdatum braucht die Kasse nicht

    @model_validator(mode="before")
    @classmethod
    def extract_pin_flag(cls, data: Any) -> Any:
        """Liest kassen_pin vom ORM-Objekt und setzt kassen_pin_set."""
        if hasattr(data, "kassen_pin"):
            pin_val = getattr(data, "kassen_pin", None)
            # Pydantic liest kassen_pin_set nicht vom ORM – wir setzen es als dict-Feld
            if isinstance(data, dict):
                data["kassen_pin_set"] = bool(data.get("kassen_pin"))
            else:
                # ORM-Objekt: in ein dict umwandeln damit Pydantic kassen_pin_set liest
                return {
                    "id": data.id,
                    "username": data.username,
                    "rfid": data.rfid,
                    "freigetraenke": data.freigetraenke,
                    "ext_memberid": data.ext_memberid,
                    "role": data.role,
                    "pos_enabled": data.pos_enabled,
                    "admin_enabled": data.admin_enabled,
                    "kassen_pin_set": bool(pin_val),
                    "balance": getattr(data, "balance", 0.0) or 0.0,
                    "monthly_budget_limit": getattr(data, "monthly_budget_limit", None),
                    "max_overdraft": getattr(data, "max_overdraft", None),
                    "age": age_on(getattr(data, "birthdate", None), date.today()),
                }
        return data

    model_config = ConfigDict(from_attributes=True)

class LoginResponse(BaseModel):
    status: str
    role: str
    user_id: int
    username: str
    token: str

class CategoryCreate(BaseModel):
    name: str
    color: str = "#3b82f6"

class CategoryRename(BaseModel):
    name: str
    color: str

class CategoryOut(BaseModel):
    name: str
    color: str
    sort_order: int = 0
    model_config = ConfigDict(from_attributes=True)

class BalanceUpdate(InputModel):
    amount: float

class SumupCheckoutIn(InputModel):
    amount: float
    type: str        # "terminal" | "web"
    description: str = "Kantinenkauf"

class ActivityLogOut(BaseModel):
    id: int
    action_type: str
    entity_type: str
    entity_id: Optional[int]
    entity_name: Optional[str]
    description: str
    timestamp: datetime
    user: Optional[str]
    
    model_config = ConfigDict(from_attributes=True)

class KasseTokenCreate(BaseModel):
    name: str


class BulkProductEdit(InputModel):
    """Sammelbearbeitung: nur gesetzte Felder werden geändert."""
    ids: List[int]
    category: Optional[str] = None
    salestax: Optional[float] = None
    guest_price: Optional[float] = None
    clear_guest_price: bool = False
    min_stock: Optional[int] = None
    price_percent: Optional[float] = None  # gilt für Preis und Gastpreis

    @field_validator("ids")
    @classmethod
    def ids_ok(cls, v):
        if not v or len(v) > 1000:
            raise ValueError("Bitte mindestens ein Produkt wählen")
        return v

    @field_validator("salestax")
    @classmethod
    def tax_ok(cls, v):
        if v is not None and not 0 <= v <= 100:
            raise ValueError("Mehrwertsteuer muss zwischen 0 und 100 liegen")
        return v

    @field_validator("guest_price")
    @classmethod
    def guest_ok(cls, v):
        if v is not None and v < 0:
            raise ValueError("Gastpreis darf nicht negativ sein")
        return v

    @field_validator("min_stock")
    @classmethod
    def min_ok(cls, v):
        if v is not None and v < 0:
            raise ValueError("Mindestbestand darf nicht negativ sein")
        return v

    @field_validator("price_percent")
    @classmethod
    def percent_ok(cls, v):
        if v is not None and not -90 <= v <= 500:
            raise ValueError("Der Prozentsatz muss zwischen -90 und 500 liegen")
        return v


class StockCountItem(InputModel):
    id: int
    stock: int

    @field_validator("stock")
    @classmethod
    def stock_ok(cls, v):
        if v < 0 or v > 1_000_000:
            raise ValueError("Bestand muss zwischen 0 und 1000000 liegen")
        return v


class StockCount(InputModel):
    items: List[StockCountItem]

    @field_validator("items")
    @classmethod
    def items_ok(cls, v):
        if not v or len(v) > 2000:
            raise ValueError("Keine Zählung übergeben")
        return v
