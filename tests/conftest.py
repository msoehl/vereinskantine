"""Startet das Backend auf einer Kopie in einem Wegwerf-Ordner: eigene Datenbank und Einstellungen,
nichts aus dem echten Backend/ wird angefasst. Aufruf: python -m pytest tests"""
import os
import shutil
import sys
import time
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parent.parent / "Backend"


@pytest.fixture(scope="session")
def app_dir(tmp_path_factory):
    target = tmp_path_factory.mktemp("backend")
    for f in [*BACKEND.glob("*.py"), *BACKEND.glob("*.json")]:
        if f.name != "settings.json":
            shutil.copy(f, target / f.name)
    shutil.copytree(BACKEND / "api", target / "api", ignore=shutil.ignore_patterns("__pycache__"))
    (target / "frontend" / "assets").mkdir(parents=True)
    (target / "frontend" / "index.html").write_text("<html></html>", encoding="utf-8")
    old = os.getcwd()
    os.chdir(target)
    sys.path.insert(0, str(target))
    yield target
    os.chdir(old)


@pytest.fixture(scope="session")
def main(app_dir):
    import main as module
    return module


@pytest.fixture(scope="session")
def client(main):
    from fastapi.testclient import TestClient
    return TestClient(main.app)


@pytest.fixture
def settings(main):
    """Setzt Einstellungen für einen Test und stellt danach den alten Stand her."""
    from api import core
    before = core._read_settings()

    def apply(**values):
        core._write_settings({**core._read_settings(), **values})

    yield apply
    core._write_settings(before)


@pytest.fixture
def db(main):
    session = main.SessionLocal()
    yield session
    session.close()


@pytest.fixture
def admin(main):
    from api import sessions
    token = "test-admin-token"
    sessions._active_sessions[sessions._session_key(token)] = {"username": "admin", "role": "Administrator", "last_seen": time.time()}
    return {"Authorization": f"Bearer {token}"}
