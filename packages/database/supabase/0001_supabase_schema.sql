-- MOMENTO Cloud PostgreSQL / Supabase Migration + Row Level Security (RLS)
-- Apply via Supabase CLI or SQL Editor for remote cloud synchronization & multi-branch isolation.

CREATE TABLE IF NOT EXISTS cloud_sync_events (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  organization_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL,
  ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cloud_sync_org_branch ON cloud_sync_events (organization_id, branch_id, occurred_at DESC);

CREATE TABLE IF NOT EXISTS cloud_encrypted_backups (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  sha256_checksum TEXT NOT NULL,
  size_bytes BIGINT NOT NULL,
  encrypted_payload_base64 TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE cloud_sync_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE cloud_encrypted_backups ENABLE ROW LEVEL SECURITY;

-- Restrict client-role direct mutations; service role / backend API mediates sync & backup writes.
CREATE POLICY "org_scoped_read_sync_events" ON cloud_sync_events
  FOR SELECT
  USING (
    auth.jwt() ->> 'organization_id' = organization_id
    AND (
      auth.jwt() ->> 'role' = 'owner'
      OR auth.jwt() ->> 'branch_id' = branch_id
    )
  );

CREATE POLICY "org_scoped_read_backups" ON cloud_encrypted_backups
  FOR SELECT
  USING (
    auth.jwt() ->> 'organization_id' = organization_id
    AND auth.jwt() ->> 'role' = 'owner'
  );
