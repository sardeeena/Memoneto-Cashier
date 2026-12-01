import crypto from 'node:crypto';
import type { SqliteDatabase } from '@momento/database';

export interface OutboxEventInput {
  idempotencyKey: string;
  organizationId: string;
  branchId: string;
  deviceId?: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: Record<string, unknown>;
}

export interface OutboxEventRow {
  id: string;
  idempotency_key: string;
  organization_id: string;
  branch_id: string;
  device_id: string;
  aggregate_type: string;
  aggregate_id: string;
  event_type: string;
  payload_json: string;
  status: 'pending' | 'synced' | 'failed' | 'dead_letter';
  attempts: number;
  next_retry_at: string | null;
  last_error: string;
  created_at: string;
  synced_at: string | null;
}

export function enqueueOutboxEvent(db: SqliteDatabase, input: OutboxEventInput): string {
  const id = crypto.randomUUID();
  const deviceId = input.deviceId || process.env.MOMENTO_DEVICE_ID || 'pos-cashier-01';
  const now = new Date().toISOString();

  db.prepare(
    `INSERT OR IGNORE INTO outbox_events (
      id, idempotency_key, organization_id, branch_id, device_id,
      aggregate_type, aggregate_id, event_type, payload_json, status, attempts, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?)`
  ).run(
    id,
    input.idempotencyKey,
    input.organizationId,
    input.branchId,
    deviceId,
    input.aggregateType,
    input.aggregateId,
    input.eventType,
    JSON.stringify(input.payload),
    now
  );

  return id;
}

export function getSyncSummary(db: SqliteDatabase, branchId: string) {
  const counts = db
    .prepare(
      `SELECT status, COUNT(*) as cnt FROM outbox_events WHERE branch_id = ? GROUP BY status`
    )
    .all(branchId) as Array<{ status: string; cnt: number }>;

  const map: Record<string, number> = { pending: 0, synced: 0, failed: 0, dead_letter: 0 };
  for (const row of counts) {
    map[row.status] = row.cnt;
  }

  const dlqCount = (
    db.prepare('SELECT COUNT(*) as cnt FROM dead_letter_events WHERE branch_id = ?').get(branchId) as { cnt: number }
  ).cnt;

  const recentEvents = db
    .prepare(
      `SELECT id, idempotency_key, event_type, aggregate_type, aggregate_id, status, attempts, last_error, created_at, synced_at
       FROM outbox_events WHERE branch_id = ? ORDER BY created_at DESC LIMIT 30`
    )
    .all(branchId);

  const deadLetters = db
    .prepare(
      `SELECT id, outbox_event_id, idempotency_key, event_type, error_message, failed_at
       FROM dead_letter_events WHERE branch_id = ? ORDER BY failed_at DESC LIMIT 20`
    )
    .all(branchId);

  const lastSyncRow = db
    .prepare(
      `SELECT MAX(synced_at) as last_synced_at FROM outbox_events WHERE branch_id = ? AND status = 'synced'`
    )
    .get(branchId) as { last_synced_at: string | null } | undefined;

  const oldestPendingRow = db
    .prepare(
      `SELECT MIN(created_at) as oldest_pending_at FROM outbox_events WHERE branch_id = ? AND status IN ('pending', 'failed')`
    )
    .get(branchId) as { oldest_pending_at: string | null } | undefined;

  const lastSuccessfulSyncAt = lastSyncRow?.last_synced_at || null;
  const oldestPendingMs = oldestPendingRow?.oldest_pending_at
    ? new Date(oldestPendingRow.oldest_pending_at).getTime()
    : null;
  const isStale =
    oldestPendingMs !== null && Date.now() - oldestPendingMs > 15 * 60_000;

  return {
    cloudConfigured: Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY),
    counts: map,
    deadLetterCount: dlqCount,
    lastSuccessfulSyncAt,
    isStale,
    recentEvents,
    deadLetters,
  };
}
