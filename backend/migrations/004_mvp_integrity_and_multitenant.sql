-- =============================================================================
-- Migración 004: Integridad Multi-Tenant, Precisión Comercial, Pagos Extendidos,
--                Descuentos/Impuestos, Devoluciones Parciales y Reseñas Privadas
-- Motor: SQLite 3 (Strict Foreign Keys, Transacciones ACID, WAL)
-- REQUIRES_FK_OFF
-- =============================================================================

-- 1. Columnas adicionales de contacto comercial en stores
ALTER TABLE stores ADD COLUMN phone TEXT DEFAULT '';
ALTER TABLE stores ADD COLUMN city TEXT DEFAULT '';

-- 2. Secuencias atómicas por tienda para folios sin colisión multi-tenant
CREATE TABLE IF NOT EXISTS store_sequences (
    store_id      TEXT PRIMARY KEY REFERENCES stores(id) ON DELETE CASCADE,
    last_sale_seq INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO store_sequences (store_id, last_sale_seq)
SELECT s.id, COALESCE((SELECT COUNT(*) FROM sales sa WHERE sa.store_id = s.id), 0)
FROM stores s;

-- 3. Ampliar métodos de pago colombianos (Efectivo, Nequi, Bancolombia, Daviplata, Transferencia, Mixto)
CREATE TABLE payment_methods_v4 (
    code          TEXT PRIMARY KEY CHECK (code IN ('efectivo', 'nequi', 'bancolombia', 'daviplata', 'transferencia', 'mixto')),
    name          TEXT NOT NULL UNIQUE,
    requires_cash INTEGER NOT NULL DEFAULT 0 CHECK (requires_cash IN (0, 1)),
    is_active     INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))
);

INSERT OR IGNORE INTO payment_methods_v4 (code, name, requires_cash, is_active)
SELECT code, name, requires_cash, is_active FROM payment_methods;

INSERT OR IGNORE INTO payment_methods_v4 (code, name, requires_cash, is_active) VALUES
    ('efectivo',      'Efectivo',      1, 1),
    ('nequi',         'Nequi',         0, 1),
    ('bancolombia',   'Bancolombia',   0, 1),
    ('daviplata',     'Daviplata',     0, 1),
    ('transferencia', 'Transferencia', 0, 1),
    ('mixto',         'Pago Mixto',    1, 1);

DROP TABLE payment_methods;
ALTER TABLE payment_methods_v4 RENAME TO payment_methods;

-- 4. Reconstruir categories con unicidad por negocio UNIQUE(store_id, name)
CREATE TABLE categories_v4 (
    id          TEXT PRIMARY KEY,
    store_id    TEXT NOT NULL DEFAULT 'main_store' REFERENCES stores(id) ON DELETE CASCADE,
    name        TEXT NOT NULL COLLATE NOCASE,
    description TEXT,
    is_active   INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at  TEXT NOT NULL,
    UNIQUE (store_id, name)
);

INSERT INTO categories_v4 (id, store_id, name, description, is_active, created_at)
SELECT id, COALESCE(store_id, 'main_store'), name, description, is_active, created_at
FROM categories;

DROP TABLE categories;
ALTER TABLE categories_v4 RENAME TO categories;
CREATE INDEX IF NOT EXISTS idx_categories_store ON categories(store_id);

-- 5. Reconstruir products con unicidad por negocio y columnas completas de catálogo
CREATE TABLE products_v4 (
    id          TEXT PRIMARY KEY,
    store_id    TEXT NOT NULL DEFAULT 'main_store' REFERENCES stores(id) ON DELETE CASCADE,
    sku         TEXT NOT NULL COLLATE NOCASE,
    barcode     TEXT COLLATE NOCASE,
    name        TEXT NOT NULL,
    description TEXT,
    category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
    unit        TEXT NOT NULL DEFAULT 'und' CHECK (unit IN ('und', 'kg', 'lb', 'lt', 'gr', 'caja')),
    unit_cost   REAL NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
    sale_price  REAL NOT NULL CHECK (sale_price > 0),
    min_stock   REAL NOT NULL DEFAULT 5 CHECK (min_stock >= 0),
    color_tag   TEXT,
    image_url   TEXT,
    is_active   INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    UNIQUE (store_id, sku)
);

INSERT INTO products_v4 (
    id, store_id, sku, barcode, name, description, category_id, unit,
    unit_cost, sale_price, min_stock, color_tag, image_url, is_active, created_at, updated_at
)
SELECT
    id, COALESCE(store_id, 'main_store'), sku, barcode, name, NULL, category_id, unit,
    0, sale_price, min_stock, NULL, NULL, is_active, created_at, updated_at
FROM products;

DROP TABLE products;
ALTER TABLE products_v4 RENAME TO products;

CREATE INDEX IF NOT EXISTS idx_products_store ON products(store_id);
CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(store_id, barcode);
CREATE UNIQUE INDEX IF NOT EXISTS idx_products_store_barcode_unique
    ON products(store_id, barcode COLLATE NOCASE) WHERE barcode IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id);
CREATE INDEX IF NOT EXISTS idx_products_active ON products(is_active);

-- 6. Reconstruir sales con unicidad por negocio (folio y client_operation_id), descuentos, impuestos y pago mixto
CREATE TABLE sales_v4 (
    id                         TEXT PRIMARY KEY,
    store_id                   TEXT NOT NULL DEFAULT 'main_store' REFERENCES stores(id) ON DELETE CASCADE,
    shift_id                   TEXT REFERENCES cash_shifts(id) ON DELETE SET NULL,
    folio                      TEXT NOT NULL,
    client_operation_id        TEXT,
    user_id                    TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    payment_method_code        TEXT NOT NULL REFERENCES payment_methods(code) ON DELETE RESTRICT,
    subtotal                   REAL NOT NULL CHECK (subtotal >= 0),
    discount_amount            REAL NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
    tax_rate                   REAL NOT NULL DEFAULT 0 CHECK (tax_rate >= 0 AND tax_rate <= 100),
    tax_amount                 REAL NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
    total                      REAL NOT NULL CHECK (total >= 0),
    amount_received            REAL NOT NULL CHECK (amount_received >= 0),
    change_amount              REAL NOT NULL DEFAULT 0 CHECK (change_amount >= 0),
    payment_breakdown_json     TEXT,
    status                     TEXT NOT NULL DEFAULT 'COMPLETADA' CHECK (status IN ('COMPLETADA', 'ANULADA', 'DEVOLUCION_PARCIAL')),
    notes                      TEXT,
    transfer_verification_json TEXT,
    voided_at                  TEXT,
    voided_by                  TEXT REFERENCES users(id) ON DELETE SET NULL,
    void_reason                TEXT,
    void_operation_id          TEXT,
    refund_issued              INTEGER NOT NULL DEFAULT 0 CHECK (refund_issued IN (0, 1)),
    refund_method              TEXT,
    refund_amount              REAL NOT NULL DEFAULT 0 CHECK (refund_amount >= 0),
    refund_shift_id            TEXT REFERENCES cash_shifts(id) ON DELETE SET NULL,
    print_count                INTEGER NOT NULL DEFAULT 0 CHECK (print_count >= 0),
    created_at                 TEXT NOT NULL,
    UNIQUE (store_id, folio)
);

INSERT INTO sales_v4 (
    id, store_id, shift_id, folio, client_operation_id, user_id, payment_method_code,
    subtotal, discount_amount, tax_rate, tax_amount, total, amount_received, change_amount,
    payment_breakdown_json, status, notes, transfer_verification_json,
    voided_at, voided_by, void_reason, void_operation_id,
    refund_issued, refund_method, refund_amount, refund_shift_id, print_count, created_at
)
SELECT
    id, COALESCE(store_id, 'main_store'), shift_id, folio, client_operation_id, user_id, payment_method_code,
    subtotal, 0, 0, 0, total, amount_received, change_amount,
    NULL, status, notes, transfer_verification_json,
    voided_at, voided_by, void_reason, void_operation_id,
    COALESCE(refund_issued, 0), refund_method, COALESCE(refund_amount, 0), refund_shift_id, 0, created_at
FROM sales;

DROP TABLE sales;
ALTER TABLE sales_v4 RENAME TO sales;

CREATE INDEX IF NOT EXISTS idx_sales_store ON sales(store_id);
CREATE INDEX IF NOT EXISTS idx_sales_created_at ON sales(created_at);
CREATE INDEX IF NOT EXISTS idx_sales_user ON sales(user_id);
CREATE INDEX IF NOT EXISTS idx_sales_payment ON sales(payment_method_code);
CREATE INDEX IF NOT EXISTS idx_sales_shift ON sales(shift_id);
CREATE INDEX IF NOT EXISTS idx_sales_refund_shift ON sales(refund_shift_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_store_client_op
    ON sales(store_id, client_operation_id) WHERE client_operation_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_void_op
    ON sales(store_id, void_operation_id) WHERE void_operation_id IS NOT NULL;

-- 7. Ampliar inventory_movements para devoluciones parciales ('ENTRADA_DEVOLUCION')
CREATE TABLE inventory_movements_v4 (
    id              TEXT PRIMARY KEY,
    store_id        TEXT NOT NULL DEFAULT 'main_store' REFERENCES stores(id) ON DELETE CASCADE,
    product_id      TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    lot_id          TEXT REFERENCES lots(id) ON DELETE SET NULL,
    movement_type   TEXT NOT NULL CHECK (movement_type IN ('ENTRADA_LOTE', 'SALIDA_VENTA', 'ENTRADA_ANULACION', 'ENTRADA_DEVOLUCION', 'ENTRADA_AJUSTE', 'SALIDA_MERMA', 'AJUSTE_DIRECTO')),
    quantity        REAL NOT NULL,
    previous_stock  REAL NOT NULL CHECK (previous_stock >= 0),
    new_stock       REAL NOT NULL CHECK (new_stock >= 0),
    unit_cost       REAL NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
    reason          TEXT NOT NULL,
    reference_id    TEXT,
    user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at      TEXT NOT NULL
);

INSERT INTO inventory_movements_v4 (
    id, store_id, product_id, lot_id, movement_type, quantity,
    previous_stock, new_stock, unit_cost, reason, reference_id, user_id, created_at
)
SELECT
    id, COALESCE(store_id, 'main_store'), product_id, lot_id, movement_type, quantity,
    previous_stock, new_stock, unit_cost, reason, reference_id, user_id, created_at
FROM inventory_movements;

DROP TABLE inventory_movements;
ALTER TABLE inventory_movements_v4 RENAME TO inventory_movements;

CREATE INDEX IF NOT EXISTS idx_movements_store ON inventory_movements(store_id);
CREATE INDEX IF NOT EXISTS idx_movements_product ON inventory_movements(product_id);
CREATE INDEX IF NOT EXISTS idx_movements_lot ON inventory_movements(lot_id);
CREATE INDEX IF NOT EXISTS idx_movements_created ON inventory_movements(created_at);

-- 8. Snapshot inmutable de cierre de turno en cash_shifts
ALTER TABLE cash_shifts ADD COLUMN closed_snapshot_json TEXT;

-- 9. Tabla de devoluciones parciales auditable
CREATE TABLE IF NOT EXISTS sale_returns (
    id            TEXT PRIMARY KEY,
    store_id      TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    sale_id       TEXT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
    shift_id      TEXT REFERENCES cash_shifts(id) ON DELETE SET NULL,
    user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    reason        TEXT NOT NULL,
    refund_method TEXT NOT NULL,
    refund_amount REAL NOT NULL CHECK (refund_amount >= 0),
    items_json    TEXT NOT NULL,
    created_at    TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sale_returns_store ON sale_returns(store_id);
CREATE INDEX IF NOT EXISTS idx_sale_returns_sale ON sale_returns(sale_id);

-- 10. Tabla de reseñas privadas autenticadas por negocio
CREATE TABLE IF NOT EXISTS reviews (
    id          TEXT PRIMARY KEY,
    store_id    TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    author_name TEXT NOT NULL,
    author_role TEXT NOT NULL,
    rating      INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
    category    TEXT NOT NULL,
    comment     TEXT NOT NULL,
    created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reviews_store ON reviews(store_id);
