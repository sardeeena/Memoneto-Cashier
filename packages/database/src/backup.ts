import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { resolveDbPath, closeDatabase } from './sqlite';

export interface BackupMetadata {
  id: string;
  filePath: string;
  sha256Checksum: string;
  sizeBytes: number;
  encrypted: boolean;
  integrityVerified: boolean;
  createdAt: string;
}

export function resolveBackupDir(customDir?: string): string {
  const envDir = process.env.MOMENTO_BACKUP_DIR?.trim();
  const validEnvDir =
    envDir && !/^\d+$/.test(envDir) && (envDir.includes('/') || envDir.includes('\\') || envDir.length >= 3)
      ? envDir
      : undefined;
  const configured = customDir || validEnvDir || './data/backups';
  return path.isAbsolute(configured)
    ? configured
    : path.resolve(process.cwd(), configured);
}

function deriveEncryptionKey(secret?: string): Buffer | null {
  const key = secret ?? process.env.MOMENTO_BACKUP_ENCRYPTION_KEY;
  if (!key || key.trim().length === 0) return null;
  return crypto.createHash('sha256').update(key).digest();
}

export async function createDatabaseBackup(options: {
  db: DatabaseSync;
  organizationId: string;
  branchId: string;
  backupType: 'manual' | 'snapshot' | 'daily';
  backupDir?: string;
  encryptionSecret?: string;
}): Promise<BackupMetadata> {
  const dir = resolveBackupDir(options.backupDir);
  fs.mkdirSync(dir, { recursive: true });

  const id = crypto.randomUUID();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const rawBackupPath = path.join(dir, `momento-${options.backupType}-${stamp}-${id.slice(0, 8)}.sqlite`);

  await backup(options.db, rawBackupPath);

  // Verify integrity of the backup SQLite database before finalizing
  const verifyDb = new DatabaseSync(rawBackupPath);
  const integrityRow = verifyDb.prepare('PRAGMA integrity_check;').get() as { integrity_check: string };
  verifyDb.close();
  const integrityVerified = integrityRow?.integrity_check === 'ok';
  if (!integrityVerified) {
    throw new Error(`Backup integrity check failed: ${JSON.stringify(integrityRow)}`);
  }

  let finalPath = rawBackupPath;
  let encrypted = false;
  const encKey = deriveEncryptionKey(options.encryptionSecret);
  if (encKey) {
    const plaintext = fs.readFileSync(rawBackupPath);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', encKey, iv);
    const encryptedData = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();
    const envelope = Buffer.concat([iv, authTag, encryptedData]);
    finalPath = `${rawBackupPath}.enc`;
    fs.writeFileSync(finalPath, envelope);
    fs.unlinkSync(rawBackupPath);
    encrypted = true;
  }

  const fileBytes = fs.readFileSync(finalPath);
  const sha256Checksum = crypto.createHash('sha256').update(fileBytes).digest('hex');
  const createdAt = new Date().toISOString();

  options.db
    .prepare(
      `INSERT INTO backup_records (id, organization_id, branch_id, backup_type, file_path, sha256_checksum, size_bytes, encrypted, cloud_synced, integrity_verified, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
    )
    .run(
      id,
      options.organizationId,
      options.branchId,
      options.backupType,
      finalPath,
      sha256Checksum,
      fileBytes.length,
      encrypted ? 1 : 0,
      integrityVerified ? 1 : 0,
      createdAt
    );

  return {
    id,
    filePath: finalPath,
    sha256Checksum,
    sizeBytes: fileBytes.length,
    encrypted,
    integrityVerified,
    createdAt,
  };
}

export function verifyAndRestoreBackup(options: {
  backupFilePath: string;
  expectedSha256?: string;
  targetDbPath?: string;
  encryptionSecret?: string;
}): { restoredTo: string; integrityOk: boolean } {
  const resolvedBackup = path.resolve(options.backupFilePath);
  if (!fs.existsSync(resolvedBackup)) {
    throw new Error('Backup file does not exist');
  }

  const rawBytes = fs.readFileSync(resolvedBackup);
  if (options.expectedSha256) {
    const actualSha = crypto.createHash('sha256').update(rawBytes).digest('hex');
    if (actualSha !== options.expectedSha256) {
      throw new Error('Backup checksum mismatch — file may be corrupted or tampered');
    }
  }

  let sqliteBuffer = rawBytes;
  if (resolvedBackup.endsWith('.enc')) {
    const encKey = deriveEncryptionKey(options.encryptionSecret);
    if (!encKey) {
      throw new Error('Encrypted backup requires MOMENTO_BACKUP_ENCRYPTION_KEY to restore');
    }
    const iv = rawBytes.subarray(0, 12);
    const authTag = rawBytes.subarray(12, 28);
    const ciphertext = rawBytes.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', encKey, iv);
    decipher.setAuthTag(authTag);
    sqliteBuffer = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  }

  const targetPath = resolveDbPath(options.targetDbPath);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.restore-verify-${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, sqliteBuffer);

  const checkDb = new DatabaseSync(tempPath);
  const integrityRow = checkDb.prepare('PRAGMA integrity_check;').get() as { integrity_check: string };
  checkDb.close();
  if (integrityRow?.integrity_check !== 'ok') {
    fs.unlinkSync(tempPath);
    throw new Error(`Restored database failed SQLite integrity check: ${JSON.stringify(integrityRow)}`);
  }

  closeDatabase(options.targetDbPath);
  fs.renameSync(tempPath, targetPath);
  return { restoredTo: targetPath, integrityOk: true };
}

export function pruneExpiredBackups(
  db: DatabaseSync,
  branchId: string,
  retentionDays: number
): { removedCount: number } {
  const cutoffIso = new Date(Date.now() - Math.max(1, retentionDays) * 86400_000).toISOString();
  const expired = db
    .prepare(
      `SELECT id, file_path FROM backup_records
       WHERE branch_id = ? AND created_at < ?
       ORDER BY created_at ASC`
    )
    .all(branchId, cutoffIso) as Array<{ id: string; file_path: string }>;

  let removedCount = 0;
  for (const rec of expired) {
    try {
      if (fs.existsSync(rec.file_path)) {
        fs.unlinkSync(rec.file_path);
      }
      db.prepare('DELETE FROM backup_records WHERE id = ?').run(rec.id);
      removedCount += 1;
    } catch {
      // Keep record if file deletion fails
    }
  }
  return { removedCount };
}

export function rotateBackupEncryptionKey(options: {
  db: DatabaseSync;
  backupId: string;
  oldSecret: string;
  newSecret: string;
}): { backupId: string; filePath: string; sha256Checksum: string } {
  const rec = options.db
    .prepare('SELECT id, file_path, sha256_checksum, encrypted FROM backup_records WHERE id = ?')
    .get(options.backupId) as
    | { id: string; file_path: string; sha256_checksum: string; encrypted: number }
    | undefined;

  if (!rec) throw new Error('Backup record not found');
  if (!fs.existsSync(rec.file_path)) throw new Error('Backup file missing on disk');

  const rawBytes = fs.readFileSync(rec.file_path);
  const actualSha = crypto.createHash('sha256').update(rawBytes).digest('hex');
  if (actualSha !== rec.sha256_checksum) {
    throw new Error('Cannot rotate key: backup checksum mismatch');
  }

  let sqliteBuffer = rawBytes;
  if (rec.encrypted === 1 || rec.file_path.endsWith('.enc')) {
    const oldKey = deriveEncryptionKey(options.oldSecret);
    if (!oldKey) throw new Error('Old encryption secret is required');
    const iv = rawBytes.subarray(0, 12);
    const authTag = rawBytes.subarray(12, 28);
    const ciphertext = rawBytes.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', oldKey, iv);
    decipher.setAuthTag(authTag);
    sqliteBuffer = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  }

  const newKey = deriveEncryptionKey(options.newSecret);
  if (!newKey) throw new Error('New encryption secret cannot be empty');

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', newKey, iv);
  const encryptedData = Buffer.concat([cipher.update(sqliteBuffer), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const envelope = Buffer.concat([iv, authTag, encryptedData]);

  const targetPath = rec.file_path.endsWith('.enc') ? rec.file_path : `${rec.file_path}.enc`;
  fs.writeFileSync(targetPath, envelope);
  if (targetPath !== rec.file_path && fs.existsSync(rec.file_path)) {
    fs.unlinkSync(rec.file_path);
  }

  const newSha = crypto.createHash('sha256').update(envelope).digest('hex');
  options.db
    .prepare('UPDATE backup_records SET file_path = ?, sha256_checksum = ?, size_bytes = ?, encrypted = 1 WHERE id = ?')
    .run(targetPath, newSha, envelope.length, rec.id);

  return { backupId: rec.id, filePath: targetPath, sha256Checksum: newSha };
}

export async function uploadEncryptedBackupToSupabase(options: {
  db: DatabaseSync;
  backupId: string;
}): Promise<{ uploaded: boolean; reason?: string }> {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    return { uploaded: false, reason: 'SUPABASE_NOT_CONFIGURED' };
  }

  const rec = options.db
    .prepare('SELECT id, organization_id, branch_id, file_path, sha256_checksum, size_bytes, encrypted, created_at FROM backup_records WHERE id = ?')
    .get(options.backupId) as
    | {
        id: string;
        organization_id: string;
        branch_id: string;
        file_path: string;
        sha256_checksum: string;
        size_bytes: number;
        encrypted: number;
        created_at: string;
      }
    | undefined;

  if (!rec) throw new Error('Backup record not found');
  if (rec.encrypted !== 1) {
    throw new Error('Only encrypted backups may be uploaded to cloud storage');
  }

  const { createClient } = await import('@supabase/supabase-js');
  const supabase = createClient(url, key, { auth: { persistSession: false } });

  const fileBuf = fs.readFileSync(rec.file_path);
  const objectKey = `${rec.organization_id}/${rec.branch_id}/${path.basename(rec.file_path)}`;
  const { error: uploadErr } = await supabase.storage
    .from('momento-backups')
    .upload(objectKey, fileBuf, { contentType: 'application/octet-stream', upsert: true });

  if (uploadErr) {
    return { uploaded: false, reason: uploadErr.message };
  }

  await supabase.from('cloud_backup_manifests').upsert({
    id: rec.id,
    organization_id: rec.organization_id,
    branch_id: rec.branch_id,
    backup_type: 'encrypted_snapshot',
    sha256_checksum: rec.sha256_checksum,
    size_bytes: rec.size_bytes,
    encrypted: true,
    storage_object_path: objectKey,
    created_at: rec.created_at,
  });

  options.db.prepare('UPDATE backup_records SET cloud_synced = 1 WHERE id = ?').run(rec.id);
  return { uploaded: true };
}
