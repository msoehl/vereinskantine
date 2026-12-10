"""Eingaben aus freien JSON-Bodies prüfen (Tankstelle und Gutscheine)."""
import math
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
