"""Kartenzahlung und Guthaben-Aufladen über SumUp."""
import math
import models
import os
import re
import schemas
import sumup as _sumup
import threading
import time
from database import SessionLocal, get_db
from datetime import timedelta
from fastapi import APIRouter, Depends, HTTPException
from models import ActivityLog, get_local_now
from services import adjust_balance
from sqlalchemy.orm import Session
from api.core import _DEMO_MODE, _read_settings, logger
from api.realtime import manager
from api.sessions import _require_kasse_or_admin

router = APIRouter()


_demo_checkouts: dict[str, float] = {}  # checkout_id → created_at (für simuliertes PENDING→PAID)

@router.post("/sumup/checkout")
def sumup_create_checkout(
    body: schemas.SumupCheckoutIn,
    _: None = Depends(_require_kasse_or_admin),
):
    """Create a SumUp terminal or web checkout for guest card payment."""
    import base64
    if not _read_settings().get("sumup_enabled"):
        raise HTTPException(status_code=400, detail="SumUp nicht aktiviert")
    if _DEMO_MODE:
        import uuid as _uuid
        cid = f"demo-{_uuid.uuid4().hex[:8]}"
        _demo_checkouts[cid] = time.time()
        if body.type == "terminal":
            return {"checkout_id": cid, "type": "terminal", "status": "PENDING"}
        else:
            import qrcode, io
            checkout_url = "https://example.com"
            buf = io.BytesIO()
            qrcode.make(checkout_url).save(buf, format="PNG")
            qr_b64 = base64.b64encode(buf.getvalue()).decode()
            return {"checkout_id": cid, "type": "web", "status": "PENDING",
                    "checkout_url": checkout_url, "qr_image": f"data:image/png;base64,{qr_b64}"}
    try:
        if body.type == "terminal":
            if not _read_settings().get("sumup_terminal_enabled"):
                raise HTTPException(status_code=400, detail="Terminal-Zahlung nicht aktiviert")
            data = _sumup.create_terminal_checkout(body.amount, body.description)
            return {
                "checkout_id": data.get("id"),
                "type":        "terminal",
                "status":      data.get("status", "PENDING"),
            }
        else:
            if not _read_settings().get("sumup_checkout_enabled"):
                raise HTTPException(status_code=400, detail="QR-Code-Zahlung nicht aktiviert")
            data         = _sumup.create_web_checkout(body.amount, body.description)
            checkout_url = data.get("checkout_url", "")
            qr_b64       = base64.b64encode(_sumup.make_qr_png(checkout_url)).decode()
            return {
                "checkout_id":  data.get("id"),
                "type":         "web",
                "status":       "PENDING",
                "checkout_url": checkout_url,
                "qr_image":     f"data:image/png;base64,{qr_b64}",
            }
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        logger.error(f"SumUp Checkout-Fehler: {exc}")
        raise HTTPException(status_code=502, detail=f"SumUp-Fehler: {exc}")

@router.get("/sumup/checkout/{checkout_id}/status")
def sumup_checkout_status(
    checkout_id: str,
    type: str = "web",
    _: None = Depends(_require_kasse_or_admin),
):
    """Poll normalized payment status: PENDING | PAID | FAILED | EXPIRED."""
    if not _read_settings().get("sumup_enabled"):
        raise HTTPException(status_code=400, detail="SumUp nicht aktiviert")
    if _DEMO_MODE:
        created = _demo_checkouts.get(checkout_id, time.time())
        status = "PAID" if time.time() - created >= 4 else "PENDING"
        if status == "PAID":
            _demo_checkouts.pop(checkout_id, None)
        return {"status": status}
    try:
        if type == "terminal":
            status = _sumup.get_terminal_checkout_status(checkout_id)
        else:
            status = _sumup.get_web_checkout_status(checkout_id)
        return {"status": status}
    except Exception as exc:
        logger.error(f"SumUp Status-Fehler: {exc}")
        raise HTTPException(status_code=502, detail=f"SumUp-Fehler: {exc}")

@router.post("/sumup/checkout/{checkout_id}/deactivate")
def sumup_deactivate_checkout(checkout_id: str, _: None = Depends(_require_kasse_or_admin)):
    """Sperrt den QR-Code einer abgebrochenen Zahlung.
    `paid`: Es wurde schon bezahlt, der Verkauf muss gebucht werden. `open`: Sperren hat nicht geklappt."""
    if not re.fullmatch(r"[A-Za-z0-9\-]{1,64}", checkout_id):
        raise HTTPException(status_code=400, detail="Ungültige Zahlung")
    if _DEMO_MODE:
        _demo_checkouts.pop(checkout_id, None)
        return {"paid": False, "open": False}
    try:
        if _sumup.deactivate_web_checkout(checkout_id):
            return {"paid": False, "open": False}
    except Exception as exc:
        logger.warning(f"SumUp: QR-Zahlung {checkout_id} nicht gesperrt: {exc}")
    try:
        paid = _sumup.get_web_checkout_status(checkout_id) == "PAID"
    except Exception as exc:
        logger.error(f"SumUp Status-Fehler: {exc}")
        paid = False
    return {"paid": paid, "open": not paid}

@router.post("/sumup/terminal/terminate")
def sumup_terminate_terminal(_: None = Depends(_require_kasse_or_admin)):
    """Cancel the active checkout on the SumUp terminal."""
    if _DEMO_MODE:
        return {"ok": True}
    try:
        _sumup.terminate_terminal_checkout()
        return {"ok": True}
    except Exception as exc:
        logger.error(f"SumUp Terminate-Fehler: {exc}")
        raise HTTPException(status_code=502, detail=f"SumUp-Fehler: {exc}")

# ── SumUp Guthaben-Aufladen ────────────────────────────

def _settle_topup(checkout_id: str, status: str, db: Session) -> None:
    """Wendet einen SumUp-Status auf eine offene Aufladung an. Gutschrift genau einmal:
    das bedingte UPDATE auf credited=0 gewinnt nur einmal, auch bei parallelen Abfragen."""
    if status == "PAID":
        claimed = db.query(models.PendingTopup).filter(
            models.PendingTopup.checkout_id == checkout_id,
            models.PendingTopup.credited == False,
        ).update({"credited": True}, synchronize_session=False)
        if claimed:
            topup = db.get(models.PendingTopup, checkout_id)
            user = db.get(models.User, topup.user_id)
            if user:
                adjust_balance(db, user.id, topup.amount)
                db.add(ActivityLog(
                    action_type="balance_topup",
                    entity_type="user",
                    entity_id=user.id,
                    entity_name=user.username,
                    description=f"Guthaben aufgeladen: +{topup.amount:.2f} € via SumUp",
                ))
            else:
                logger.error(f"SumUp-Aufladung {checkout_id} bezahlt, aber Benutzer {topup.user_id} existiert nicht mehr")
            db.commit()
            manager.broadcast_sync("balance_changed")
        _demo_checkouts.pop(checkout_id, None)
    elif status in ("FAILED", "EXPIRED"):
        db.query(models.PendingTopup).filter(
            models.PendingTopup.checkout_id == checkout_id,
            models.PendingTopup.credited == False,
        ).delete(synchronize_session=False)
        db.commit()

def _create_topup(user_id: int, amount, db: Session) -> tuple[str, str]:
    """Legt einen SumUp-Checkout zum Aufladen an. Rückgabe: (Checkout-ID, Bezahlseite)."""
    if not _read_settings().get("sumup_enabled"):
        raise HTTPException(status_code=400, detail="SumUp nicht aktiviert")
    try:
        amount_eur = round(float(amount), 2)
    except (TypeError, ValueError):
        amount_eur = 0.0
    if not math.isfinite(amount_eur) or amount_eur < 1 or amount_eur > 500:
        raise HTTPException(status_code=400, detail="Betrag muss zwischen 1 € und 500 € liegen")
    user = db.get(models.User, user_id)
    if not user or not user.pos_enabled or user.username == "Gästeverkauf":
        raise HTTPException(status_code=400, detail="Für diesen Benutzer ist keine Aufladung möglich")

    if _DEMO_MODE:
        import uuid as _uuid
        checkout_id, checkout_url = f"demo-topup-{_uuid.uuid4().hex[:8]}", "https://example.com"
        _demo_checkouts[checkout_id] = time.time()
    else:
        try:
            data         = _sumup.create_web_checkout(amount_eur, "Guthaben aufladen")
            checkout_id  = data.get("id", "")
            checkout_url = data.get("checkout_url", "")
            if not checkout_id:
                raise ValueError("SumUp hat keine Checkout-ID geliefert")
        except Exception as exc:
            logger.error(f"SumUp Topup-Fehler: {exc}")
            raise HTTPException(status_code=502, detail=f"SumUp-Fehler: {exc}")
    db.add(models.PendingTopup(checkout_id=checkout_id, user_id=user_id, amount=amount_eur))
    db.commit()
    return checkout_id, checkout_url

def _check_topup(checkout_id: str, db: Session) -> str:
    """Fragt den Zahlungsstatus ab und schreibt das Guthaben bei PAID genau einmal gut."""
    if _DEMO_MODE:
        created = _demo_checkouts.get(checkout_id, time.time())
        status  = "PAID" if time.time() - created >= 4 else "PENDING"
    else:
        try:
            status = _sumup.get_web_checkout_status(checkout_id)
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"SumUp-Fehler: {exc}")
    _settle_topup(checkout_id, status, db)
    return status

@router.post("/sumup/topup/create")
def sumup_topup_create(body: dict, db: Session = Depends(get_db), _: str = Depends(_require_kasse_or_admin)):
    """Erstellt einen SumUp Web-Checkout zum Aufladen des Guthabens."""
    import base64
    checkout_id, checkout_url = _create_topup(int(body.get("user_id", 0)), body.get("amount", 0), db)
    qr_b64 = base64.b64encode(_sumup.make_qr_png(checkout_url)).decode()
    return {"checkout_id": checkout_id, "qr_image": f"data:image/png;base64,{qr_b64}"}

# Synchron (nicht async): der SumUp-Aufruf blockiert, FastAPI führt ihn so im Threadpool aus
@router.get("/sumup/topup/{checkout_id}/status")
def sumup_topup_status(
    checkout_id: str,
    _: None = Depends(_require_kasse_or_admin),
    db: Session = Depends(get_db),
):
    """Pollt Topup-Zahlungsstatus; schreibt Guthaben genau einmal bei PAID gut."""
    return {"status": _check_topup(checkout_id, db)}

def _topup_reconcile_loop() -> None:
    """Schreibt bezahlte Aufladungen auch gut, wenn die Kasse nicht mehr nachfragt
    (Neustart, Kunde ist weggegangen). Offene Checkouts der letzten 24 h, alle 5 Minuten."""
    while True:
        time.sleep(300)
        if _DEMO_MODE or not os.getenv("SUMUP_API_KEY"):
            continue
        db = SessionLocal()
        try:
            cutoff = get_local_now() - timedelta(hours=24)
            open_ids = [t.checkout_id for t in db.query(models.PendingTopup).filter(
                models.PendingTopup.credited == False,
                models.PendingTopup.created_at >= cutoff,
            ).all()]
            for cid in open_ids:
                try:
                    _settle_topup(cid, _sumup.get_web_checkout_status(cid), db)
                except Exception as e:
                    db.rollback()  # sonst scheitern alle weiteren Abgleiche dieses Durchlaufs
                    logger.debug(f"SumUp-Abgleich für {cid} fehlgeschlagen: {e}")
        except Exception as e:
            logger.warning(f"SumUp-Abgleich fehlgeschlagen: {e}")
        finally:
            db.close()

threading.Thread(target=_topup_reconcile_loop, daemon=True, name="topup-reconcile").start()
