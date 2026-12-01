import { createClient } from '@supabase/supabase-js';

export interface CloudSyncIngestEvent {
  id: string;
  idempotency_key: string;
  organization_id: string;
  branch_id: string;
  device_id: string;
  aggregate_type: string;
  aggregate_id: string;
  event_type: string;
  payload: Record<string, unknown>;
  occurred_at: string;
}

export async function ingestSyncEventsToSupabase(events: CloudSyncIngestEvent[]) {
  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required on cloud-api');
  }

  const client = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { error } = await client
    .from('cloud_sync_events')
    .upsert(events, { onConflict: 'idempotency_key', ignoreDuplicates: true });

  if (error) throw new Error(error.message);
  return { ingested: events.length };
}
