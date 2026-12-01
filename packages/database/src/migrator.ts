import fs from 'node:fs';
import path from 'node:path';
import type { SqliteDatabase } from './sqlite';

export interface MigrationResult {
  applied: string[];
  alreadyApplied: string[];
}

export function getMigrationsDir(): string {
  return path.resolve(process.cwd(), 'packages/database/migrations');
}

export function runMigrations(db: SqliteDatabase, migrationsDir = getMigrationsDir()): MigrationResult {
  db.exec(`
    CREATE TABLE IF NOT EXISTS _schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const existingRows = db.prepare('SELECT version FROM _schema_migrations').all() as Array<{ version: string }>;
  const appliedSet = new Set(existingRows.map((r) => r.version));

  const applied: string[] = [];
  const alreadyApplied: string[] = [];

  for (const file of files) {
    if (appliedSet.has(file)) {
      alreadyApplied.push(file);
      continue;
    }
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec(sql);
      db.prepare('INSERT INTO _schema_migrations (version, applied_at) VALUES (?, ?)').run(
        file,
        new Date().toISOString()
      );
      db.exec('COMMIT;');
      applied.push(file);
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  }

  return { applied, alreadyApplied };
}
