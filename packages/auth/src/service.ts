import crypto from 'node:crypto';
import type { SqliteDatabase } from '@momento/database';
import { withTransaction } from '@momento/database';
import {
  ROLE_DEFAULT_PERMISSIONS,
  hasPermission,
  type AuthEmployee,
  type Permission,
  type RoleCode,
} from '@momento/domain';
import { generateSessionToken, hashSecret, hashSessionToken, verifySecret } from './crypto';

interface EmployeeRow {
  id: string;
  organization_id: string;
  branch_id: string;
  username: string;
  full_name: string;
  role_code: RoleCode;
  password_hash: string;
  pin_hash: string;
  permissions_json: string;
  is_active: number;
  failed_attempts: number;
  locked_until: string | null;
}

export function isSystemInitialized(db: SqliteDatabase): boolean {
  const row = db.prepare('SELECT COUNT(*) as cnt FROM organizations').get() as { cnt: number };
  return row.cnt > 0;
}

export function recordAuditEvent(
  db: SqliteDatabase,
  params: {
    organizationId: string;
    branchId: string;
    employeeId: string | null;
    authorizedByEmployeeId?: string | null;
    action: string;
    entityType: string;
    entityId: string;
    details: Record<string, unknown>;
    ipAddress?: string;
  }
): void {
  db.prepare(
    `INSERT INTO audit_events (id, organization_id, branch_id, employee_id, authorized_by_employee_id, action, entity_type, entity_id, details_json, ip_address, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    params.organizationId,
    params.branchId,
    params.employeeId,
    params.authorizedByEmployeeId ?? null,
    params.action,
    params.entityType,
    params.entityId,
    JSON.stringify(params.details),
    params.ipAddress ?? '',
    new Date().toISOString()
  );
}

export function bootstrapOwnerAccount(
  db: SqliteDatabase,
  input: {
    organizationName: string;
    branchName: string;
    ownerFullName: string;
    username: string;
    password: string;
    pin: string;
  }
): { organizationId: string; branchId: string; employee: AuthEmployee; token: string } {
  return withTransaction(db, () => {
    const existing = db.prepare('SELECT COUNT(*) as cnt FROM organizations').get() as { cnt: number };
    if (existing.cnt > 0) {
      throw new Error('SYSTEM_ALREADY_INITIALIZED');
    }

    const now = new Date().toISOString();
    const orgId = crypto.randomUUID();
    const branchId = crypto.randomUUID();
    const employeeId = crypto.randomUUID();
    const deviceId = process.env.MOMENTO_DEVICE_ID || 'pos-cashier-01';

    db.prepare(
      `INSERT INTO organizations (id, name, currency, timezone, created_at) VALUES (?, ?, 'EGP', 'Africa/Cairo', ?)`
    ).run(orgId, input.organizationName, now);

    db.prepare(
      `INSERT INTO branches (id, organization_id, name, default_language, receipt_header_en, receipt_header_ar, created_at, updated_at)
       VALUES (?, ?, ?, 'en', ?, ?, ?, ?)`
    ).run(branchId, orgId, input.branchName, input.organizationName, input.organizationName, now, now);

    db.prepare(
      `INSERT OR IGNORE INTO devices (id, organization_id, branch_id, name, device_type, last_seen_at, is_active)
       VALUES (?, ?, ?, 'Primary POS Terminal', 'pos_desktop', ?, 1)`
    ).run(deviceId, orgId, branchId, now);

    const permissions = ROLE_DEFAULT_PERMISSIONS.owner;
    const passwordHash = hashSecret(input.password);
    const pinHash = hashSecret(input.pin);

    db.prepare(
      `INSERT INTO employees (id, organization_id, branch_id, username, full_name, role_code, password_hash, pin_hash, permissions_json, base_salary_piastres, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'owner', ?, ?, ?, 0, 1, ?, ?)`
    ).run(employeeId, orgId, branchId, input.username, input.ownerFullName, passwordHash, pinHash, JSON.stringify(permissions), now, now);

    const token = generateSessionToken();
    const expiresAt = new Date(Date.now() + 12 * 3600 * 1000).toISOString();
    db.prepare(
      `INSERT INTO sessions (id, organization_id, branch_id, employee_id, device_id, token_hash, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(crypto.randomUUID(), orgId, branchId, employeeId, deviceId, hashSessionToken(token), now, expiresAt);

    recordAuditEvent(db, {
      organizationId: orgId,
      branchId,
      employeeId,
      action: 'system.owner_claimed',
      entityType: 'employee',
      entityId: employeeId,
      details: { username: input.username, organizationName: input.organizationName, branchName: input.branchName },
    });

    return {
      organizationId: orgId,
      branchId,
      token,
      employee: {
        id: employeeId,
        organizationId: orgId,
        branchId,
        username: input.username,
        fullName: input.ownerFullName,
        role: 'owner',
        permissions,
        isActive: true,
      },
    };
  });
}

function mapEmployee(row: EmployeeRow): AuthEmployee {
  return {
    id: row.id,
    organizationId: row.organization_id,
    branchId: row.branch_id,
    username: row.username,
    fullName: row.full_name,
    role: row.role_code,
    permissions: JSON.parse(row.permissions_json) as string[],
    isActive: row.is_active === 1,
  };
}

export function authenticateEmployee(
  db: SqliteDatabase,
  input:
    | { mode: 'password'; username: string; password: string; deviceId?: string; ipAddress?: string }
    | { mode: 'pin'; pin: string; deviceId?: string; ipAddress?: string }
): { token: string; employee: AuthEmployee } {
  const now = new Date();
  const nowIso = now.toISOString();
  const deviceId = input.deviceId || process.env.MOMENTO_DEVICE_ID || 'web-client';

  let matchedRow: EmployeeRow | undefined;

  if (input.mode === 'password') {
    const row = db
      .prepare('SELECT * FROM employees WHERE username = ?')
      .get(input.username) as EmployeeRow | undefined;

    if (!row) {
      throw new Error('INVALID_CREDENTIALS');
    }
    if (row.is_active !== 1) {
      throw new Error('ACCOUNT_DISABLED');
    }
    if (row.locked_until && new Date(row.locked_until) > now) {
      throw new Error('ACCOUNT_LOCKED');
    }
    if (!verifySecret(input.password, row.password_hash)) {
      const nextAttempts = row.failed_attempts + 1;
      const lockedUntil = nextAttempts >= 5 ? new Date(now.getTime() + 5 * 60_000).toISOString() : null;
      db.prepare('UPDATE employees SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE id = ?').run(
        nextAttempts,
        lockedUntil,
        nowIso,
        row.id
      );
      recordAuditEvent(db, {
        organizationId: row.organization_id,
        branchId: row.branch_id,
        employeeId: row.id,
        action: 'auth.failed_password',
        entityType: 'employee',
        entityId: row.id,
        details: { attempts: nextAttempts },
        ipAddress: input.ipAddress,
      });
      throw new Error('INVALID_CREDENTIALS');
    }
    matchedRow = row;
  } else {
    const activeRows = db.prepare('SELECT * FROM employees WHERE is_active = 1').all() as EmployeeRow[];
    for (const row of activeRows) {
      if (row.locked_until && new Date(row.locked_until) > now) continue;
      if (verifySecret(input.pin, row.pin_hash)) {
        matchedRow = row;
        break;
      }
    }
    if (!matchedRow) {
      throw new Error('INVALID_CREDENTIALS');
    }
  }

  db.prepare('UPDATE employees SET failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?').run(
    nowIso,
    matchedRow.id
  );

  const token = generateSessionToken();
  const expiresAt = new Date(now.getTime() + 12 * 3600 * 1000).toISOString();

  db.prepare(
    `INSERT OR IGNORE INTO devices (id, organization_id, branch_id, name, device_type, last_seen_at, is_active)
     VALUES (?, ?, ?, ?, 'pos_client', ?, 1)`
  ).run(deviceId, matchedRow.organization_id, matchedRow.branch_id, deviceId, nowIso);

  db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(nowIso, deviceId);

  db.prepare(
    `INSERT INTO sessions (id, organization_id, branch_id, employee_id, device_id, token_hash, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    matchedRow.organization_id,
    matchedRow.branch_id,
    matchedRow.id,
    deviceId,
    hashSessionToken(token),
    nowIso,
    expiresAt
  );

  recordAuditEvent(db, {
    organizationId: matchedRow.organization_id,
    branchId: matchedRow.branch_id,
    employeeId: matchedRow.id,
    action: 'auth.login',
    entityType: 'session',
    entityId: deviceId,
    details: { mode: input.mode },
    ipAddress: input.ipAddress,
  });

  return { token, employee: mapEmployee(matchedRow) };
}

export function verifySessionToken(db: SqliteDatabase, token: string | null | undefined): AuthEmployee | null {
  if (!token) return null;
  const tokenHash = hashSessionToken(token);
  const nowIso = new Date().toISOString();

  const row = db
    .prepare(
      `SELECT e.* FROM sessions s
       JOIN employees e ON e.id = s.employee_id
       WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND e.is_active = 1`
    )
    .get(tokenHash, nowIso) as EmployeeRow | undefined;

  if (!row) return null;
  return mapEmployee(row);
}

export function revokeSessionToken(db: SqliteDatabase, token: string): void {
  const tokenHash = hashSessionToken(token);
  db.prepare('UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL').run(
    new Date().toISOString(),
    tokenHash
  );
}

export function verifyOverridePin(
  db: SqliteDatabase,
  organizationId: string,
  pin: string,
  requiredPermission: Permission
): AuthEmployee {
  const rows = db
    .prepare('SELECT * FROM employees WHERE organization_id = ? AND is_active = 1')
    .all(organizationId) as EmployeeRow[];

  for (const row of rows) {
    if (verifySecret(pin, row.pin_hash)) {
      const emp = mapEmployee(row);
      if (hasPermission(emp.permissions, requiredPermission)) {
        return emp;
      }
      throw new Error('OVERRIDE_INSUFFICIENT_PERMISSION');
    }
  }
  throw new Error('INVALID_OVERRIDE_PIN');
}
