# MOMENTO — Café POS & Management System

MOMENTO is an offline-first, hybrid café Point-of-Sale and operations platform built for EGP integer minor-unit accounting (`piastres`), `Africa/Cairo` business time, and bilingual English (LTR) / Arabic (RTL) interfaces.

## Monorepo Architecture

- `app/` & `components/momento/` — Next.js 15 + React 19 + Tailwind v4 browser shell & API routes for cashier, tables, kitchen display (KDS), tablets, and owner reporting.
- `apps/local-server/` — Fastify + WebSocket (`ws`) LAN server hosting local SQLite persistence, print queue, and sync worker.
- `apps/desktop/` — Electron Windows desktop shell (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`).
- `apps/cloud-api/` — Supabase PostgreSQL synchronization ingestion handler.
- `packages/domain/` — Integer piastres arithmetic, `Africa/Cairo` time formatting, RBAC roles/permissions, and EN/AR dictionaries.
- `packages/validation/` — Zod request/command validation schemas.
- `packages/database/` — `node:sqlite` WAL manager, versioned SQL migrations (`migrations/`), Supabase RLS SQL (`supabase/`), hot backup & SHA-256/AES-256-GCM restoration engine, and optional development seed (`dev-seed.ts`).
- `packages/auth/` — `scrypt` password/PIN hashing, rate limiting, Bearer sessions, manager PIN override verification, and audit logging.
- `packages/printing/` — 58mm/80mm ESC/POS template & binary payload builder, non-blocking SQLite print queue, `SimulatorPrinterAdapter`, and `WindowsUsbEscPosAdapter`.
- `packages/sync/` — Atomic SQLite outbox (`outbox_events`), exponential backoff retry, dead-letter queue (`dead_letter_events`), and `SupabaseCloudSyncTransport`.
- `packages/reporting/` — Integer-piastres financial reports and UTF-8 BOM Excel CSV exporter.

## Quick Start

1. Copy `.env.example` to `.env.local` (never commit secrets).
2. Install dependencies: `npm install`
3. Run SQLite migrations: `npm run migrate`
4. Start the web POS & API shell: `npm run dev` (http://localhost:3000)
5. Optional standalone LAN Fastify + WebSocket server: `npm run local-server`
6. Run full test suite: `npm test`

## Hardware & Regulatory Status

- **Thermal Printing**: Automated tests validate ESC/POS byte generation, 58mm/80mm formatting, reprint watermarks, and failed-print resilience via `SimulatorPrinterAdapter`. Real `WindowsUsbEscPosAdapter` compatibility MUST be validated on the physical Windows cashier PC and USB printer before production sign-off.
- **Egyptian Tax / e-Receipts**: Ordinary thermal POS receipts are explicitly labeled as internal POS receipts, not official Egyptian Tax Authority (ETA) e-Receipts. Tax/service-charge rates are configurable, and a separate integration boundary (`EGYPT_ERECEIPT_*`) is reserved for an approved ETA e-Receipt provider.
