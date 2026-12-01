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
  const status =
    msg === 'UNAUTHORIZED' || msg === 'INVALID_CREDENTIALS'
      ? 401
      : msg === 'FORBIDDEN' ||
        msg === 'DEVICE_NOT_APPROVED' ||
        msg === 'DEVICE_REVOKED' ||
        msg === 'FORBIDDEN_CROSS_BRANCH' ||
        msg === 'CANNOT_MODIFY_OWNER_ACCOUNT'
      ? 403
      : msg === 'SYSTEM_ALREADY_INITIALIZED'
      ? 409
      : msg === 'PIN_LOGIN_LOCKED' || msg === 'ACCOUNT_LOCKED'
      ? 429
      : 400;
  return NextResponse.json({ error: msg }, { status });
}
