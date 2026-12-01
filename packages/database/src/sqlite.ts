import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type SqliteDatabase = DatabaseSync;

const dbCache = new Map<string, DatabaseSync>();

export function resolveDbPath(customPath?: string): string {
  const envPath = process.env.MOMENTO_DB_PATH?.trim();
  const validEnvPath =
    envPath &&
    (envPath.includes('/') || envPath.includes('\\') || /\.(sqlite|sqlite3|db)$/i.test(envPath))
      ? envPath
      : undefined;
  const configured = customPath || validEnvPath || './data/momento.sqlite';
  return path.isAbsolute(configured)
    ? configured
    : path.resolve(process.cwd(), configured);
}

export function openDatabase(customPath?: string): DatabaseSync {
  const dbPath = customPath === ':memory:' ? ':memory:' : resolveDbPath(customPath);
  if (dbPath !== ':memory:' && dbCache.has(dbPath)) {
    return dbCache.get(dbPath)!;
  }

  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA synchronous = NORMAL;');

  if (dbPath !== ':memory:') {
    dbCache.set(dbPath, db);
  }
  return db;
}

export function closeDatabase(customPath?: string): void {
  const dbPath = customPath === ':memory:' ? ':memory:' : resolveDbPath(customPath);
  const existing = dbCache.get(dbPath);
  if (existing) {
    existing.close();
    dbCache.delete(dbPath);
  }
}

export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback errors if connection already rolled back
    }
    throw err;
  }
}
