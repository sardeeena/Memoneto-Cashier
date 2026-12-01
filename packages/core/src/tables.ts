import crypto from 'node:crypto';
import type { SqliteDatabase } from '@momento/database';
import { withTransaction } from '@momento/database';
import { calculateOrderTotals, type AuthEmployee } from '@momento/domain';
import { enqueueOutboxEvent } from '@momento/sync';
import { getBranchSettings } from './settings';

export function listTables(db: SqliteDatabase, branchId: string) {
  return db
    .prepare(
      `SELECT t.*, w.full_name as waiter_name, o.order_number as active_order_number, o.total_piastres as active_order_total, o.paid_piastres as active_order_paid
       FROM cafe_tables t
       LEFT JOIN employees w ON w.id = t.assigned_waiter_id
       LEFT JOIN orders o ON o.id = t.active_order_id
       WHERE t.branch_id = ?
       ORDER BY t.zone, t.name`
    )
    .all(branchId);
}

export function createTable(
  db: SqliteDatabase,
  actor: AuthEmployee,
  input: { name: string; zone: string; capacity: number }
) {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO cafe_tables (id, organization_id, branch_id, name, zone, capacity, status, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'available', ?)`
  ).run(id, actor.organizationId, actor.branchId, input.name, input.zone, input.capacity, now);
  return db.prepare('SELECT * FROM cafe_tables WHERE id = ?').get(id);
}

export function updateTableAssignment(
  db: SqliteDatabase,
  actor: AuthEmployee,
  tableId: string,
  patch: { status?: string; assignedWaiterId?: string | null }
) {
  const now = new Date().toISOString();
  const existing = db
    .prepare('SELECT * FROM cafe_tables WHERE id = ? AND branch_id = ?')
    .get(tableId, actor.branchId) as { status: string; assigned_waiter_id: string | null } | undefined;
  if (!existing) throw new Error('Table not found');

  db.prepare(
    `UPDATE cafe_tables SET status = ?, assigned_waiter_id = ?, updated_at = ? WHERE id = ? AND branch_id = ?`
  ).run(
    patch.status ?? existing.status,
    patch.assignedWaiterId === undefined ? existing.assigned_waiter_id : patch.assignedWaiterId,
    now,
    tableId,
    actor.branchId
  );

  return listTables(db, actor.branchId);
}

export function transferTableOrder(
  db: SqliteDatabase,
  actor: AuthEmployee,
  fromTableId: string,
  toTableId: string
) {
  return withTransaction(db, () => {
    const fromTbl = db
      .prepare('SELECT * FROM cafe_tables WHERE id = ? AND branch_id = ?')
      .get(fromTableId, actor.branchId) as { id: string; name: string; active_order_id: string | null } | undefined;
    const toTbl = db
      .prepare('SELECT * FROM cafe_tables WHERE id = ? AND branch_id = ?')
      .get(toTableId, actor.branchId) as { id: string; name: string; active_order_id: string | null } | undefined;

    if (!fromTbl || !toTbl) throw new Error('Table not found');
    if (!fromTbl.active_order_id) throw new Error('Source table has no active order');
    if (toTbl.active_order_id) throw new Error('Destination table already has an active order; use merge instead');

    const now = new Date().toISOString();
    db.prepare('UPDATE orders SET table_id = ?, updated_at = ? WHERE id = ?').run(
      toTbl.id,
      now,
      fromTbl.active_order_id
    );
    db.prepare(
      `UPDATE cafe_tables SET status = 'occupied', active_order_id = ?, updated_at = ? WHERE id = ?`
    ).run(fromTbl.active_order_id, now, toTbl.id);
    db.prepare(
      `UPDATE cafe_tables SET status = 'available', active_order_id = NULL, assigned_waiter_id = NULL, updated_at = ? WHERE id = ?`
    ).run(now, fromTbl.id);
    db.prepare(`UPDATE preparation_tickets SET table_name = ? WHERE order_id = ?`).run(
      toTbl.name,
      fromTbl.active_order_id
    );

    enqueueOutboxEvent(db, {
      idempotencyKey: `table-transfer-${fromTbl.active_order_id}-${now}`,
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      aggregateType: 'table',
      aggregateId: toTbl.id,
      eventType: 'table.transferred',
      payload: { fromTableId, toTableId, orderId: fromTbl.active_order_id },
    });

    return listTables(db, actor.branchId);
  });
}

export function mergeTableOrders(
  db: SqliteDatabase,
  actor: AuthEmployee,
  sourceTableId: string,
  targetTableId: string
) {
  return withTransaction(db, () => {
    const src = db
      .prepare('SELECT * FROM cafe_tables WHERE id = ? AND branch_id = ?')
      .get(sourceTableId, actor.branchId) as { id: string; active_order_id: string | null } | undefined;
    const dst = db
      .prepare('SELECT * FROM cafe_tables WHERE id = ? AND branch_id = ?')
      .get(targetTableId, actor.branchId) as { id: string; name: string; active_order_id: string | null } | undefined;

    if (!src || !dst) throw new Error('Table not found');
    if (!src.active_order_id || !dst.active_order_id) {
      throw new Error('Both tables must have active orders to merge');
    }
    if (src.id === dst.id) throw new Error('Cannot merge a table with itself');

    const now = new Date().toISOString();
    const settings = getBranchSettings(db, actor.branchId);

    // Move order items from source order into target order
    db.prepare('UPDATE order_items SET order_id = ? WHERE order_id = ?').run(dst.active_order_id, src.active_order_id);
    db.prepare('UPDATE preparation_tickets SET order_id = ?, table_name = ? WHERE order_id = ?').run(
      dst.active_order_id,
      dst.name,
      src.active_order_id
    );

    // Recalculate destination order totals
    const items = db
      .prepare('SELECT * FROM order_items WHERE order_id = ?')
      .all(dst.active_order_id) as Array<{
      unit_price_piastres: number;
      variant_delta_piastres: number;
      modifiers_total_piastres: number;
      quantity: number;
      line_discount_piastres: number;
    }>;

    const totals = calculateOrderTotals(
      items.map((i) => ({
        unitPricePiastres: i.unit_price_piastres,
        variantDeltaPiastres: i.variant_delta_piastres,
        modifiersTotalPiastres: i.modifiers_total_piastres,
        quantity: i.quantity,
        lineDiscountPiastres: i.line_discount_piastres,
      })),
      {
        discountType: 'none',
        discountValue: 0,
        serviceChargeBps: settings.serviceChargeBps,
        taxBps: settings.taxBps,
        taxInclusive: settings.taxInclusive,
      }
    );

    db.prepare(
      `UPDATE orders SET subtotal_piastres = ?, service_charge_piastres = ?, tax_piastres = ?, total_piastres = ?, updated_at = ? WHERE id = ?`
    ).run(totals.subtotalPiastres, totals.serviceChargePiastres, totals.taxPiastres, totals.totalPiastres, now, dst.active_order_id);

    db.prepare(`UPDATE orders SET status = 'cancelled', notes = notes || ' [Merged]', updated_at = ? WHERE id = ?`).run(
      now,
      src.active_order_id
    );
    db.prepare(
      `UPDATE cafe_tables SET status = 'available', active_order_id = NULL, updated_at = ? WHERE id = ?`
    ).run(now, src.id);

    enqueueOutboxEvent(db, {
      idempotencyKey: `table-merge-${src.active_order_id}-${now}`,
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      aggregateType: 'table',
      aggregateId: dst.id,
      eventType: 'table.merged',
      payload: { sourceTableId, targetTableId, targetOrderId: dst.active_order_id },
    });

    return listTables(db, actor.branchId);
  });
}

export function splitOrderItemsToNewBill(
  db: SqliteDatabase,
  actor: AuthEmployee,
  sourceOrderId: string,
  itemIdsToSplit: string[]
) {
  return withTransaction(db, () => {
    if (itemIdsToSplit.length === 0) throw new Error('Select at least one item to split');
    const srcOrder = db
      .prepare('SELECT * FROM orders WHERE id = ? AND branch_id = ?')
      .get(sourceOrderId, actor.branchId) as
      | {
          id: string;
          order_number: string;
          order_type: string;
          table_id: string | null;
          customer_id: string | null;
          cash_session_id: string | null;
        }
      | undefined;
    if (!srcOrder) throw new Error('Order not found');

    const allItems = db
      .prepare('SELECT * FROM order_items WHERE order_id = ?')
      .all(sourceOrderId) as Array<Record<string, unknown>>;

    const splitSet = new Set(itemIdsToSplit);
    const movingItems = allItems.filter((it) => splitSet.has(String(it.id)));
    const remainingItems = allItems.filter((it) => !splitSet.has(String(it.id)));
    if (movingItems.length === 0 || remainingItems.length === 0) {
      throw new Error('Cannot split all or zero items; at least one item must remain on the original bill');
    }

    const settings = getBranchSettings(db, actor.branchId);
    const now = new Date().toISOString();
    const newOrderId = crypto.randomUUID();
    const newOrderNum = `${srcOrder.order_number}-S`;

    const calcFor = (list: Array<Record<string, unknown>>) =>
      calculateOrderTotals(
        list.map((i) => ({
          unitPricePiastres: Number(i.unit_price_piastres),
          variantDeltaPiastres: Number(i.variant_delta_piastres),
          modifiersTotalPiastres: Number(i.modifiers_total_piastres),
          quantity: Number(i.quantity),
          lineDiscountPiastres: Number(i.line_discount_piastres),
        })),
        {
          discountType: 'none',
          discountValue: 0,
          serviceChargeBps: srcOrder.order_type === 'dine_in' ? settings.serviceChargeBps : 0,
          taxBps: settings.taxBps,
          taxInclusive: settings.taxInclusive,
        }
      );

    const newTotals = calcFor(movingItems);
    const oldTotals = calcFor(remainingItems);

    db.prepare(
      `INSERT INTO orders (
        id, organization_id, branch_id, order_number, idempotency_key, order_type, status,
        table_id, customer_id, cash_session_id, created_by_employee_id, notes,
        discount_type, discount_value, subtotal_piastres, discount_piastres,
        service_charge_piastres, tax_piastres, total_piastres, paid_piastres, refunded_piastres,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'sent_to_kitchen', ?, ?, ?, ?, 'Split bill', 'none', 0, ?, 0, ?, ?, ?, 0, 0, ?, ?)`
    ).run(
      newOrderId,
      actor.organizationId,
      actor.branchId,
      newOrderNum,
      `split-${sourceOrderId}-${now}`,
      srcOrder.order_type,
      srcOrder.table_id,
      srcOrder.customer_id,
      srcOrder.cash_session_id,
      actor.id,
      newTotals.subtotalPiastres,
      newTotals.serviceChargePiastres,
      newTotals.taxPiastres,
      newTotals.totalPiastres,
      now,
      now
    );

    for (const item of movingItems) {
      db.prepare('UPDATE order_items SET order_id = ? WHERE id = ?').run(newOrderId, String(item.id));
    }

    db.prepare(
      `UPDATE orders SET subtotal_piastres = ?, service_charge_piastres = ?, tax_piastres = ?, total_piastres = ?, updated_at = ? WHERE id = ?`
    ).run(oldTotals.subtotalPiastres, oldTotals.serviceChargePiastres, oldTotals.taxPiastres, oldTotals.totalPiastres, now, sourceOrderId);

    return { sourceOrderId, splitOrderId: newOrderId, splitOrderNumber: newOrderNum };
  });
}
