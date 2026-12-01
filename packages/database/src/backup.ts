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
  const configured = customDir || process.env.MOMENTO_BACKUP_DIR || './data/backups';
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
