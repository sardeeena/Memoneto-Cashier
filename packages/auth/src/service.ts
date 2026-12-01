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

interface DeviceRow {
  id: string;
  organization_id: string;
  branch_id: string;
  name: string;
  device_type: string;
  device_token_hash: string;
  is_approved: number;
  approved_by_employee_id: string | null;
  approved_at: string | null;
  ip_address: string;
  registered_at: string;
  last_seen_at: string;
  is_active: number;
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
  try {
    return withTransaction(db, () => {
      const guardRow = db.prepare('SELECT id FROM setup_guard WHERE id = 1').get() as { id: number } | undefined;
      const existing = db.prepare('SELECT COUNT(*) as cnt FROM organizations').get() as { cnt: number };
      if (guardRow || existing.cnt > 0) {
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

      // Singleton schema lock: guarantees no concurrent process/request can claim a second Owner
      db.prepare(`INSERT INTO setup_guard (id, organization_id, claimed_at) VALUES (1, ?, ?)`).run(orgId, now);

      db.prepare(
        `INSERT INTO branches (id, organization_id, name, default_language, receipt_header_en, receipt_header_ar, created_at, updated_at)
         VALUES (?, ?, ?, 'en', ?, ?, ?, ?)`
      ).run(branchId, orgId, input.branchName, input.organizationName, input.organizationName, now, now);

      db.prepare(
        `INSERT OR IGNORE INTO devices (id, organization_id, branch_id, name, device_type, is_approved, approved_by_employee_id, approved_at, ip_address, registered_at, last_seen_at, is_active)
         VALUES (?, ?, ?, 'Primary POS Terminal', 'pos_desktop', 1, NULL, ?, '127.0.0.1', ?, ?, 1)`
      ).run(deviceId, orgId, branchId, now, now, now);

      const permissions = ROLE_DEFAULT_PERMISSIONS.owner;
      const passwordHash = hashSecret(input.password);
      const pinHash = hashSecret(input.pin);

      db.prepare(
        `INSERT INTO employees (id, organization_id, branch_id, username, full_name, role_code, password_hash, pin_hash, permissions_json, base_salary_piastres, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'owner', ?, ?, ?, 0, 1, ?, ?)`
      ).run(
        employeeId,
        orgId,
        branchId,
        input.username,
        input.ownerFullName,
        passwordHash,
        pinHash,
        JSON.stringify(permissions),
        now,
        now
      );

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
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (
      msg.includes('SYSTEM_ALREADY_INITIALIZED') ||
      msg.includes('UNIQUE constraint failed: setup_guard') ||
      msg.includes('cannot start a transaction within a transaction')
    ) {
      throw new Error('SYSTEM_ALREADY_INITIALIZED');
    }
    throw err;
  }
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

export function registerLanDevice(
  db: SqliteDatabase,
  input: {
    deviceId: string;
    name: string;
    deviceType: 'pos_desktop' | 'pos_tablet' | 'kds_screen' | 'waiter_tablet' | 'manager_web';
    ipAddress?: string;
    branchId?: string;
    autoApprove?: boolean;
  }
): { deviceId: string; deviceToken: string; isApproved: boolean; branchId: string } {
  const branch = input.branchId
    ? (db.prepare('SELECT id, organization_id FROM branches WHERE id = ?').get(input.branchId) as
        | { id: string; organization_id: string }
        | undefined)
    : (db.prepare('SELECT id, organization_id FROM branches ORDER BY created_at ASC LIMIT 1').get() as
        | { id: string; organization_id: string }
        | undefined);

  if (!branch) {
    throw new Error('SYSTEM_NOT_INITIALIZED');
  }

  const now = new Date().toISOString();
  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const existing = db.prepare('SELECT * FROM devices WHERE id = ?').get(input.deviceId) as DeviceRow | undefined;

  if (existing) {
    if (existing.is_active === 0) {
      throw new Error('DEVICE_REVOKED');
    }
    db.prepare(
      `UPDATE devices SET name = ?, device_type = ?, device_token_hash = ?, ip_address = ?, last_seen_at = ? WHERE id = ?`
    ).run(input.name, input.deviceType, tokenHash, input.ipAddress ?? '', now, input.deviceId);
    return {
      deviceId: input.deviceId,
      deviceToken: rawToken,
      isApproved: existing.is_approved === 1,
      branchId: existing.branch_id,
    };
  }

  const approved = input.autoApprove ? 1 : 0;
  db.prepare(
    `INSERT INTO devices (id, organization_id, branch_id, name, device_type, device_token_hash, is_approved, approved_at, ip_address, registered_at, last_seen_at, is_active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
  ).run(
    input.deviceId,
    branch.organization_id,
    branch.id,
    input.name,
    input.deviceType,
    tokenHash,
    approved,
    approved ? now : null,
    input.ipAddress ?? '',
    now,
    now
  );

  recordAuditEvent(db, {
    organizationId: branch.organization_id,
    branchId: branch.id,
    employeeId: null,
    action: 'device.registered',
    entityType: 'device',
    entityId: input.deviceId,
    details: { name: input.name, deviceType: input.deviceType, autoApproved: approved === 1 },
    ipAddress: input.ipAddress,
  });

  return {
    deviceId: input.deviceId,
    deviceToken: rawToken,
    isApproved: approved === 1,
    branchId: branch.id,
  };
}

export function listBranchDevices(db: SqliteDatabase, branchId: string) {
  return db
    .prepare(
      `SELECT id, organization_id, branch_id, name, device_type, is_approved, approved_by_employee_id, approved_at, ip_address, registered_at, last_seen_at, is_active
       FROM devices WHERE branch_id = ? ORDER BY registered_at DESC, last_seen_at DESC`
    )
    .all(branchId);
}

export function approveLanDevice(db: SqliteDatabase, actor: AuthEmployee, deviceId: string) {
  const dev = db
    .prepare('SELECT id, branch_id FROM devices WHERE id = ? AND branch_id = ?')
    .get(deviceId, actor.branchId) as { id: string; branch_id: string } | undefined;
  if (!dev) throw new Error('Device not found in this branch');
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE devices SET is_approved = 1, is_active = 1, approved_by_employee_id = ?, approved_at = ? WHERE id = ?`
  ).run(actor.id, now, deviceId);

  recordAuditEvent(db, {
    organizationId: actor.organizationId,
    branchId: actor.branchId,
    employeeId: actor.id,
    action: 'device.approved',
    entityType: 'device',
    entityId: deviceId,
    details: {},
  });
  return listBranchDevices(db, actor.branchId);
}

export function revokeLanDevice(db: SqliteDatabase, actor: AuthEmployee, deviceId: string) {
  const dev = db
    .prepare('SELECT id, branch_id FROM devices WHERE id = ? AND branch_id = ?')
    .get(deviceId, actor.branchId) as { id: string; branch_id: string } | undefined;
  if (!dev) throw new Error('Device not found in this branch');
  const now = new Date().toISOString();
  db.prepare(`UPDATE devices SET is_approved = 0, is_active = 0 WHERE id = ?`).run(deviceId);
  db.prepare(`UPDATE sessions SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL`).run(now, deviceId);

  recordAuditEvent(db, {
    organizationId: actor.organizationId,
    branchId: actor.branchId,
    employeeId: actor.id,
    action: 'device.revoked',
    entityType: 'device',
    entityId: deviceId,
    details: {},
  });
  return listBranchDevices(db, actor.branchId);
}

export function validateDeviceAccess(
  db: SqliteDatabase,
  params: {
    deviceId: string;
    deviceToken?: string | null;
    isLoopback: boolean;
    requireApproval: boolean;
  }
): { allowed: boolean; reason?: string; branchId?: string } {
  const dev = db.prepare('SELECT * FROM devices WHERE id = ?').get(params.deviceId) as DeviceRow | undefined;

  if (dev && dev.is_active === 0) {
    return { allowed: false, reason: 'DEVICE_REVOKED' };
  }

  if (dev && dev.device_token_hash) {
    if (!params.deviceToken || hashSessionToken(params.deviceToken) !== dev.device_token_hash) {
      return { allowed: false, reason: 'INVALID_DEVICE_TOKEN' };
    }
  }

  if (params.requireApproval && !params.isLoopback) {
    if (!dev || dev.is_approved !== 1) {
      return { allowed: false, reason: 'DEVICE_NOT_APPROVED' };
    }
  }

  return { allowed: true, branchId: dev?.branch_id };
}

export function authenticateEmployee(
  db: SqliteDatabase,
  input:
    | { mode: 'password'; username: string; password: string; deviceId?: string; deviceToken?: string; ipAddress?: string; isLoopback?: boolean; requireApproval?: boolean }
    | { mode: 'pin'; pin: string; deviceId?: string; deviceToken?: string; ipAddress?: string; isLoopback?: boolean; requireApproval?: boolean }
): { token: string; employee: AuthEmployee } {
  const now = new Date();
  const nowIso = now.toISOString();
  const ipAddress = input.ipAddress || 'local';
  const isLoopback =
    input.isLoopback ??
    (ipAddress === 'local' || ipAddress === '127.0.0.1' || ipAddress === '::1' || ipAddress === '::ffff:127.0.0.1');
  const deviceId = input.deviceId || process.env.MOMENTO_DEVICE_ID || (isLoopback ? 'pos-cashier-01' : `lan-${ipAddress}`);
  const requireApproval = input.requireApproval ?? process.env.MOMENTO_REQUIRE_DEVICE_APPROVAL === 'true';

  const deviceCheck = validateDeviceAccess(db, {
    deviceId,
    deviceToken: input.deviceToken,
    isLoopback,
    requireApproval,
  });
  if (!deviceCheck.allowed) {
    throw new Error(deviceCheck.reason || 'DEVICE_NOT_AUTHORIZED');
  }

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
        ipAddress,
      });
      throw new Error('INVALID_CREDENTIALS');
    }
    matchedRow = row;
  } else {
    const scopeKey = `pin:${deviceId}:${ipAddress}`;
    const pinRl = db.prepare('SELECT * FROM pin_rate_limits WHERE scope_key = ?').get(scopeKey) as
      | { scope_key: string; failed_attempts: number; locked_until: string | null }
      | undefined;
    if (pinRl?.locked_until && new Date(pinRl.locked_until) > now) {
      throw new Error('PIN_LOGIN_LOCKED');
    }

    const activeRows = deviceCheck.branchId
      ? (db
          .prepare('SELECT * FROM employees WHERE is_active = 1 AND branch_id = ?')
          .all(deviceCheck.branchId) as EmployeeRow[])
      : (db.prepare('SELECT * FROM employees WHERE is_active = 1').all() as EmployeeRow[]);

    for (const row of activeRows) {
      if (row.locked_until && new Date(row.locked_until) > now) continue;
      if (verifySecret(input.pin, row.pin_hash)) {
        matchedRow = row;
        break;
      }
    }
    if (!matchedRow) {
      const nextAttempts = (pinRl?.failed_attempts || 0) + 1;
      const lockedUntil = nextAttempts >= 5 ? new Date(now.getTime() + 5 * 60_000).toISOString() : null;
      db.prepare(
        `INSERT INTO pin_rate_limits (scope_key, failed_attempts, locked_until, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(scope_key) DO UPDATE SET failed_attempts = excluded.failed_attempts, locked_until = excluded.locked_until, updated_at = excluded.updated_at`
      ).run(scopeKey, nextAttempts, lockedUntil, nowIso);

      const firstBranch = db.prepare('SELECT id, organization_id FROM branches LIMIT 1').get() as
        | { id: string; organization_id: string }
        | undefined;
      if (firstBranch) {
        recordAuditEvent(db, {
          organizationId: firstBranch.organization_id,
          branchId: deviceCheck.branchId || firstBranch.id,
          employeeId: null,
          action: 'auth.failed_pin',
          entityType: 'device',
          entityId: deviceId,
          details: { attempts: nextAttempts, locked: Boolean(lockedUntil) },
          ipAddress,
        });
      }
      throw new Error(lockedUntil ? 'PIN_LOGIN_LOCKED' : 'INVALID_CREDENTIALS');
    }

    db.prepare('DELETE FROM pin_rate_limits WHERE scope_key = ?').run(scopeKey);
  }

  db.prepare('UPDATE employees SET failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?').run(
    nowIso,
    matchedRow.id
  );

  const token = generateSessionToken();
  const expiresAt = new Date(now.getTime() + 12 * 3600 * 1000).toISOString();

  db.prepare(
    `INSERT OR IGNORE INTO devices (id, organization_id, branch_id, name, device_type, is_approved, approved_at, ip_address, registered_at, last_seen_at, is_active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
  ).run(
    deviceId,
    matchedRow.organization_id,
    matchedRow.branch_id,
    deviceId,
    isLoopback ? 'pos_desktop' : 'pos_client',
    isLoopback || !requireApproval ? 1 : 0,
    isLoopback || !requireApproval ? nowIso : null,
    ipAddress,
    nowIso,
    nowIso
  );

  db.prepare('UPDATE devices SET last_seen_at = ?, ip_address = ? WHERE id = ?').run(nowIso, ipAddress, deviceId);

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
    ipAddress,
  });

  return { token, employee: mapEmployee(matchedRow) };
}

export function verifySessionToken(
  db: SqliteDatabase,
  token: string | null | undefined,
  requireApproval = process.env.MOMENTO_REQUIRE_DEVICE_APPROVAL === 'true'
): AuthEmployee | null {
  if (!token) return null;
  const tokenHash = hashSessionToken(token);
  const nowIso = new Date().toISOString();
  const row = db
    .prepare(
      `SELECT e.*, d.is_approved as device_approved, d.ip_address as device_ip
       FROM sessions s
       JOIN employees e ON e.id = s.employee_id
       LEFT JOIN devices d ON d.id = s.device_id
       WHERE s.token_hash = ?
         AND s.revoked_at IS NULL
         AND s.expires_at > ?
         AND e.is_active = 1
         AND (d.id IS NULL OR d.is_active = 1)`
    )
    .get(tokenHash, nowIso) as (EmployeeRow & { device_approved?: number | null; device_ip?: string | null }) | undefined;

  if (!row) return null;
  if (requireApproval && row.device_approved !== 1) {
    const devIp = row.device_ip || '';
    const isLoopback = devIp === '' || devIp === 'local' || devIp === '127.0.0.1' || devIp === '::1';
    if (!isLoopback) {
      return null;
    }
  }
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
  requiredPermission: Permission,
  branchId?: string
): AuthEmployee {
  // Branch managers may only override within their own branch; owners/administrators may override org-wide
  const rows = branchId
    ? (db
        .prepare(
          `SELECT * FROM employees
           WHERE organization_id = ? AND is_active = 1
             AND (branch_id = ? OR role_code IN ('owner', 'administrator'))`
        )
        .all(organizationId, branchId) as EmployeeRow[])
    : (db
        .prepare('SELECT * FROM employees WHERE organization_id = ? AND is_active = 1')
        .all(organizationId) as EmployeeRow[]);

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

export function recoverOwnerCredentials(
  db: SqliteDatabase,
  input: {
    username: string;
    newPassword: string;
    newPin?: string;
    operatorLabel?: string;
  }
): { employeeId: string; username: string; sessionsRevoked: number } {
  return withTransaction(db, () => {
    const owner = db
      .prepare(`SELECT * FROM employees WHERE username = ? AND role_code = 'owner'`)
      .get(input.username) as EmployeeRow | undefined;

    if (!owner) {
      throw new Error('OWNER_ACCOUNT_NOT_FOUND');
    }
    if (input.newPassword.length < 8) {
      throw new Error('PASSWORD_TOO_SHORT');
    }
    if (input.newPin && !/^\d{4,6}$/.test(input.newPin)) {
      throw new Error('INVALID_PIN_FORMAT');
    }

    const now = new Date().toISOString();
    const passwordHash = hashSecret(input.newPassword);
    const pinHash = input.newPin ? hashSecret(input.newPin) : owner.pin_hash;

    db.prepare(
      `UPDATE employees
       SET password_hash = ?, pin_hash = ?, is_active = 1, failed_attempts = 0, locked_until = NULL, updated_at = ?
       WHERE id = ?`
    ).run(passwordHash, pinHash, now, owner.id);

    const revoked = db
      .prepare(`UPDATE sessions SET revoked_at = ? WHERE employee_id = ? AND revoked_at IS NULL`)
      .run(now, owner.id);

    recordAuditEvent(db, {
      organizationId: owner.organization_id,
      branchId: owner.branch_id,
      employeeId: owner.id,
      action: 'auth.owner_recovered_offline',
      entityType: 'employee',
      entityId: owner.id,
      details: { username: owner.username, operator: input.operatorLabel || 'local-cli', pinUpdated: Boolean(input.newPin) },
    });

    return {
      employeeId: owner.id,
      username: owner.username,
      sessionsRevoked: revoked.changes,
    };
  });
}
