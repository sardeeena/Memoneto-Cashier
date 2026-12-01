import crypto from 'node:crypto';
import type { SqliteDatabase } from '@momento/database';
import { withTransaction } from '@momento/database';
import { hasPermission, type AuthEmployee } from '@momento/domain';
import { recordAuditEvent, verifyOverridePin } from '@momento/auth';
import { enqueueOutboxEvent } from '@momento/sync';

export function getActiveCashShift(db: SqliteDatabase, branchId: string) {
  const shift = db
    .prepare(
      `SELECT cs.*, e.full_name as opened_by_name
       FROM cash_sessions cs
       JOIN employees e ON e.id = cs.opened_by_employee_id
       WHERE cs.branch_id = ? AND cs.status = 'open'
       ORDER BY cs.opened_at DESC LIMIT 1`
    )
    .get(branchId) as Record<string, unknown> | undefined;

  if (!shift) return null;

  const movements = db
    .prepare(
      `SELECT cm.*, e.full_name as employee_name
       FROM cash_movements cm
       JOIN employees e ON e.id = cm.employee_id
       WHERE cm.cash_session_id = ?
       ORDER BY cm.created_at DESC`
    )
    .all(String(shift.id));

  return { shift, movements };
}

export function listCashShifts(db: SqliteDatabase, branchId: string) {
  return db
    .prepare(
      `SELECT cs.*, e1.full_name as opened_by_name, e2.full_name as closed_by_name
       FROM cash_sessions cs
       JOIN employees e1 ON e1.id = cs.opened_by_employee_id
       LEFT JOIN employees e2 ON e2.id = cs.closed_by_employee_id
       WHERE cs.branch_id = ?
       ORDER BY cs.opened_at DESC LIMIT 30`
    )
    .all(branchId);
}

export function openCashShift(
  db: SqliteDatabase,
  actor: AuthEmployee,
  input: { openingBalancePiastres: number; notes: string }
) {
  return withTransaction(db, () => {
    const existing = db
      .prepare(`SELECT id FROM cash_sessions WHERE branch_id = ? AND status = 'open'`)
      .get(actor.branchId) as { id: string } | undefined;
    if (existing) throw new Error('An open cash shift already exists for this branch');

    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO cash_sessions (id, organization_id, branch_id, opened_by_employee_id, status, opening_balance_piastres, expected_balance_piastres, notes, opened_at)
       VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?)`
    ).run(
      id,
      actor.organizationId,
      actor.branchId,
      actor.id,
      input.openingBalancePiastres,
      input.openingBalancePiastres,
      input.notes,
      now
    );

    recordAuditEvent(db, {
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      employeeId: actor.id,
      action: 'cash_shift.opened',
      entityType: 'cash_session',
      entityId: id,
      details: { openingBalancePiastres: input.openingBalancePiastres },
    });

    enqueueOutboxEvent(db, {
      idempotencyKey: `shift-open-${id}`,
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      aggregateType: 'cash_session',
      aggregateId: id,
      eventType: 'cash_shift.opened',
      payload: { shiftId: id, openingBalancePiastres: input.openingBalancePiastres },
    });

    return getActiveCashShift(db, actor.branchId);
  });
}

export function recordCashMovement(
  db: SqliteDatabase,
  actor: AuthEmployee,
  input: {
    type: 'addition' | 'withdrawal' | 'expense';
    amountPiastres: number;
    category: string;
    reason: string;
    overridePin?: string;
  }
) {
  return withTransaction(db, () => {
    let authorizerId = actor.id;
    if (!hasPermission(actor.permissions, 'cash:movement')) {
      if (!input.overridePin) throw new Error('CASH_MOVEMENT_OVERRIDE_REQUIRED');
      const auth = verifyOverridePin(db, actor.organizationId, input.overridePin, 'cash:movement', actor.branchId);
      authorizerId = auth.id;
    }

    const active = db
      .prepare(`SELECT id FROM cash_sessions WHERE branch_id = ? AND status = 'open'`)
      .get(actor.branchId) as { id: string } | undefined;
    if (!active) throw new Error('Open a cash shift before recording cash movements');

    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const balanceDelta = input.type === 'addition' ? input.amountPiastres : -input.amountPiastres;

    db.prepare(
      `INSERT INTO cash_movements (id, organization_id, branch_id, cash_session_id, type, amount_piastres, category, reason, employee_id, authorized_by_employee_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      actor.organizationId,
      actor.branchId,
      active.id,
      input.type,
      input.amountPiastres,
      input.category,
      input.reason,
      actor.id,
      authorizerId,
      now
    );

    if (input.type === 'expense') {
      db.prepare(
        `INSERT INTO expenses (id, organization_id, branch_id, cash_session_id, category, description, amount_piastres, employee_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        actor.organizationId,
        actor.branchId,
        active.id,
        input.category,
        input.reason,
        input.amountPiastres,
        actor.id,
        now
      );
    }

    db.prepare(
      `UPDATE cash_sessions SET expected_balance_piastres = expected_balance_piastres + ? WHERE id = ?`
    ).run(balanceDelta, active.id);

    recordAuditEvent(db, {
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      employeeId: actor.id,
      authorizedByEmployeeId: authorizerId,
      action: `cash_movement.${input.type}`,
      entityType: 'cash_movement',
      entityId: id,
      details: { amountPiastres: input.amountPiastres, category: input.category, reason: input.reason },
    });

    enqueueOutboxEvent(db, {
      idempotencyKey: `cash-mv-${id}`,
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      aggregateType: 'cash_movement',
      aggregateId: id,
      eventType: `cash_movement.${input.type}`,
      payload: { id, type: input.type, amountPiastres: input.amountPiastres, reason: input.reason },
    });

    return getActiveCashShift(db, actor.branchId);
  });
}

export function closeCashShift(
  db: SqliteDatabase,
  actor: AuthEmployee,
  input: { actualBalancePiastres: number; varianceReason: string; overridePin?: string }
) {
  return withTransaction(db, () => {
    const active = db
      .prepare(`SELECT * FROM cash_sessions WHERE branch_id = ? AND status = 'open'`)
      .get(actor.branchId) as { id: string; expected_balance_piastres: number } | undefined;
    if (!active) throw new Error('No open cash shift found');

    const variancePiastres = input.actualBalancePiastres - active.expected_balance_piastres;
    let authorizerId = actor.id;

    if (variancePiastres !== 0) {
      if (!input.varianceReason || input.varianceReason.trim().length < 3) {
        throw new Error('Variance reason is required when actual balance differs from expected balance');
      }
      if (!hasPermission(actor.permissions, 'cash:shift_override')) {
        if (!input.overridePin) throw new Error('SHIFT_VARIANCE_OVERRIDE_REQUIRED');
        const auth = verifyOverridePin(db, actor.organizationId, input.overridePin, 'cash:shift_override', actor.branchId);
        authorizerId = auth.id;
      }
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE cash_sessions
       SET status = 'closed', closed_by_employee_id = ?, actual_balance_piastres = ?, variance_piastres = ?, variance_reason = ?, closed_at = ?
       WHERE id = ?`
    ).run(actor.id, input.actualBalancePiastres, variancePiastres, input.varianceReason, now, active.id);

    recordAuditEvent(db, {
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      employeeId: actor.id,
      authorizedByEmployeeId: authorizerId,
      action: 'cash_shift.closed',
      entityType: 'cash_session',
      entityId: active.id,
      details: {
        expectedBalancePiastres: active.expected_balance_piastres,
        actualBalancePiastres: input.actualBalancePiastres,
        variancePiastres,
        varianceReason: input.varianceReason,
      },
    });

    enqueueOutboxEvent(db, {
      idempotencyKey: `shift-close-${active.id}`,
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      aggregateType: 'cash_session',
      aggregateId: active.id,
      eventType: 'cash_shift.closed',
      payload: {
        shiftId: active.id,
        expectedBalancePiastres: active.expected_balance_piastres,
        actualBalancePiastres: input.actualBalancePiastres,
        variancePiastres,
      },
    });

    return {
      shiftId: active.id,
      expectedBalancePiastres: active.expected_balance_piastres,
      actualBalancePiastres: input.actualBalancePiastres,
      variancePiastres,
      closedAt: now,
    };
  });
}
