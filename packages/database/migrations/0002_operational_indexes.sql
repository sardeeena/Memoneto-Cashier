-- MOMENTO Migration 0002: Operational & Reporting Indexes + Default Roles/Permissions

CREATE INDEX IF NOT EXISTS idx_orders_branch_created ON orders(branch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(branch_id, status);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id);
CREATE INDEX IF NOT EXISTS idx_payments_session ON payments(cash_session_id);
CREATE INDEX IF NOT EXISTS idx_refunds_order ON refunds(order_id);
CREATE INDEX IF NOT EXISTS idx_tickets_branch_status ON preparation_tickets(branch_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_stock_movements_ing ON stock_movements(ingredient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox_events(status, next_retry_at, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_branch_created ON audit_events(branch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_print_jobs_target ON print_jobs(target_id, created_at DESC);

INSERT OR IGNORE INTO roles (code, name_en, name_ar) VALUES
  ('owner', 'Owner', 'المالك'),
  ('administrator', 'Administrator', 'مدير النظام'),
  ('manager', 'Branch Manager', 'مدير الفرع'),
  ('cashier', 'Cashier', 'كاشير'),
  ('barista', 'Barista', 'باريستا'),
  ('waiter', 'Waiter', 'مضيف صالة'),
  ('kitchen', 'Kitchen Staff', 'طاقم المطبخ'),
  ('storekeeper', 'Storekeeper', 'أمين المخزن');

INSERT OR IGNORE INTO permissions (code, description) VALUES
  ('pos:order', 'Create and manage POS orders'),
  ('pos:discount', 'Apply order or line discounts'),
  ('pos:void', 'Void active or held orders'),
  ('pos:refund', 'Issue customer refunds'),
  ('pos:partial_payment', 'Accept partial or split payments'),
  ('tables:manage', 'Manage floor tables, transfers, and merges'),
  ('kds:operate', 'Operate kitchen and barista preparation tickets'),
  ('cash:shift', 'Open and close cash register shifts'),
  ('cash:movement', 'Record cash additions, withdrawals, and expenses'),
  ('cash:shift_override', 'Approve shift closing variances'),
  ('inventory:view', 'View ingredients and stock levels'),
  ('inventory:adjust', 'Record wastage, damage, counts, and adjustments'),
  ('purchasing:manage', 'Manage suppliers, purchase invoices, and stock receiving'),
  ('staff:manage', 'Manage staff profiles, schedules, attendance, and salaries'),
  ('customers:manage', 'Manage customer profiles'),
  ('loyalty:redeem', 'Authorize loyalty point redemptions'),
  ('reports:operational', 'View operational shift and kitchen reports'),
  ('reports:owner_financial', 'View owner-only profit, valuation, and financial reports'),
  ('admin:settings', 'Configure branch, tax, and printer settings'),
  ('admin:backups', 'Create, verify, and restore backups'),
  ('admin:sync', 'Monitor and manage offline synchronization queue');
