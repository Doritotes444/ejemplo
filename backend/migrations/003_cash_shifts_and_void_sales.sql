-- =============================================================================
-- Migración 003: Arqueo y Turnos de Caja (cash_shifts), Egresos (cash_expenses),
--                Anulación Atómica de Ventas, Devoluciones y Método Bancolombia
-- Motor: SQLite 3 (Strict Foreign Keys, Transacciones ACID, WAL)
-- =============================================================================

PRAGMA foreign_keys = ON;

-- 1. Ampliar payment_methods para incluir 'bancolombia' sin perder las ventas existentes
-- En SQLite recreamos payment_methods desactivando temporalmente foreign_keys en el bloque
PRAGMA foreign_keys = OFF;

CREATE TABLE IF NOT EXISTS payment_methods_new (
    code          TEXT PRIMARY KEY CHECK (code IN ('efectivo', 'nequi', 'bancolombia', 'daviplata')),
    name          TEXT NOT NULL UNIQUE,
    requires_cash INTEGER NOT NULL DEFAULT 0 CHECK (requires_cash IN (0, 1)),
    is_active     INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))
);

INSERT OR IGNORE INTO payment_methods_new (code, name, requires_cash, is_active)
SELECT code, name, requires_cash, is_active FROM payment_methods;

INSERT OR IGNORE INTO payment_methods_new (code, name, requires_cash, is_active) VALUES
    ('efectivo',    'Efectivo',    1, 1),
    ('nequi',       'Nequi',       0, 1),
    ('bancolombia', 'Bancolombia', 0, 1),
    ('daviplata',   'Daviplata',   0, 1);

DROP TABLE payment_methods;
ALTER TABLE payment_methods_new RENAME TO payment_methods;

-- 2. Ampliar inventory_movements para incluir 'ENTRADA_ANULACION'
CREATE TABLE IF NOT EXISTS inventory_movements_new (
    id              TEXT PRIMARY KEY,
    store_id        TEXT REFERENCES stores(id) ON DELETE CASCADE,
    product_id      TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    lot_id          TEXT REFERENCES lots(id) ON DELETE SET NULL,
    movement_type   TEXT NOT NULL CHECK (movement_type IN ('ENTRADA_LOTE', 'SALIDA_VENTA', 'ENTRADA_ANULACION', 'ENTRADA_AJUSTE', 'SALIDA_MERMA', 'AJUSTE_DIRECTO')),
    quantity        REAL NOT NULL,
    previous_stock  REAL NOT NULL CHECK (previous_stock >= 0),
    new_stock       REAL NOT NULL CHECK (new_stock >= 0),
    unit_cost       REAL NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
    reason          TEXT NOT NULL,
    reference_id    TEXT,
    user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at      TEXT NOT NULL
);

INSERT INTO inventory_movements_new (
    id, store_id, product_id, lot_id, movement_type, quantity,
    previous_stock, new_stock, unit_cost, reason, reference_id, user_id, created_at
)
SELECT
    id, COALESCE(store_id, 'main_store'), product_id, lot_id, movement_type, quantity,
    previous_stock, new_stock, unit_cost, reason, reference_id, user_id, created_at
FROM inventory_movements;

DROP TABLE inventory_movements;
ALTER TABLE inventory_movements_new RENAME TO inventory_movements;

CREATE INDEX IF NOT EXISTS idx_movements_store ON inventory_movements(store_id);
CREATE INDEX IF NOT EXISTS idx_movements_product ON inventory_movements(product_id);
CREATE INDEX IF NOT EXISTS idx_movements_lot ON inventory_movements(lot_id);
CREATE INDEX IF NOT EXISTS idx_movements_created ON inventory_movements(created_at);

PRAGMA foreign_keys = ON;

-- 3. Tabla de Turnos y Arqueos de Caja (cash_shifts)
CREATE TABLE IF NOT EXISTS cash_shifts (
    id                  TEXT PRIMARY KEY,
    store_id            TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    opened_by           TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    closed_by           TEXT REFERENCES users(id) ON DELETE RESTRICT,
    opened_at           TEXT NOT NULL,
    closed_at           TEXT,
    opening_cash        REAL NOT NULL DEFAULT 0 CHECK (opening_cash >= 0),
    cash_sales_total    REAL NOT NULL DEFAULT 0 CHECK (cash_sales_total >= 0),
    transfer_sales_total REAL NOT NULL DEFAULT 0 CHECK (transfer_sales_total >= 0),
    cash_expenses_total REAL NOT NULL DEFAULT 0 CHECK (cash_expenses_total >= 0),
    cash_refunds_total  REAL NOT NULL DEFAULT 0 CHECK (cash_refunds_total >= 0),
    expected_cash       REAL NOT NULL DEFAULT 0,
    counted_cash        REAL CHECK (counted_cash IS NULL OR counted_cash >= 0),
    difference_cash     REAL,
    difference_status   TEXT CHECK (difference_status IS NULL OR difference_status IN ('CUADRADO', 'SOBRANTE', 'FALTANTE')),
    status              TEXT NOT NULL DEFAULT 'ABIERTO' CHECK (status IN ('ABIERTO', 'CERRADO')),
    notes               TEXT,
    closing_notes       TEXT
);

CREATE INDEX IF NOT EXISTS idx_cash_shifts_store ON cash_shifts(store_id);
CREATE INDEX IF NOT EXISTS idx_cash_shifts_status ON cash_shifts(store_id, status);
-- Garantizar a nivel de base de datos que solo exista UN turno ABIERTO por tienda (evita aperturas duplicadas concurrentes)
CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_open_shift_per_store ON cash_shifts(store_id) WHERE status = 'ABIERTO';

-- 4. Tabla de Egresos Menores en Efectivo (cash_expenses)
CREATE TABLE IF NOT EXISTS cash_expenses (
    id          TEXT PRIMARY KEY,
    store_id    TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    shift_id    TEXT NOT NULL REFERENCES cash_shifts(id) ON DELETE CASCADE,
    amount      REAL NOT NULL CHECK (amount > 0),
    reason      TEXT NOT NULL,
    category    TEXT NOT NULL DEFAULT 'GENERAL',
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cash_expenses_shift ON cash_expenses(shift_id);
CREATE INDEX IF NOT EXISTS idx_cash_expenses_store ON cash_expenses(store_id);

-- 5. Tabla de Ajustes Posteriores a Turnos Cerrados (post_closure_adjustments)
-- Cuando se anula una venta con devolución de dinero de un turno que YA fue cerrado,
-- el arqueo histórico del turno cerrado se conserva intacto y se registra aquí con trazabilidad completa.
CREATE TABLE IF NOT EXISTS post_closure_adjustments (
    id                  TEXT PRIMARY KEY,
    store_id            TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    original_shift_id   TEXT REFERENCES cash_shifts(id) ON DELETE SET NULL,
    active_shift_id     TEXT REFERENCES cash_shifts(id) ON DELETE SET NULL,
    sale_id             TEXT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
    refund_amount       REAL NOT NULL CHECK (refund_amount >= 0),
    refund_method       TEXT NOT NULL,
    reason              TEXT NOT NULL,
    user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at          TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_post_closure_store ON post_closure_adjustments(store_id);
CREATE INDEX IF NOT EXISTS idx_post_closure_shift ON post_closure_adjustments(original_shift_id);

-- 6. Columnas de turno, verificación de transferencia y anulación en sales
ALTER TABLE sales ADD COLUMN shift_id TEXT REFERENCES cash_shifts(id) ON DELETE SET NULL;
ALTER TABLE sales ADD COLUMN transfer_verification_json TEXT;
ALTER TABLE sales ADD COLUMN voided_at TEXT;
ALTER TABLE sales ADD COLUMN voided_by TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE sales ADD COLUMN void_reason TEXT;
ALTER TABLE sales ADD COLUMN void_operation_id TEXT;
ALTER TABLE sales ADD COLUMN refund_issued INTEGER NOT NULL DEFAULT 0 CHECK (refund_issued IN (0, 1));
ALTER TABLE sales ADD COLUMN refund_method TEXT;
ALTER TABLE sales ADD COLUMN refund_amount REAL NOT NULL DEFAULT 0 CHECK (refund_amount >= 0);
ALTER TABLE sales ADD COLUMN refund_shift_id TEXT REFERENCES cash_shifts(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_sales_shift ON sales(shift_id);
CREATE INDEX IF NOT EXISTS idx_sales_refund_shift ON sales(refund_shift_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_void_op ON sales(store_id, void_operation_id) WHERE void_operation_id IS NOT NULL;
