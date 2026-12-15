"""Beanstandete Buchungen ansehen und entscheiden."""
import models
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
import vf_queue
from database import get_db
from models import Dispute, Transaction, TransactionItem
from api.core import log_activity
from api.realtime import manager
from api.sessions import _require_admin
from api.transactions import _cancel_transaction

router = APIRouter()


def _transaction(dispute: Dispute, db: Session):
    """Die beanstandete Buchung, oder None wenn sie inzwischen storniert ist."""
    txn = db.get(Transaction, dispute.transaction_id)
    same = txn and txn.user_id == dispute.user_id and txn.timestamp.isoformat() == dispute.txn_time
    return txn if same else None


def _open_dispute(dispute_id: int, db: Session) -> Dispute:
    dispute = db.get(Dispute, dispute_id)
    if not dispute or dispute.status != "open":
        raise HTTPException(status_code=404, detail="Beanstandung nicht gefunden oder schon entschieden")
    return dispute


@router.get("/disputes")
def list_disputes(db: Session = Depends(get_db), _: str = Depends(_require_admin)):
    result = []
    for dispute in db.query(Dispute).filter(Dispute.status == "open").order_by(Dispute.created_at).all():
        txn = _transaction(dispute, db)
        if not txn:  # unter "Transaktionen" storniert: damit erledigt
            dispute.status = "accepted"
            continue
        user = db.get(models.User, dispute.user_id)
        items = db.query(TransactionItem).filter(TransactionItem.transaction_id == txn.id).all()
        result.append({
            "id": dispute.id, "transaction_id": txn.id, "timestamp": dispute.txn_time, "total": txn.total,
            "payment": txn.payment, "comment": txn.comment or "",
            "username": user.username if user else "Gelöschtes Mitglied", "reason": dispute.reason,
            "items": ", ".join(f"{i.product_name} x{i.amount}" for i in items),
        })
    db.commit()
    return result


@router.post("/disputes/{dispute_id}/accept")
def accept_dispute(dispute_id: int, db: Session = Depends(get_db), admin: str = Depends(_require_admin)):
    """Storniert die Buchung."""
    with vf_queue.locked():
        dispute = _open_dispute(dispute_id, db)
        txn = _transaction(dispute, db)
        dispute.status, dispute.resolved_by = "accepted", admin
        if txn:
            _cancel_transaction(txn.id, db, admin)
        db.commit()
    manager.broadcast_sync("users_changed")
    return {"status": "ok"}


@router.post("/disputes/{dispute_id}/reject")
def reject_dispute(dispute_id: int, db: Session = Depends(get_db), admin: str = Depends(_require_admin)):
    dispute = _open_dispute(dispute_id, db)
    dispute.status, dispute.resolved_by = "rejected", admin
    log_activity(db, "edit", "dispute", dispute.id, str(dispute.transaction_id),
                 f"Beanstandung zu Transaktion #{dispute.transaction_id} abgelehnt", user=admin)
    db.commit()
    return {"status": "ok"}
