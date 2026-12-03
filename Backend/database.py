from typing import Generator
from sqlalchemy import create_engine, event
from sqlalchemy.engine import Connection
from sqlalchemy.orm import sessionmaker
from sqlalchemy.orm import Session

DATABASE_URL = "sqlite:///./kantine.db"
engine = create_engine(DATABASE_URL, connect_args={"check_same_thread": False})


def _run_migrations(conn) -> None:
    cursor = conn.cursor()

    cursor.execute("PRAGMA table_info(users)")
    user_cols = {row[1] for row in cursor.fetchall()}
    if "vf_memberid" in user_cols and "ext_memberid" not in user_cols:
        cursor.execute("ALTER TABLE users RENAME COLUMN vf_memberid TO ext_memberid")

    cursor.execute("PRAGMA table_info(products)")
    product_cols = {row[1] for row in cursor.fetchall()}
    if "vfl_articleid" in product_cols and "vereinsflieger_articleid" not in product_cols:
        cursor.execute("ALTER TABLE products RENAME COLUMN vfl_articleid TO vereinsflieger_articleid")

    conn.commit()
    cursor.close()


def _migrate_settings(settings_path: str = "settings.json") -> None:
    import json
    try:
        with open(settings_path, "r", encoding="utf-8") as f:
            s = json.load(f)
    except Exception:
        return
    changed = False
    if "vfl_enabled" in s and "vereinsflieger_enabled" not in s:
        s["vereinsflieger_enabled"] = s.pop("vfl_enabled")
        changed = True
    if changed:
        with open(settings_path, "w", encoding="utf-8") as f:
            json.dump(s, f)


@event.listens_for(engine, "connect")
def set_sqlite_pragma(dbapi_connection: Connection, _connection_record) -> None:
    cursor = dbapi_connection.cursor()
    cursor.execute("PRAGMA foreign_keys = ON")
    cursor.close()


# Einmalige Migrationen beim ersten Verbindungsaufbau
with engine.connect() as _conn:
    _run_migrations(_conn.connection.dbapi_connection)  # type: ignore[attr-defined]
_migrate_settings()
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def get_db() -> Generator[Session, None, None]:
    db: Session = SessionLocal()
    try:
        yield db
    finally:
        db.close()