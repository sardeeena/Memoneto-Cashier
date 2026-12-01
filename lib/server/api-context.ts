import { NextRequest, NextResponse } from 'next/server';
import { openDatabase, runMigrations, type SqliteDatabase } from '@momento/database';
import { verifySessionToken } from '@momento/auth';
import { hasPermission, type AuthEmployee, type Permission } from '@momento/domain';

let migrated = false;

export function getMomentoDb(): SqliteDatabase {
  const db = openDatabase();
  if (!migrated) {
    runMigrations(db);
    migrated = true;
  }
  return db;
}

export function requireApiAuth(
  req: NextRequest,
  permission?: Permission
): { db: SqliteDatabase; actor: AuthEmployee } {
  const db = getMomentoDb();
  const authHeader = req.headers.get('authorization');
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
  const actor = verifySessionToken(db, token);
  if (!actor) {
    throw new ApiHttpError(401, 'UNAUTHORIZED');
  }
  if (permission && !hasPermission(actor.permissions, permission)) {
    throw new ApiHttpError(403, 'FORBIDDEN');
  }
  return { db, actor };
}

export class ApiHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function handleApiError(err: unknown): NextResponse {
  if (err instanceof ApiHttpError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  const msg = err instanceof Error ? err.message : 'Unexpected server error';
  const status = msg === 'UNAUTHORIZED' ? 401 : msg === 'FORBIDDEN' ? 403 : 400;
  return NextResponse.json({ error: msg }, { status });
}
