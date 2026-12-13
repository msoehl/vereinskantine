"""Eingaben aus freien JSON-Bodies prüfen (Tankstelle und Gutscheine)."""
import math
from datetime import date, datetime
from typing import Optional


def number(value) -> Optional[float]:
    """Zahl aus Eingaben (auch mit Dezimalkomma) oder None; NaN und Infinity zählen als ungültig."""
    if value is None or isinstance(value, (bool, dict, list)):
        return None
    try:
        v = float(str(value).strip().replace(",", "."))
    except (ValueError, OverflowError):
        return None
    return v if math.isfinite(v) else None


def int_id(value) -> Optional[int]:
    """Datensatz-ID aus Eingaben oder None (SQLite verträgt keine beliebig großen Zahlen)."""
    if isinstance(value, bool):
        return None
    try:
        v = int(str(value))
    except ValueError:
        return None
    return v if 0 < v < 2 ** 31 else None


def clean_text(value, limit: int) -> str:
    """Einzeiliger Text ohne Steuerzeichen, auf `limit` Zeichen gekürzt."""
    if value is None or isinstance(value, (dict, list)):
        return ""
    cleaned = "".join(c if c.isprintable() else " " for c in str(value))
    return " ".join(cleaned.split())[:limit].strip()


def parse_birthdate(value) -> Optional[str]:
    """Geburtsdatum als JJJJ-MM-TT, angenommen wird auch TT.MM.JJJJ. Leer ergibt None,
    unlesbare oder unmögliche Angaben einen ValueError."""
    text = str(value or "").strip()
    if not text:
        return None
    for fmt in ("%Y-%m-%d", "%d.%m.%Y"):
        try:
            day = datetime.strptime(text, fmt).date()
        except ValueError:
            continue
        if 1900 <= day.year and day <= date.today():
            return day.isoformat()
    raise ValueError("Ungültiges Geburtsdatum")


def age_on(birthdate: Optional[str], today: date) -> Optional[int]:
    """Alter in vollen Jahren; None ohne Geburtsdatum."""
    if not birthdate:
        return None
    born = date.fromisoformat(birthdate)
    return today.year - born.year - ((today.month, today.day) < (born.month, born.day))
