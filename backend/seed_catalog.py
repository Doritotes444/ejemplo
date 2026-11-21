"""
backend/seed_catalog.py
Semilla de catálogo inicial para main_store a partir de data.json:
- Registra categorías
- Registra los 400 productos reales en COP con sus códigos EAN-13 y SKUs
- Genera lotes iniciales FEFO con stock disponible para operar el POS
"""

import json
import sqlite3
from pathlib import Path
from datetime import datetime, timedelta

DB_PATH = Path(__file__).resolve().parent.parent / "data" / "kairo_pos.sqlite3"
DATA_JSON_PATH = Path(__file__).resolve().parent.parent / "data.json"

def seed():
    if not DATA_JSON_PATH.exists():
        print(f"data.json no encontrado en {DATA_JSON_PATH}")
        return

    with open(DATA_JSON_PATH, "r", encoding="utf-8") as f:
        catalog = json.load(f)

    categories = catalog.get("categories", [])
    products = catalog.get("products", [])

    conn = sqlite3.connect(DB_PATH)
    cur = conn.cursor()

    store_id = "main_store"
    now_iso = datetime.now().isoformat()

    print(f"Sembrando {len(categories)} categorías y {len(products)} productos para {store_id}...")

    # 1. Categorías
    for cat in categories:
        cat_id = str(cat.get("id"))
        cat_name = cat.get("name")
        cur.execute(
            """INSERT OR IGNORE INTO categories (id, name, created_at, store_id)
               VALUES (?, ?, ?, ?)""",
            (cat_id, cat_name, now_iso, store_id),
        )

    # Mapa de categorías existentes
    cat_map = {row[1].lower(): row[0] for row in cur.execute("SELECT id, name FROM categories WHERE store_id = ?", (store_id,)).fetchall()}
    default_cat_id = list(cat_map.values())[0] if cat_map else "cat_abarrotes"

    # 2. Productos y Lotes iniciales
    base_date = datetime.now()

    for idx, prod in enumerate(products):
        prod_id = str(prod.get("id"))
        sku = str(prod.get("sku", f"SKU-{idx+1:04d}"))
        name = str(prod.get("name", f"Producto {idx+1}"))
        raw_cat = str(prod.get("category_id", "")).lower()
        cat_id = raw_cat if raw_cat in cat_map.values() else default_cat_id
        barcode = str(prod.get("barcode", ""))
        unit = str(prod.get("unit", "und"))
        sale_price = float(prod.get("sale_price", 1000))
        cost_price = float(prod.get("cost_price", sale_price * 0.75))
        image_url = prod.get("image_url", "")
        min_stock = float(prod.get("min_stock", 5))

        cur.execute(
            """INSERT INTO products (
                id, store_id, category_id, sku, barcode, name,
                unit, sale_price, min_stock, is_active,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                sale_price = excluded.sale_price,
                is_active = 1""",
            (
                prod_id, store_id, cat_id, sku, barcode, name,
                unit, sale_price, min_stock,
                now_iso, now_iso
            ),
        )

        # Lote inicial para tener stock disponible en caja POS
        # Variar fechas de vencimiento: algunos a 5 días (para alerta de Kairo), otros a 6 meses
        lot_id = f"lot_seed_{idx + 1:04d}"
        exp_days = 5 if idx == 0 else (60 + (idx % 180))
        exp_date = (base_date + timedelta(days=exp_days)).strftime("%Y-%m-%d")
        init_qty = 25.0 if unit in ["kg", "lb", "lt"] else 15.0

        cur.execute(
            """INSERT INTO lots (
                id, store_id, product_id, lot_number, entry_date,
                expiration_date, unit_cost, initial_quantity,
                available_quantity, notes, created_by, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'seed', ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                available_quantity = excluded.available_quantity""",
            (
                lot_id, store_id, prod_id, f"LOTE-{idx + 1:04d}",
                now_iso[:10], exp_date, cost_price, init_qty,
                init_qty, now_iso, now_iso
            ),
        )

    conn.commit()
    conn.close()
    print("✓ Catálogo sembrado con éxito en base de datos SQLite.")

if __name__ == "__main__":
    seed()
