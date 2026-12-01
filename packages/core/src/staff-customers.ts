import crypto from 'node:crypto';
import type { SqliteDatabase } from '@momento/database';
import { withTransaction } from '@momento/database';
import { ROLE_DEFAULT_PERMISSIONS, type AuthEmployee, type RoleCode } from '@momento/domain';
import { hashSecret, recordAuditEvent } from '@momento/auth';

export function listStaffAndCustomers(db: SqliteDatabase, organizationId: string, branchId: string) {
  const employees = db
    .prepare(
      `SELECT id, username, full_name, role_code, permissions_json, base_salary_piastres, is_active, created_at
       FROM employees WHERE organization_id = ? AND branch_id = ? ORDER BY full_name ASC`
    )
    .all(organizationId, branchId);

  const attendance = db
    .prepare(
      `SELECT a.*, e.full_name as employee_name
       FROM attendance_records a
       JOIN employees e ON e.id = a.employee_id
       WHERE a.branch_id = ?
       ORDER BY a.clock_in_at DESC LIMIT 40`
    )
    .all(branchId);

  const customers = db
    .prepare(
      `SELECT * FROM customers WHERE organization_id = ? AND branch_id = ? ORDER BY full_name ASC LIMIT 200`
    )
    .all(organizationId, branchId);

  return { employees, attendance, customers };
}

export function createEmployee(
  db: SqliteDatabase,
  actor: AuthEmployee,
  input: {
    fullName: string;
    username: string;
    password: string;
    pin: string;
    role: RoleCode;
    baseSalaryPiastres: number;
    permissions?: string[];
  }
) {
  return withTransaction(db, () => {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const perms = input.permissions && input.permissions.length > 0 ? input.permissions : ROLE_DEFAULT_PERMISSIONS[input.role];

    db.prepare(
      `INSERT INTO employees (id, organization_id, branch_id, username, full_name, role_code, password_hash, pin_hash, permissions_json, base_salary_piastres, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(
      id,
      actor.organizationId,
      actor.branchId,
      input.username,
      input.fullName,
      input.role,
      hashSecret(input.password),
      hashSecret(input.pin),
      JSON.stringify(perms),
      input.baseSalaryPiastres,
      now,
      now
    );

    recordAuditEvent(db, {
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      employeeId: actor.id,
      action: 'staff.created',
      entityType: 'employee',
      entityId: id,
      details: { username: input.username, role: input.role },
    });

    return listStaffAndCustomers(db, actor.organizationId, actor.branchId);
  });
}

export function toggleEmployeeActive(
  db: SqliteDatabase,
  actor: AuthEmployee,
  employeeId: string,
  isActive: boolean
) {
  return withTransaction(db, () => {
    if (employeeId === actor.id && !isActive) {
      throw new Error('Cannot disable your own active owner/admin account');
    }

    const target = db
      .prepare('SELECT id, branch_id, role_code FROM employees WHERE id = ? AND organization_id = ?')
      .get(employeeId, actor.organizationId) as
      | { id: string; branch_id: string; role_code: string }
      | undefined;

    if (!target) {
      throw new Error('Employee not found');
    }
    if (actor.role !== 'owner' && actor.role !== 'administrator' && target.branch_id !== actor.branchId) {
      throw new Error('FORBIDDEN_CROSS_BRANCH');
    }
    if (target.role_code === 'owner' && actor.role !== 'owner') {
      throw new Error('CANNOT_MODIFY_OWNER_ACCOUNT');
    }

    const now = new Date().toISOString();
    db.prepare('UPDATE employees SET is_active = ?, updated_at = ? WHERE id = ? AND organization_id = ?').run(
      isActive ? 1 : 0,
      now,
      employeeId,
      actor.organizationId
    );
    if (!isActive) {
      // Immediately revoke all active sessions for disabled employee
      db.prepare('UPDATE sessions SET revoked_at = ? WHERE employee_id = ? AND revoked_at IS NULL').run(
        now,
        employeeId
      );
    }
    recordAuditEvent(db, {
      organizationId: actor.organizationId,
      branchId: target.branch_id,
      employeeId: actor.id,
      action: isActive ? 'staff.enabled' : 'staff.disabled',
      entityType: 'employee',
      entityId: employeeId,
      details: { isActive },
    });
    return listStaffAndCustomers(db, actor.organizationId, actor.branchId);
  });
}

export function clockAttendance(db: SqliteDatabase, actor: AuthEmployee, action: 'in' | 'out', overtimeMinutes = 0) {
  const now = new Date().toISOString();
  if (action === 'in') {
    const open = db
      .prepare('SELECT id FROM attendance_records WHERE employee_id = ? AND clock_out_at IS NULL')
      .get(actor.id) as { id: string } | undefined;
    if (open) throw new Error('Already clocked in');
    db.prepare(
      `INSERT INTO attendance_records (id, organization_id, branch_id, employee_id, clock_in_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(crypto.randomUUID(), actor.organizationId, actor.branchId, actor.id, now);
  } else {
    const open = db
      .prepare('SELECT id FROM attendance_records WHERE employee_id = ? AND clock_out_at IS NULL ORDER BY clock_in_at DESC LIMIT 1')
      .get(actor.id) as { id: string } | undefined;
    if (!open) throw new Error('No open attendance clock-in found');
    db.prepare('UPDATE attendance_records SET clock_out_at = ?, overtime_minutes = ? WHERE id = ?').run(
      now,
      overtimeMinutes,
      open.id
    );
  }
  return listStaffAndCustomers(db, actor.organizationId, actor.branchId);
}

export function createCustomer(
  db: SqliteDatabase,
  actor: AuthEmployee,
  input: { fullName: string; phone: string; preferences: string }
) {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO customers (id, organization_id, branch_id, full_name, phone, preferences, loyalty_points, total_spent_piastres, visit_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?)`
  ).run(id, actor.organizationId, actor.branchId, input.fullName, input.phone, input.preferences, now, now);

  return listStaffAndCustomers(db, actor.organizationId, actor.branchId);
}

export function deleteSampleCustomer(
  db: SqliteDatabase,
  actor: AuthEmployee,
  customerId: string
) {
  return withTransaction(db, () => {
    const cust = db
      .prepare('SELECT id, full_name, preferences, total_spent_piastres FROM customers WHERE id = ? AND organization_id = ? AND branch_id = ?')
      .get(customerId, actor.organizationId, actor.branchId) as
      | { id: string; full_name: string; preferences: string; total_spent_piastres: number }
      | undefined;
    if (!cust) throw new Error('Customer not found in branch');

    const ordCount = (
      db.prepare('SELECT COUNT(*) as cnt FROM orders WHERE customer_id = ?').get(customerId) as { cnt: number }
    ).cnt;
    if (ordCount > 0 || cust.total_spent_piastres > 0) {
      throw new Error('CUSTOMER_HAS_ORDER_HISTORY');
    }

    db.prepare('DELETE FROM customers WHERE id = ? AND branch_id = ?').run(customerId, actor.branchId);
    recordAuditEvent(db, {
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      employeeId: actor.id,
      action: 'customer.sample_removed',
      entityType: 'customer',
      entityId: customerId,
      details: { fullName: cust.full_name },
    });

    return listStaffAndCustomers(db, actor.organizationId, actor.branchId);
  });
}
