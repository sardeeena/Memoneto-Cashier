# MOMENTO Architecture, Database, Backup & Recovery Manual

## 1. Offline-First Hybrid Architecture

- **Authoritative Local Store**: SQLite (`WAL` mode, `foreign_keys = ON`) hosted on the café cashier workstation via `apps/local-server` / Next.js API routes.
- **No Internet Dependency**: POS orders, payments, cash shifts, KDS tickets, inventory deductions, and purchasing operate completely offline over local Wi-Fi/LAN.
- **Atomic Outbox Sync**: Every operational write inserts an `outbox_events` row inside the exact same SQLite `BEGIN IMMEDIATE ... COMMIT` transaction. Retries use exponential backoff (`5s * 2^attempts`, max 1h), idempotency keys (`idempotency_key`), and dead-lettering (`dead_letter_events`).

## 2. Database Entity Overview (Mermaid)

```mermaid
erDiagram
  organizations ||--o{ branches : has
  branches ||--o{ employees : employs
  branches ||--o{ categories : organizes
  categories ||--o{ products : contains
  products ||--o{ product_variants : sizes
  products ||--o{ product_modifiers : addons
  branches ||--o{ cafe_tables : floor
  branches ||--o{ cash_sessions : shifts
  branches ||--o{ orders : records
  orders ||--o{ order_items : lines
  orders ||--o{ payments : settled_by
  orders ||--o{ refunds : reversed_by
  orders ||--o{ preparation_tickets : prepares
  branches ||--o{ ingredients : stocks
  products ||--o{ recipes : consumes
  recipes ||--o{ recipe_items : uses
  ingredients ||--o{ stock_movements : ledger
  branches ||--o{ suppliers : buys_from
  suppliers ||--o{ purchase_invoices : bills
  branches ||--o{ outbox_events : syncs
  branches ||--o{ backup_records : backs_up
```

## 3. Financial Integrity Rules

1. **Integer Minor Units**: All prices, taxes, discounts, shifts, and reports use integer `piastres` (`1 EGP = 100 piastres`).
2. **Immutable Ledger**: Completed orders, payments, and cash shifts are never deleted or silently edited; corrections use `void`, `refunds`, and `cash_movements` with manager PIN authorization and `audit_events`.
3. **Non-Blocking Printing**: Sales commit to SQLite before dispatching ESC/POS print jobs. Printer disconnections mark `print_jobs.status = 'failed'` without rolling back completed sales.

## 4. Backup, Restoration & Computer Failure Recovery

- **Hot SQLite Backups**: `createDatabaseBackup()` uses SQLite's online `backup()` API, runs `PRAGMA integrity_check`, computes `SHA-256`, and optionally encrypts with `AES-256-GCM` (`MOMENTO_BACKUP_ENCRYPTION_KEY`).
- **Off-Machine Rule**: Daily backups must be copied to an external USB drive or cloud storage (`cloud_encrypted_backups` in Supabase). Never rely solely on backups stored on the same disk as production SQLite.
- **Recovery Procedure**:
  1. On replacement Windows PC, install Node.js 22+ and MOMENTO.
  2. Copy the latest `.sqlite` or `.sqlite.enc` backup + `MOMENTO_BACKUP_ENCRYPTION_KEY`.
  3. Run `verifyAndRestoreBackup()` (or Admin -> Verify Restore) to verify `SHA-256` and `PRAGMA integrity_check` before swapping into `MOMENTO_DB_PATH`.
  4. Reconnect tablets/KDS browsers to the new workstation LAN IP.
