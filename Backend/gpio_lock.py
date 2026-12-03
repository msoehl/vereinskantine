"""
gpio_lock.py – Ansteuerung eines Relais-Schlosses über einen GPIO-Pin.

Funktioniert nur auf einem Raspberry Pi mit RPi.GPIO.
Auf anderen Systemen (Entwicklung, CI) werden die Aufrufe lediglich geloggt.

Relay-Logik:
  active_high=True  → HIGH = Schloss offen  (Relais angezogen)
  active_high=False → LOW  = Schloss offen  (Relais angezogen, invertiert)
"""

import logging

logger = logging.getLogger("kantine")

try:
    import RPi.GPIO as GPIO
    _GPIO_AVAILABLE = True
except ImportError:
    _GPIO_AVAILABLE = False
    logger.info("RPi.GPIO nicht verfügbar – GPIO-Schloss wird simuliert")

_pin: int | None = None
_active_high: bool = True   # HIGH = offen/entsperrt


def init(pin: int, active_high: bool = True) -> None:
    """GPIO-Pin initialisieren und Schloss schließen."""
    global _pin, _active_high
    _pin = pin
    _active_high = active_high
    if not _GPIO_AVAILABLE:
        logger.info(f"[Simulation] GPIO-Schloss initialisiert: Pin {pin}, active_high={active_high}")
        return
    GPIO.setmode(GPIO.BCM)
    GPIO.setup(_pin, GPIO.OUT)
    # Sicher starten: Schloss geschlossen
    GPIO.output(_pin, GPIO.LOW if active_high else GPIO.HIGH)
    logger.info(f"GPIO-Schloss initialisiert: BCM-Pin {pin}, active_high={active_high}")


def open_lock() -> None:
    """Schloss öffnen (Relais anziehen)."""
    if _pin is None:
        return
    if not _GPIO_AVAILABLE:
        logger.info(f"[Simulation] GPIO-Schloss geöffnet (Pin {_pin})")
        return
    GPIO.output(_pin, GPIO.HIGH if _active_high else GPIO.LOW)
    logger.info(f"GPIO-Schloss geöffnet (Pin {_pin})")


def close_lock() -> None:
    """Schloss schließen (Relais abfallen lassen)."""
    if _pin is None:
        return
    if not _GPIO_AVAILABLE:
        logger.info(f"[Simulation] GPIO-Schloss geschlossen (Pin {_pin})")
        return
    GPIO.output(_pin, GPIO.LOW if _active_high else GPIO.HIGH)
    logger.info(f"GPIO-Schloss geschlossen (Pin {_pin})")


def reinit(pin: int, active_high: bool = True) -> None:
    """Nach Einstellungsänderung neu initialisieren (schließt zuerst)."""
    cleanup()
    init(pin, active_high)


def cleanup() -> None:
    """GPIO-Ressourcen freigeben."""
    global _pin
    if _GPIO_AVAILABLE and _pin is not None:
        try:
            GPIO.output(_pin, GPIO.LOW if _active_high else GPIO.HIGH)  # sicher schließen
            GPIO.cleanup(_pin)
        except Exception:
            pass
    _pin = None
