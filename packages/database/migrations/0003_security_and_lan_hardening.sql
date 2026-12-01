-- MOMENTO Migration 0003: Security, LAN Device Authorization, Immutability & Operations Hardening

-- 1. Atomic singleton setup guard (ensures concurrent setup requests cannot create multiple organizations)
CREATE TABLE IF NOT EXISTS setup_guard (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  claimed_at TEXT NOT NULL
);

INSERT OR IGNORE INTO setup_guard (id, organization_id, claimed_at)
SELECT 1, id, created_at FROM organizations ORDER BY created_at ASC LIMIT 1;

-- 2. Device registration, approval, and credential hardening
ALTER TABLE devices ADD COLUMN device_token_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE devices ADD COLUMN is_approved INTEGER NOT NULL DEFAULT 0;
ALTER TABLE devices ADD COLUMN approved_by_employee_id TEXT REFERENCES employees(id);
ALTER TABLE devices ADD COLUMN approved_at TEXT;
ALTER TABLE devices ADD COLUMN ip_address TEXT NOT NULL DEFAULT '';
ALTER TABLE devices ADD COLUMN registered_at TEXT NOT NULL DEFAULT '';

-- Existing primary POS devices registered before migration remain approved
UPDATE devices
SET is_approved = 1,
    registered_at = CASE WHEN registered_at = '' THEN last_seen_at ELSE registered_at END,
    approved_at = CASE WHEN approved_at IS NULL THEN last_seen_at ELSE approved_at END
WHERE is_active = 1 AND is_approved = 0;

-- 3. Per-device / IP PIN brute-force rate-limit persistence
CREATE TABLE IF NOT EXISTS pin_rate_limits (
  scope_key TEXT PRIMARY KEY,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  updated_at TEXT NOT NULL
);

-- 4. Supplier returns & purchase order line items
CREATE TABLE IF NOT EXISTS purchase_order_items (
  id TEXT PRIMARY KEY,
  purchase_order_id TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  ingredient_id TEXT NOT NULL REFERENCES ingredients(id),
  quantity REAL NOT NULL,
  unit_cost_piastres INTEGER NOT NULL,
  line_total_piastres INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS supplier_returns (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  supplier_id TEXT NOT NULL REFERENCES suppliers(id),
  invoice_id TEXT REFERENCES purchase_invoices(id),
  total_credit_piastres INTEGER NOT NULL,
  reason TEXT NOT NULL,
  employee_id TEXT NOT NULL REFERENCES employees(id),
  authorized_by_employee_id TEXT REFERENCES employees(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS supplier_return_items (
  id TEXT PRIMARY KEY,
  return_id TEXT NOT NULL REFERENCES supplier_returns(id) ON DELETE CASCADE,
  ingredient_id TEXT NOT NULL REFERENCES ingredients(id),
  quantity REAL NOT NULL,
  unit_cost_piastres INTEGER NOT NULL,
  line_total_piastres INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_devices_branch_approved ON devices(branch_id, is_approved, is_active);
CREATE INDEX IF NOT EXISTS idx_supplier_returns_branch ON supplier_returns(branch_id, created_at DESC);

-- 5. Immutability triggers for append-only audit and financial/stock ledgers
CREATE TRIGGER IF NOT EXISTS trg_audit_events_no_update
BEFORE UPDATE ON audit_events
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE_AUDIT_RECORD');
END;

CREATE TRIGGER IF NOT EXISTS trg_audit_events_no_delete
BEFORE DELETE ON audit_events
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE_AUDIT_RECORD');
END;

CREATE TRIGGER IF NOT EXISTS trg_order_status_history_no_update
BEFORE UPDATE ON order_status_history
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE_ORDER_HISTORY');
END;

CREATE TRIGGER IF NOT EXISTS trg_order_status_history_no_delete
BEFORE DELETE ON order_status_history
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE_ORDER_HISTORY');
END;

CREATE TRIGGER IF NOT EXISTS trg_stock_movements_no_update
BEFORE UPDATE ON stock_movements
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE_STOCK_MOVEMENT');
END;

CREATE TRIGGER IF NOT EXISTS trg_stock_movements_no_delete
BEFORE DELETE ON stock_movements
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE_STOCK_MOVEMENT');
END;

CREATE TRIGGER IF NOT EXISTS trg_payments_no_update
BEFORE UPDATE ON payments
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE_PAYMENT_RECORD');
END;

CREATE TRIGGER IF NOT EXISTS trg_payments_no_delete
BEFORE DELETE ON payments
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE_PAYMENT_RECORD');
END;

CREATE TRIGGER IF NOT EXISTS trg_refunds_no_update
BEFORE UPDATE ON refunds
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE_REFUND_RECORD');
END;

CREATE TRIGGER IF NOT EXISTS trg_refunds_no_delete
BEFORE DELETE ON refunds
BEGIN
  SELECT RAISE(ABORT, 'IMMUTABLE_REFUND_RECORD');
END;
