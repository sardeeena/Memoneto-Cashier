import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import type { SqliteDatabase } from '@momento/database';
import type { OutboxEventRow } from './outbox';

export interface CloudSyncTransport {
  readonly isConfigured: boolean;
  pushBatch(events: OutboxEventRow[]): Promise<{
    acknowledgedKeys: string[];
    failed: Array<{ idempotencyKey: string; error: string; conflict?: boolean }>;
  }>;
}

export class SupabaseCloudSyncTransport implements CloudSyncTransport {
  private url: string;
  private serviceKey: string;

  constructor(url = process.env.SUPABASE_URL || '', serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '') {
    this.url = url.trim();
    this.serviceKey = serviceKey.trim();
  }

  get isConfigured(): boolean {
    return this.url.length > 0 && this.serviceKey.length > 0;
  }

  async pushBatch(events: OutboxEventRow[]) {
    if (!this.isConfigured) {
      return {
        acknowledgedKeys: [],
        failed: events.map((e) => ({
          idempotencyKey: e.idempotency_key,
          error: 'Cloud sync not configured (operating in local offline-first mode)',
        })),
      };
    }

    const client = createClient(this.url, this.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const acknowledgedKeys: string[] = [];
    const failed: Array<{ idempotencyKey: string; error: string; conflict?: boolean }> = [];

    const rows = events.map((e) => ({
      id: e.id,
      idempotency_key: e.idempotency_key,
      organization_id: e.organization_id,
      branch_id: e.branch_id,
      device_id: e.device_id,
      aggregate_type: e.aggregate_type,
      aggregate_id: e.aggregate_id,
      event_type: e.event_type,
      payload: JSON.parse(e.payload_json),
      occurred_at: e.created_at,
    }));

    const { error } = await client
      .from('cloud_sync_events')
      .upsert(rows, { onConflict: 'idempotency_key', ignoreDuplicates: true });

    if (error) {
      for (const e of events) {
        failed.push({ idempotencyKey: e.idempotency_key, error: error.message });
      }
    } else {
      for (const e of events) {
        acknowledgedKeys.push(e.idempotency_key);
      }
    }

    return { acknowledgedKeys, failed };
  }
}

export function computeBackoffSeconds(attempts: number): number {
  return Math.min(3600, Math.pow(2, Math.max(0, attempts)) * 5);
}

export async function processOutboxBatch(
  db: SqliteDatabase,
  transport: CloudSyncTransport,
  options: { branchId: string; maxAttempts?: number; batchSize?: number; forceAll?: boolean }
): Promise<{
  processed: number;
  synced: number;
  retried: number;
  deadLettered: number;
  offline: boolean;
}> {
  const maxAttempts = options.maxAttempts ?? 5;
  const batchSize = options.batchSize ?? 50;
  const nowIso = new Date().toISOString();

  if (!transport.isConfigured) {
    return { processed: 0, synced: 0, retried: 0, deadLettered: 0, offline: true };
  }

  const dueEvents = db
    .prepare(
      options.forceAll
        ? `SELECT * FROM outbox_events WHERE branch_id = ? AND status IN ('pending', 'failed') ORDER BY created_at ASC LIMIT ?`
        : `SELECT * FROM outbox_events WHERE branch_id = ? AND status IN ('pending', 'failed') AND (next_retry_at IS NULL OR next_retry_at <= ?) ORDER BY created_at ASC LIMIT ?`
    )
    .all(...(options.forceAll ? [options.branchId, batchSize] : [options.branchId, nowIso, batchSize])) as OutboxEventRow[];

  if (dueEvents.length === 0) {
    return { processed: 0, synced: 0, retried: 0, deadLettered: 0, offline: false };
  }

  const result = await transport.pushBatch(dueEvents);
  const ackSet = new Set(result.acknowledgedKeys);
  const failMap = new Map(result.failed.map((f) => [f.idempotencyKey, f]));

  let synced = 0;
  let retried = 0;
  let deadLettered = 0;

  for (const ev of dueEvents) {
    if (ackSet.has(ev.idempotency_key)) {
      db.prepare(`UPDATE outbox_events SET status = 'synced', synced_at = ?, last_error = '' WHERE id = ?`).run(
        new Date().toISOString(),
        ev.id
      );
      synced += 1;
      continue;
    }

    const failure = failMap.get(ev.idempotency_key);
    const errMsg = failure?.error || 'Unknown synchronization error';
    const nextAttempts = ev.attempts + 1;

    if (failure?.conflict || nextAttempts >= maxAttempts) {
      db.prepare(`UPDATE outbox_events SET status = 'dead_letter', attempts = ?, last_error = ? WHERE id = ?`).run(
        nextAttempts,
        errMsg,
        ev.id
      );
      db.prepare(
        `INSERT INTO dead_letter_events (id, outbox_event_id, idempotency_key, organization_id, branch_id, event_type, payload_json, error_message, failed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        ev.id,
        ev.idempotency_key,
        ev.organization_id,
        ev.branch_id,
        ev.event_type,
        ev.payload_json,
        errMsg,
        new Date().toISOString()
      );
      deadLettered += 1;
    } else {
      const delaySec = computeBackoffSeconds(nextAttempts);
      const nextRetry = new Date(Date.now() + delaySec * 1000).toISOString();
      db.prepare(
        `UPDATE outbox_events SET status = 'failed', attempts = ?, next_retry_at = ?, last_error = ? WHERE id = ?`
      ).run(nextAttempts, nextRetry, errMsg, ev.id);
      retried += 1;
    }
  }

  return {
    processed: dueEvents.length,
    synced,
    retried,
    deadLettered,
    offline: false,
  };
}

export function retryDeadLetterEvent(db: SqliteDatabase, branchId: string, deadLetterId: string): boolean {
  const dlq = db
    .prepare('SELECT * FROM dead_letter_events WHERE id = ? AND branch_id = ?')
    .get(deadLetterId, branchId) as { id: string; outbox_event_id: string } | undefined;

  if (!dlq) return false;
  db.prepare(
    `UPDATE outbox_events SET status = 'pending', attempts = 0, next_retry_at = NULL, last_error = '' WHERE id = ?`
  ).run(dlq.outbox_event_id);
  db.prepare('DELETE FROM dead_letter_events WHERE id = ?').run(dlq.id);
  return true;
}
