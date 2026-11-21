-- =============================================================================
-- Migración 002: Soporte Multi-Negocio (Multi-Tenant) y Autenticación con Google
-- Motor: SQLite 3 (Strict Foreign Keys, Transacciones ACID, WAL)
-- =============================================================================

PRAGMA foreign_keys = ON;

-- 1. Tabla de Negocios / Establecimientos
CREATE TABLE IF NOT EXISTS stores (
    id              TEXT PRIMARY KEY,
    store_name      TEXT NOT NULL,
    nit             TEXT NOT NULL,
    owner_name      TEXT NOT NULL,
    owner_document  TEXT,
    address         TEXT,
    neighborhood    TEXT,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);

-- Negocio predeterminado para registros existentes
INSERT OR IGNORE INTO stores (
    id, store_name, nit, owner_name, owner_document, address, neighborhood, created_at, updated_at
) VALUES (
    'main_store',
    'Tienda Kairo Central',
    '900.123.456-7',
    'Carlos Mendoza',
    '1020784512',
    'Calle 10 # 5-20 Local 1',
    'Chapinero Central',
    datetime('now'),
    datetime('now')
);

-- 2. Modificaciones a la tabla users para multi-tenant y Google Auth
-- SQLite soporta ADD COLUMN individualmente
ALTER TABLE users ADD COLUMN store_id TEXT REFERENCES stores(id) ON DELETE RESTRICT;
ALTER TABLE users ADD COLUMN google_sub TEXT;
ALTER TABLE users ADD COLUMN google_email TEXT;

UPDATE users SET store_id = 'main_store' WHERE store_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub) WHERE google_sub IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_store ON users(store_id);

-- 3. Asignación de store_id a entidades operativas
ALTER TABLE categories ADD COLUMN store_id TEXT REFERENCES stores(id) ON DELETE CASCADE;
UPDATE categories SET store_id = 'main_store' WHERE store_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_categories_store ON categories(store_id);

ALTER TABLE products ADD COLUMN store_id TEXT REFERENCES stores(id) ON DELETE CASCADE;
UPDATE products SET store_id = 'main_store' WHERE store_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_products_store ON products(store_id);

ALTER TABLE lots ADD COLUMN store_id TEXT REFERENCES stores(id) ON DELETE CASCADE;
UPDATE lots SET store_id = 'main_store' WHERE store_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_lots_store ON lots(store_id);

ALTER TABLE sales ADD COLUMN store_id TEXT REFERENCES stores(id) ON DELETE CASCADE;
UPDATE sales SET store_id = 'main_store' WHERE store_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_sales_store ON sales(store_id);

ALTER TABLE inventory_movements ADD COLUMN store_id TEXT REFERENCES stores(id) ON DELETE CASCADE;
UPDATE inventory_movements SET store_id = 'main_store' WHERE store_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_movements_store ON inventory_movements(store_id);
