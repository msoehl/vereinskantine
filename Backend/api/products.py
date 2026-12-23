"""Produkte, Produktbilder, Kategorien und Freigetränke."""
import models
import os
import schemas
from database import get_db
from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from models import Product, get_local_now
from services import preview_articles_from_vereinsflieger, sync_articles_from_vereinsflieger
from sqlalchemy.orm import Session
from typing import Optional
from api.core import PRODUCT_IMAGES_DIR, _DEMO_MODE, log_activity
from api.realtime import manager
from api.sessions import _require_admin, _require_administrator

router = APIRouter()


@router.post("/products/{product_id}/image")
async def upload_product_image(product_id: int, file: UploadFile = File(...), db: Session = Depends(get_db), _: str = Depends(_require_admin)):
    product = db.query(models.Product).filter(models.Product.id == product_id, models.Product.deleted_at == None).first()
    if not product:
        raise HTTPException(status_code=404, detail="Produkt nicht gefunden")
    allowed = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tiff", ".tif"}
    ext = os.path.splitext(file.filename or "")[1].lower()
    if ext not in allowed:
        raise HTTPException(status_code=400, detail="Nur PNG, JPG, WebP, GIF und BMP erlaubt.")
    contents = await file.read()
    if len(contents) > 25 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Datei zu groß (max. 25 MB).")
    # Bild in WebP konvertieren und auf max. 1200×1200 px begrenzen
    try:
        from PIL import Image as _PILImage
        import io as _io
        img = _PILImage.open(_io.BytesIO(contents))
        if img.mode in ("P", "LA"):
            img = img.convert("RGBA")
        elif img.mode not in ("RGB", "RGBA", "L"):
            img = img.convert("RGB")
        if img.width > 1200 or img.height > 1200:
            img.thumbnail((1200, 1200), _PILImage.LANCZOS)
        buf = _io.BytesIO()
        img.save(buf, format="WEBP", quality=85)
        buf.seek(0)
        output = buf.read()
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Bild konnte nicht verarbeitet werden: {exc}")
    # Alte Datei löschen falls vorhanden
    if product.image_url:
        old_path = os.path.join(PRODUCT_IMAGES_DIR, os.path.basename(product.image_url.split("?")[0]))  # ohne ?v=-Cache-Buster
        if os.path.exists(old_path):
            os.remove(old_path)
    filename = f"{product_id}.webp"
    filepath = os.path.join(PRODUCT_IMAGES_DIR, filename)
    with open(filepath, "wb") as f:
        f.write(output)
    import time as _time
    product.image_url = f"/product-images/{filename}?v={int(_time.time())}"
    db.commit()
    await manager.broadcast("products_changed")
    return {"image_url": product.image_url}

@router.delete("/products/{product_id}/image")
def delete_product_image(product_id: int, db: Session = Depends(get_db), _: str = Depends(_require_admin)):
    product = db.query(models.Product).filter(models.Product.id == product_id, models.Product.deleted_at == None).first()
    if not product:
        raise HTTPException(status_code=404, detail="Produkt nicht gefunden")
    if product.image_url:
        old_path = os.path.join(PRODUCT_IMAGES_DIR, os.path.basename(product.image_url.split("?")[0]))  # ohne ?v=-Cache-Buster
        if os.path.exists(old_path):
            os.remove(old_path)
        product.image_url = None
        db.commit()
    manager.broadcast_sync("products_changed")
    return {"status": "ok"}

@router.get("/freigetraenke")
def get_freigetraenke(db: Session = Depends(get_db)):
    kast_products = db.query(models.Product).filter(models.Product.is_kast == True, models.Product.deleted_at == None).all()
    kast_keys = {f"kast_{p.id}" for p in kast_products}
    kast_name_map = {f"kast_{p.id}": p.name for p in kast_products}
    pools = db.query(models.FreedrinkPool).all()
    result = []
    for p in pools:
        if p.count > 0:
            result.append({
                "key": p.category,
                "name": kast_name_map.get(p.category, p.category),
                "count": p.count,
            })
    return result

@router.post("/freigetraenke/{key}/reset")
def reset_freigetraenke(key: str, db: Session = Depends(get_db), _: str = Depends(_require_admin)):
    pool = db.query(models.FreedrinkPool).filter_by(category=key).first()
    if pool:
        pool.count = 0
        db.commit()
    manager.broadcast_sync("freigetraenke_changed")
    return {"status": "ok"}

@router.get("/categories", response_model=list[schemas.CategoryOut])
def get_categories(db: Session = Depends(get_db)):
    return db.query(models.Category).order_by(models.Category.sort_order).all()

@router.post("/categories/reorder")
def reorder_categories(names: list[str], db: Session = Depends(get_db), _: str = Depends(_require_admin)):
    for i, name in enumerate(names):
        cat = db.query(models.Category).filter(models.Category.name == name).first()
        if cat:
            cat.sort_order = i
    db.commit()
    manager.broadcast_sync("products_changed")
    return {"status": "ok"}

@router.post("/categories", response_model=schemas.CategoryOut)
def create_category(cat: schemas.CategoryCreate, db: Session = Depends(get_db), _: str = Depends(_require_admin)):
    if db.query(models.Category).filter(models.Category.name == cat.name).first():
        raise HTTPException(status_code=400, detail="Kategorie existiert bereits")
    count = db.query(models.Category).count()
    db_cat = models.Category(name=cat.name, color=cat.color, sort_order=count)
    db.add(db_cat)
    if not db.query(models.FreedrinkPool).filter_by(category=cat.name).first():
        db.add(models.FreedrinkPool(category=cat.name, count=0))
    db.commit()
    db.refresh(db_cat)
    manager.broadcast_sync("products_changed")
    return db_cat

@router.put("/categories/{name}", response_model=schemas.CategoryOut)
def rename_category(name: str, body: schemas.CategoryRename, db: Session = Depends(get_db), _: str = Depends(_require_admin)):
    cat = db.query(models.Category).filter(models.Category.name == name).first()
    if not cat:
        raise HTTPException(status_code=404, detail="Kategorie nicht gefunden")
    new_name = body.name.strip()
    if not new_name:
        raise HTTPException(status_code=400, detail="Name darf nicht leer sein")
    if new_name != name and db.query(models.Category).filter(models.Category.name == new_name).first():
        raise HTTPException(status_code=400, detail="Name bereits vergeben")
    if new_name != name:
        # PK rename: create new, migrate references, delete old
        new_cat = models.Category(name=new_name, color=body.color, sort_order=cat.sort_order)
        db.add(new_cat)
        db.flush()
        db.query(models.Product).filter(models.Product.category == name).update({"category": new_name})
        pool = db.query(models.FreedrinkPool).filter_by(category=name).first()
        if pool:
            new_pool = models.FreedrinkPool(category=new_name, count=pool.count)
            db.add(new_pool)
            db.delete(pool)
        db.delete(cat)
    else:
        cat.color = body.color
        new_cat = cat
    db.commit()
    db.refresh(new_cat)
    manager.broadcast_sync("products_changed")
    return new_cat

@router.delete("/categories/{name}")
def delete_category(name: str, db: Session = Depends(get_db), _: str = Depends(_require_admin)):
    cat = db.query(models.Category).filter(models.Category.name == name).first()
    if not cat:
        raise HTTPException(status_code=404, detail="Kategorie nicht gefunden")
    pool = db.query(models.FreedrinkPool).filter_by(category=name).first()
    if pool:
        db.delete(pool)
    db.delete(cat)
    db.commit()
    manager.broadcast_sync("products_changed")
    return {"message": "Kategorie gelöscht"}

@router.get("/products", response_model=list[schemas.ProductOut])
def get_products(db: Session = Depends(get_db)):
    return db.query(models.Product).filter(models.Product.deleted_at == None).order_by(models.Product.sort_order).all()

@router.post("/products/reorder")
def reorder_products(ids: list[int], db: Session = Depends(get_db), _: str = Depends(_require_admin)):
    for i, pid in enumerate(ids):
        prod = db.get(models.Product, pid)
        if prod:
            prod.sort_order = i
    db.commit()
    manager.broadcast_sync("products_changed")
    return {"status": "ok"}

# Eigene Strichcodes beginnen mit 200: Das Präfix 200–299 ist bei GS1 für den internen Gebrauch
# reserviert, es kollidiert also nie mit dem Code eines Markenartikels.
GENERATED_EAN_PREFIX = "200"


def ean13_check_digit(digits12: str) -> str:
    total = sum(int(d) * (3 if i % 2 else 1) for i, d in enumerate(digits12))
    return str((10 - total % 10) % 10)


def _next_generated_ean(taken: set) -> str:
    number = 0
    for code in taken:
        if code and len(code) == 13 and code.isdigit() and code.startswith(GENERATED_EAN_PREFIX):
            number = max(number, int(code[len(GENERATED_EAN_PREFIX):12]))
    while True:
        number += 1
        base = f"{GENERATED_EAN_PREFIX}{number:09d}"
        if base + ean13_check_digit(base) not in taken:
            return base + ean13_check_digit(base)


@router.post("/products/generate-eans")
def generate_missing_eans(db: Session = Depends(get_db), admin_user: str = Depends(_require_admin)):
    """Gibt jedem Produkt ohne EAN einen eigenen EAN-13. Vorhandene Codes bleiben."""
    # Auch Codes gelöschter Produkte zählen: die Spalte ist über alle Zeilen eindeutig
    taken = {code for (code,) in db.query(models.Product.ean).filter(models.Product.ean.isnot(None))}
    created = 0
    products = db.query(models.Product).filter(models.Product.deleted_at.is_(None)).order_by(models.Product.sort_order, models.Product.id)
    for prod in products.all():
        if prod.ean:
            continue
        prod.ean = _next_generated_ean(taken)
        taken.add(prod.ean)
        created += 1
    if created:
        db.commit()
        log_activity(db, "edit", "product", None, None, f"{created} EAN-Codes für Produkte ohne Code erzeugt", user=admin_user)
        manager.broadcast_sync("products_changed")
    return {"created": created}


@router.post("/products/bulk")
def bulk_edit_products(body: schemas.BulkProductEdit, db: Session = Depends(get_db), admin_user: str = Depends(_require_admin)):
    """Ändert Kategorie, Mehrwertsteuer, Gastpreis, Mindestbestand oder alle Preise um einen Prozentsatz."""
    if body.category is not None and not db.get(models.Category, body.category):
        raise HTTPException(status_code=400, detail="Kategorie nicht gefunden")
    products = db.query(models.Product).filter(models.Product.id.in_(body.ids), models.Product.deleted_at.is_(None)).all()
    if not products:
        raise HTTPException(status_code=404, detail="Keine Produkte gefunden")
    factor = 1 + body.price_percent / 100 if body.price_percent is not None else None
    for prod in products:
        if body.category is not None:
            prod.category = body.category
        if body.salestax is not None:
            prod.salestax = body.salestax
        if body.min_stock is not None:
            prod.min_stock = body.min_stock
        if body.clear_guest_price:
            prod.guest_price = None
        elif body.guest_price is not None:
            prod.guest_price = body.guest_price
        if factor is not None:
            prod.price = round(prod.price * factor, 2)
            if prod.guest_price is not None and not body.clear_guest_price and body.guest_price is None:
                prod.guest_price = round(prod.guest_price * factor, 2)
    db.commit()
    log_activity(db, "edit", "product", None, None, f"{len(products)} Produkte gemeinsam geändert", user=admin_user)
    manager.broadcast_sync("products_changed")
    return {"changed": len(products)}


@router.post("/products/stock-count")
def save_stock_count(body: schemas.StockCount, db: Session = Depends(get_db), admin_user: str = Depends(_require_admin)):
    """Übernimmt gezählte Bestände (Inventur). Gezählt ist gezählt: der alte Bestand wird überschrieben."""
    counts = {item.id: item.stock for item in body.items}
    products = db.query(models.Product).filter(models.Product.id.in_(list(counts)), models.Product.deleted_at.is_(None)).all()
    changed = 0
    for prod in products:
        if prod.stock != counts[prod.id]:
            changed += 1
        prod.stock = counts[prod.id]
    db.commit()
    log_activity(db, "edit", "product", None, None, f"Inventur: {len(products)} Bestände gezählt, {changed} geändert", user=admin_user)
    manager.broadcast_sync("products_changed")
    return {"counted": len(products), "changed": changed}


def _claim_product_name_and_ean(db: Session, name: str, ean: Optional[str], exclude_id: Optional[int] = None) -> None:
    """name und ean sind in der DB eindeutig. Gelöschte Produkte geben beides frei (Buchungen
    speichern den Produktnamen selbst); bei aktiven Produkten → 400 statt IntegrityError."""
    from sqlalchemy import or_
    conds = [models.Product.name == name]
    if ean:
        conds.append(models.Product.ean == ean)
    query = db.query(models.Product).filter(or_(*conds))
    if exclude_id is not None:
        query = query.filter(models.Product.id != exclude_id)
    for other in query.all():
        if other.deleted_at is None:
            field = "Name" if other.name == name else "EAN"
            raise HTTPException(status_code=400, detail=f"{field} wird bereits von „{other.name}“ verwendet")
        if other.name == name:
            other.name = f"{other.name} [gelöscht #{other.id}]"
        if ean and other.ean == ean:
            other.ean = None
    db.flush()

@router.post("/products", response_model=schemas.ProductOut)
def create_product(prod: schemas.ProductCreate, request: Request, db: Session = Depends(get_db), admin_user: str = Depends(_require_admin)):
    _claim_product_name_and_ean(db, prod.name, prod.ean)
    count = db.query(models.Product).filter(models.Product.deleted_at == None).count()
    db_item = models.Product(**prod.model_dump(), sort_order=count)
    db.add(db_item)
    db.commit()
    db.refresh(db_item)
    log_activity(db, "add", "product", db_item.id, db_item.name, f'Produkt "{db_item.name}" mit Preis €{db_item.price:.2f} erstellt', user=admin_user)
    manager.broadcast_sync("products_changed")
    return db_item

@router.put("/products/{id}", response_model=schemas.ProductOut)
def update_product(id: int, product: schemas.ProductUpdate, request: Request, db: Session = Depends(get_db), admin_user: str = Depends(_require_admin)):
    db_product = db.get(Product, id)
    if not db_product or db_product.deleted_at is not None:
        raise HTTPException(status_code=404, detail="Produkt nicht gefunden")
    _claim_product_name_and_ean(db, product.name, product.ean, exclude_id=id)
    for attr, value in product.model_dump(exclude_unset=True).items():
        setattr(db_product, attr, value)
    db.commit()
    db.refresh(db_product)
    log_activity(db, "edit", "product", db_product.id, db_product.name, f'Produkt "{db_product.name}" (ID: {id}) aktualisiert', user=admin_user)
    manager.broadcast_sync("products_changed")
    return db_product

@router.delete("/products/{product_id}")
def delete_product(product_id: int, request: Request, db: Session = Depends(get_db), admin_user: str = Depends(_require_admin)):
    product = db.query(models.Product).filter(models.Product.id == product_id, models.Product.deleted_at == None).first()
    if product:
        product_name = product.name
        product.deleted_at = get_local_now()
        db.commit()
        log_activity(db, "delete", "product", product_id, product_name, f'Produkt "{product_name}" (ID: {product_id}) gelöscht', user=admin_user)
        manager.broadcast_sync("products_changed")
        return {"message": "Produkt gelöscht"}
    else:
        raise HTTPException(status_code=404, detail="Produkt nicht gefunden")

@router.get("/sync/articles/vereinsflieger")
def preview_articles_endpoint(db: Session = Depends(get_db), _: str = Depends(_require_administrator)):
    if _DEMO_MODE:
        return {"articles": []}
    try:
        return {"articles": preview_articles_from_vereinsflieger(db)}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.post("/sync/articles/vereinsflieger")
def sync_articles_from_vereinsflieger_endpoint(request: Request, body: Optional[schemas.ArticleSelectionIn] = None, db: Session = Depends(get_db), admin_user: str = Depends(_require_administrator)):
    if _DEMO_MODE:
        return {"message": "0 Artikel synchronisiert (Demo-Modus)."}
    try:
        count = sync_articles_from_vereinsflieger(db, body.selected, body.offered) if body else sync_articles_from_vereinsflieger(db)
        log_activity(db, "import", "product", None, None, f'{count} Artikel von Vereinsflieger synchronisiert', user=admin_user)
        manager.broadcast_sync("products_changed")
        return {"message": f"{count} Artikel synchronisiert."}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
