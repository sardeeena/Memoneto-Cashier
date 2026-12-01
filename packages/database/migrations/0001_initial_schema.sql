-- MOMENTO Migration 0001: Normalized Multi-Tenant Café POS & Management Schema
-- Currency: EGP stored strictly in integer minor units (piastres, 1 EGP = 100 piastres)
-- Timezone: Africa/Cairo configured at organization/branch level; timestamps stored in ISO-8601 UTC

CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'EGP',
  timezone TEXT NOT NULL DEFAULT 'Africa/Cairo',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS branches (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  name TEXT NOT NULL,
  default_language TEXT NOT NULL DEFAULT 'en',
  tax_bps INTEGER NOT NULL DEFAULT 0,
  tax_inclusive INTEGER NOT NULL DEFAULT 0,
  tax_label_en TEXT NOT NULL DEFAULT 'Tax',
  tax_label_ar TEXT NOT NULL DEFAULT 'الضريبة',
  service_charge_bps INTEGER NOT NULL DEFAULT 0,
  allow_partial_payments INTEGER NOT NULL DEFAULT 1,
  receipt_width_mm INTEGER NOT NULL DEFAULT 80,
  receipt_header_en TEXT NOT NULL DEFAULT 'MOMENTO CAFÉ',
  receipt_header_ar TEXT NOT NULL DEFAULT 'مومينتو كافيه',
  receipt_footer_en TEXT NOT NULL DEFAULT 'Thank you for visiting',
  receipt_footer_ar TEXT NOT NULL DEFAULT 'شكراً لزيارتكم',
  printer_mode TEXT NOT NULL DEFAULT 'simulator',
  printer_target TEXT NOT NULL DEFAULT 'SIM-80MM',
  egypt_ereceipt_enabled INTEGER NOT NULL DEFAULT 0,
  loyalty_piastres_per_point INTEGER NOT NULL DEFAULT 1000,
  loyalty_point_value_piastres INTEGER NOT NULL DEFAULT 50,
  backup_retention_days INTEGER NOT NULL DEFAULT 30,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS roles (
  code TEXT PRIMARY KEY,
  name_en TEXT NOT NULL,
  name_ar TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS permissions (
  code TEXT PRIMARY KEY,
  description TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS employees (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  username TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role_code TEXT NOT NULL REFERENCES roles(code),
  password_hash TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  permissions_json TEXT NOT NULL,
  base_salary_piastres INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(organization_id, username)
);

CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  name TEXT NOT NULL,
  device_type TEXT NOT NULL DEFAULT 'pos_desktop',
  last_seen_at TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  employee_id TEXT NOT NULL REFERENCES employees(id),
  device_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  name_en TEXT NOT NULL,
  name_ar TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  category_id TEXT NOT NULL REFERENCES categories(id),
  sku TEXT NOT NULL,
  name_en TEXT NOT NULL,
  name_ar TEXT NOT NULL,
  description_en TEXT NOT NULL DEFAULT '',
  description_ar TEXT NOT NULL DEFAULT '',
  base_price_piastres INTEGER NOT NULL,
  station TEXT NOT NULL DEFAULT 'barista',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(branch_id, sku)
);

CREATE TABLE IF NOT EXISTS product_variants (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  name_en TEXT NOT NULL,
  name_ar TEXT NOT NULL,
  price_delta_piastres INTEGER NOT NULL DEFAULT 0,
  is_default INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS product_modifiers (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  name_en TEXT NOT NULL,
  name_ar TEXT NOT NULL,
  price_piastres INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS cafe_tables (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  name TEXT NOT NULL,
  zone TEXT NOT NULL DEFAULT 'Main Hall',
  capacity INTEGER NOT NULL DEFAULT 4,
  status TEXT NOT NULL DEFAULT 'available',
  assigned_waiter_id TEXT REFERENCES employees(id),
  active_order_id TEXT,
  merged_into_table_id TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  preferences TEXT NOT NULL DEFAULT '',
  loyalty_points INTEGER NOT NULL DEFAULT 0,
  total_spent_piastres INTEGER NOT NULL DEFAULT 0,
  visit_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(organization_id, phone)
);

CREATE TABLE IF NOT EXISTS cash_sessions (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  opened_by_employee_id TEXT NOT NULL REFERENCES employees(id),
  closed_by_employee_id TEXT REFERENCES employees(id),
  status TEXT NOT NULL DEFAULT 'open',
  opening_balance_piastres INTEGER NOT NULL,
  expected_balance_piastres INTEGER NOT NULL DEFAULT 0,
  actual_balance_piastres INTEGER,
  variance_piastres INTEGER,
  variance_reason TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  opened_at TEXT NOT NULL,
  closed_at TEXT
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  order_number TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  order_type TEXT NOT NULL,
  status TEXT NOT NULL,
  table_id TEXT REFERENCES cafe_tables(id),
  customer_id TEXT REFERENCES customers(id),
  cash_session_id TEXT REFERENCES cash_sessions(id),
  created_by_employee_id TEXT NOT NULL REFERENCES employees(id),
  notes TEXT NOT NULL DEFAULT '',
  discount_type TEXT NOT NULL DEFAULT 'none',
  discount_value INTEGER NOT NULL DEFAULT 0,
  subtotal_piastres INTEGER NOT NULL,
  discount_piastres INTEGER NOT NULL,
  service_charge_piastres INTEGER NOT NULL,
  tax_piastres INTEGER NOT NULL,
  total_piastres INTEGER NOT NULL,
  paid_piastres INTEGER NOT NULL DEFAULT 0,
  refunded_piastres INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS order_items (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  variant_id TEXT REFERENCES product_variants(id),
  product_name_en_snapshot TEXT NOT NULL,
  product_name_ar_snapshot TEXT NOT NULL,
  variant_name_en_snapshot TEXT NOT NULL DEFAULT '',
  variant_name_ar_snapshot TEXT NOT NULL DEFAULT '',
  modifiers_json TEXT NOT NULL DEFAULT '[]',
  unit_price_piastres INTEGER NOT NULL,
  variant_delta_piastres INTEGER NOT NULL DEFAULT 0,
  modifiers_total_piastres INTEGER NOT NULL DEFAULT 0,
  line_discount_piastres INTEGER NOT NULL DEFAULT 0,
  quantity INTEGER NOT NULL,
  line_total_piastres INTEGER NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  station TEXT NOT NULL DEFAULT 'barista',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS order_status_history (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  from_status TEXT,
  to_status TEXT NOT NULL,
  changed_by_employee_id TEXT NOT NULL REFERENCES employees(id),
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  cash_session_id TEXT REFERENCES cash_sessions(id),
  employee_id TEXT NOT NULL REFERENCES employees(id),
  idempotency_key TEXT NOT NULL,
  method TEXT NOT NULL,
  amount_piastres INTEGER NOT NULL,
  tendered_piastres INTEGER NOT NULL DEFAULT 0,
  change_piastres INTEGER NOT NULL DEFAULT 0,
  reference TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE(order_id, idempotency_key, method, amount_piastres)
);

CREATE TABLE IF NOT EXISTS refunds (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  cash_session_id TEXT REFERENCES cash_sessions(id),
  processed_by_employee_id TEXT NOT NULL REFERENCES employees(id),
  authorized_by_employee_id TEXT NOT NULL REFERENCES employees(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  method TEXT NOT NULL,
  amount_piastres INTEGER NOT NULL,
  reason TEXT NOT NULL,
  restore_stock INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS preparation_tickets (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  order_number TEXT NOT NULL,
  station TEXT NOT NULL DEFAULT 'barista',
  status TEXT NOT NULL DEFAULT 'new',
  items_json TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  table_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  started_at TEXT,
  ready_at TEXT,
  delivered_at TEXT
);

CREATE TABLE IF NOT EXISTS ingredients (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  name_en TEXT NOT NULL,
  name_ar TEXT NOT NULL,
  unit TEXT NOT NULL,
  theoretical_qty REAL NOT NULL DEFAULT 0,
  physical_qty REAL NOT NULL DEFAULT 0,
  minimum_level_qty REAL NOT NULL DEFAULT 0,
  cost_per_unit_piastres INTEGER NOT NULL DEFAULT 0,
  location TEXT NOT NULL DEFAULT 'main_store',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS recipes (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  variant_id TEXT REFERENCES product_variants(id),
  updated_at TEXT NOT NULL,
  UNIQUE(product_id, variant_id)
);

CREATE TABLE IF NOT EXISTS recipe_items (
  id TEXT PRIMARY KEY,
  recipe_id TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
  ingredient_id TEXT NOT NULL REFERENCES ingredients(id),
  quantity REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS stock_batches (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  ingredient_id TEXT NOT NULL REFERENCES ingredients(id),
  batch_code TEXT NOT NULL,
  quantity_remaining REAL NOT NULL,
  unit_cost_piastres INTEGER NOT NULL,
  expires_at TEXT,
  location TEXT NOT NULL DEFAULT 'main_store',
  received_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  ingredient_id TEXT NOT NULL REFERENCES ingredients(id),
  movement_type TEXT NOT NULL,
  quantity_delta REAL NOT NULL,
  unit_cost_piastres INTEGER NOT NULL DEFAULT 0,
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  location TEXT NOT NULL DEFAULT 'main_store',
  employee_id TEXT REFERENCES employees(id),
  authorized_by_employee_id TEXT REFERENCES employees(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stock_counts (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  counted_by_employee_id TEXT NOT NULL REFERENCES employees(id),
  authorized_by_employee_id TEXT REFERENCES employees(id),
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stock_count_lines (
  id TEXT PRIMARY KEY,
  stock_count_id TEXT NOT NULL REFERENCES stock_counts(id),
  ingredient_id TEXT NOT NULL REFERENCES ingredients(id),
  theoretical_qty REAL NOT NULL,
  counted_qty REAL NOT NULL,
  variance_qty REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS suppliers (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  balance_due_piastres INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  supplier_id TEXT NOT NULL REFERENCES suppliers(id),
  po_number TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  total_piastres INTEGER NOT NULL DEFAULT 0,
  created_by_employee_id TEXT NOT NULL REFERENCES employees(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS purchase_invoices (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  supplier_id TEXT NOT NULL REFERENCES suppliers(id),
  invoice_number TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  total_piastres INTEGER NOT NULL,
  paid_piastres INTEGER NOT NULL DEFAULT 0,
  stock_received INTEGER NOT NULL DEFAULT 0,
  stock_received_at TEXT,
  notes TEXT NOT NULL DEFAULT '',
  created_by_employee_id TEXT NOT NULL REFERENCES employees(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS purchase_invoice_items (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES purchase_invoices(id),
  ingredient_id TEXT NOT NULL REFERENCES ingredients(id),
  quantity REAL NOT NULL,
  unit_cost_piastres INTEGER NOT NULL,
  line_total_piastres INTEGER NOT NULL,
  batch_code TEXT NOT NULL DEFAULT '',
  expires_at TEXT
);

CREATE TABLE IF NOT EXISTS supplier_payments (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  supplier_id TEXT NOT NULL REFERENCES suppliers(id),
  invoice_id TEXT NOT NULL REFERENCES purchase_invoices(id),
  amount_piastres INTEGER NOT NULL,
  method TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  employee_id TEXT NOT NULL REFERENCES employees(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cash_movements (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  cash_session_id TEXT NOT NULL REFERENCES cash_sessions(id),
  type TEXT NOT NULL,
  amount_piastres INTEGER NOT NULL,
  category TEXT NOT NULL,
  reason TEXT NOT NULL,
  employee_id TEXT NOT NULL REFERENCES employees(id),
  authorized_by_employee_id TEXT REFERENCES employees(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS expenses (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  cash_session_id TEXT REFERENCES cash_sessions(id),
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  amount_piastres INTEGER NOT NULL,
  employee_id TEXT NOT NULL REFERENCES employees(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attendance_records (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  employee_id TEXT NOT NULL REFERENCES employees(id),
  clock_in_at TEXT NOT NULL,
  clock_out_at TEXT,
  overtime_minutes INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS schedules (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  employee_id TEXT NOT NULL REFERENCES employees(id),
  shift_date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS salary_records (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  employee_id TEXT NOT NULL REFERENCES employees(id),
  period_label TEXT NOT NULL,
  base_piastres INTEGER NOT NULL,
  overtime_piastres INTEGER NOT NULL DEFAULT 0,
  tips_piastres INTEGER NOT NULL DEFAULT 0,
  deductions_piastres INTEGER NOT NULL DEFAULT 0,
  net_piastres INTEGER NOT NULL,
  paid_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tip_records (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  employee_id TEXT REFERENCES employees(id),
  order_id TEXT REFERENCES orders(id),
  amount_piastres INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loyalty_transactions (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  order_id TEXT REFERENCES orders(id),
  points_delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  authorized_by_employee_id TEXT REFERENCES employees(id),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  employee_id TEXT REFERENCES employees(id),
  authorized_by_employee_id TEXT REFERENCES employees(id),
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  details_json TEXT NOT NULL,
  ip_address TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS outbox_events (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  device_id TEXT NOT NULL,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  synced_at TEXT
);

CREATE TABLE IF NOT EXISTS dead_letter_events (
  id TEXT PRIMARY KEY,
  outbox_event_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  error_message TEXT NOT NULL,
  failed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS print_jobs (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  job_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  is_reprint INTEGER NOT NULL DEFAULT 0,
  width_mm INTEGER NOT NULL DEFAULT 80,
  status TEXT NOT NULL DEFAULT 'queued',
  adapter_used TEXT NOT NULL,
  hardware_verified INTEGER NOT NULL DEFAULT 0,
  payload_text TEXT NOT NULL,
  escpos_base64 TEXT NOT NULL,
  manual_confirmed INTEGER NOT NULL DEFAULT 0,
  error_message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  printed_at TEXT
);

CREATE TABLE IF NOT EXISTS backup_records (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  branch_id TEXT NOT NULL REFERENCES branches(id),
  backup_type TEXT NOT NULL,
  file_path TEXT NOT NULL,
  sha256_checksum TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  encrypted INTEGER NOT NULL DEFAULT 0,
  cloud_synced INTEGER NOT NULL DEFAULT 0,
  integrity_verified INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
