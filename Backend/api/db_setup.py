"""Datenbank anlegen und auf den jetzigen Stand bringen."""
import database
import models
from database import SessionLocal, engine
from sqlalchemy.orm import Session
from api.core import logger


models.Base.metadata.create_all(bind=engine)

def _migrate_restored_database() -> None:
    """Bringt eine wiederhergestellte, womöglich ältere Datenbank auf den jetzigen Stand."""
    engine.dispose()
    raw = engine.raw_connection()
    try:
        database._run_migrations(raw)
    finally:
        raw.close()
    models.Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        _migrate_db(db)
    finally:
        db.close()

def _migrate_db(db: Session):
    """Fügt neue Spalten zur users-Tabelle hinzu (SQLite-kompatibel)."""
    from sqlalchemy import text
    migrations = [
        "ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'Mitglied'",
        "ALTER TABLE users ADD COLUMN pos_enabled BOOLEAN NOT NULL DEFAULT 1",
        "ALTER TABLE users ADD COLUMN admin_enabled BOOLEAN NOT NULL DEFAULT 0",
        "ALTER TABLE products ADD COLUMN guest_price REAL",
        "ALTER TABLE transactions ADD COLUMN comment TEXT",
        "ALTER TABLE categories ADD COLUMN sort_order INTEGER DEFAULT 0",
        "ALTER TABLE products ADD COLUMN sort_order INTEGER DEFAULT 0",
        "ALTER TABLE users ADD COLUMN kassen_pin TEXT",
        "ALTER TABLE products ADD COLUMN image_url TEXT",
        "ALTER TABLE products ADD COLUMN ean TEXT",
        "ALTER TABLE products ADD COLUMN stock INTEGER",
        "ALTER TABLE products ADD COLUMN min_stock INTEGER",
        "ALTER TABLE products ADD COLUMN guest_only BOOLEAN NOT NULL DEFAULT 0",
        "ALTER TABLE users ADD COLUMN balance REAL NOT NULL DEFAULT 0.0",
        "ALTER TABLE users ADD COLUMN monthly_budget_limit REAL",
        "ALTER TABLE users ADD COLUMN max_overdraft REAL",
        "ALTER TABLE products ADD COLUMN freedrink_kast_ids TEXT",
        "ALTER TABLE products ADD COLUMN deleted_at DATETIME",
        "ALTER TABLE transactions ADD COLUMN username TEXT",
        "ALTER TABLE vouchers ADD COLUMN buyer_firstname TEXT",
        "ALTER TABLE vouchers ADD COLUMN buyer_lastname TEXT",
        "ALTER TABLE vouchers ADD COLUMN vf_status INTEGER",
        "ALTER TABLE vouchers ADD COLUMN vf_error TEXT",
        "ALTER TABLE vouchers ADD COLUMN redeemed_by TEXT",
        "ALTER TABLE vouchers ADD COLUMN valid_years INTEGER",
        "ALTER TABLE vouchers ADD COLUMN zipcode TEXT",
        "ALTER TABLE vouchers ADD COLUMN town TEXT",
        "ALTER TABLE users ADD COLUMN email TEXT",
        "ALTER TABLE users ADD COLUMN mail_lowbalance BOOLEAN NOT NULL DEFAULT 1",
        "ALTER TABLE users ADD COLUMN mail_statement BOOLEAN NOT NULL DEFAULT 1",
        "ALTER TABLE users ADD COLUMN lowbalance_warned BOOLEAN NOT NULL DEFAULT 0",
        "ALTER TABLE users ADD COLUMN statement_month TEXT",
        "ALTER TABLE events ADD COLUMN track_stock BOOLEAN NOT NULL DEFAULT 0",
        "ALTER TABLE events ADD COLUMN code TEXT",
        "ALTER TABLE transactions ADD COLUMN balance_charged BOOLEAN",
        "ALTER TABLE transactions ADD COLUMN payment TEXT",
        "ALTER TABLE transactions ADD COLUMN kind TEXT",
        "ALTER TABLE transaction_items ADD COLUMN stock_deducted INTEGER",
        "ALTER TABLE event_items ADD COLUMN stock INTEGER",
        "ALTER TABLE event_sale_lines ADD COLUMN item_id INTEGER",
        "ALTER TABLE products ADD COLUMN min_age INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE users ADD COLUMN birthdate TEXT",
        "ALTER TABLE event_items ADD COLUMN min_age INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE transactions ADD COLUMN client_id TEXT",
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_transactions_client_id ON transactions (client_id)",
        "ALTER TABLE transaction_items ADD COLUMN salestax REAL",
    ]
    for sql in migrations:
        try:
            db.execute(text(sql))
            db.commit()
        except Exception as e:
            db.rollback()
            msg = str(e).lower()
            if "already exists" not in msg and "duplicate column" not in msg:
                logger.warning(f"Migration fehlgeschlagen [{sql[:60]}]: {e}")
    # Ältere Positionen bekommen den heutigen MwSt-Satz des Produkts und behalten ihn dann
    try:
        db.execute(text(
            "UPDATE transaction_items SET salestax = (SELECT salestax FROM products WHERE products.id = transaction_items.product_id) "
            "WHERE salestax IS NULL"
        ))
        db.commit()
    except Exception as e:
        db.rollback()
        logger.warning(f"MwSt-Satz in Buchungen nachtragen fehlgeschlagen: {e}")
    # Benutzernamen in ältere Buchungen nachtragen (für Benutzer, die es noch gibt)
    try:
        db.execute(text(
            "UPDATE transactions SET username = (SELECT username FROM users WHERE users.id = transactions.user_id) "
            "WHERE username IS NULL"
        ))
        db.commit()
    except Exception as e:
        db.rollback()
        logger.warning(f"Benutzernamen in Buchungen nachtragen fehlgeschlagen: {e}")
