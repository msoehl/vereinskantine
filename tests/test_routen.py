"""Welche Route wen hereinlässt. Eine neue oder geänderte Route muss hier bewusst eingetragen werden."""
from pathlib import Path

ERWARTET = Path(__file__).with_name("routen.txt")


def _guard(route):
    offen = [route.dependant]
    while offen:
        dep = offen.pop()
        name = getattr(dep.call, "__name__", "")
        if name.startswith("_require_"):
            return name.removeprefix("_require_")
        offen += dep.dependencies
    return "offen"


def _routen(routes):
    for route in routes:
        # Neuere FastAPI-Versionen hängen eingebundene Router als eigenes Objekt ein
        if hasattr(route, "original_router"):
            yield from _routen(route.original_router.routes)
        elif hasattr(route, "dependant") and hasattr(route, "methods"):
            yield from (f"{method} {route.path} {_guard(route)}" for method in route.methods)


def test_zugriffsschutz_aller_routen(main):
    ist = sorted(_routen(main.app.routes))
    assert ist == ERWARTET.read_text(encoding="utf-8").split("\n")[:-1]


def test_spa_fallback_steht_zuletzt(main):
    assert main.app.routes[-1].path == "/{full_path:path}"
