import crypto from 'node:crypto';
import type { SqliteDatabase } from '@momento/database';
import { withTransaction } from '@momento/database';
import { convertIngredientUnit, type AuthEmployee, type IngredientUnit } from '@momento/domain';
import { recordAuditEvent, verifyOverridePin } from '@momento/auth';
import { enqueueOutboxEvent } from '@momento/sync';

export function listPurchasingState(db: SqliteDatabase, branchId: string) {
  const suppliers = db
    .prepare('SELECT * FROM suppliers WHERE branch_id = ? ORDER BY name ASC')
    .all(branchId);

  const invoices = db
    .prepare(
      `SELECT pi.*, s.name as supplier_name
       FROM purchase_invoices pi
       JOIN suppliers s ON s.id = pi.supplier_id
       WHERE pi.branch_id = ?
       ORDER BY pi.created_at DESC LIMIT 60`
    )
    .all(branchId);

  const priceHistory = db
    .prepare(
      `SELECT pii.ingredient_id, i.name_en as ingredient_name_en, i.unit, pii.unit_cost_piastres, s.name as supplier_name, pi.created_at
       FROM purchase_invoice_items pii
       JOIN purchase_invoices pi ON pi.id = pii.invoice_id
       JOIN suppliers s ON s.id = pi.supplier_id
       JOIN ingredients i ON i.id = pii.ingredient_id
       WHERE pi.branch_id = ?
       ORDER BY pi.created_at DESC LIMIT 50`
    )
    .all(branchId);

  const returns = db
    .prepare(
      `SELECT sr.*, s.name as supplier_name
       FROM supplier_returns sr
       JOIN suppliers s ON s.id = sr.supplier_id
       WHERE sr.branch_id = ?
       ORDER BY sr.created_at DESC LIMIT 40`
    )
    .all(branchId);

  return { suppliers, invoices, priceHistory, returns };
}

export function createSupplier(
  db: SqliteDatabase,
  actor: AuthEmployee,
  input: { name: string; phone: string; email: string; notes: string }
) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO suppliers (id, organization_id, branch_id, name, phone, email, notes, balance_due_piastres, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
  ).run(id, actor.organizationId, actor.branchId, input.name, input.phone, input.email, input.notes, new Date().toISOString());

  return listPurchasingState(db, actor.branchId);
}

function applyInvoiceStockOnce(
  db: SqliteDatabase,
  actor: AuthEmployee,
  invoiceId: string,
  invoiceNumber: string
) {
  // Atomic conditional guard: ensures receiving an invoice NEVER increases stock twice
  const inv = db
    .prepare('SELECT id, stock_received FROM purchase_invoices WHERE id = ? AND branch_id = ?')
    .get(invoiceId, actor.branchId) as { id: string; stock_received: number } | undefined;

  if (!inv) throw new Error('Purchase invoice not found');
  if (inv.stock_received === 1) {
    return { alreadyReceived: true };
  }

  const now = new Date().toISOString();
  const res = db
    .prepare(
      `UPDATE purchase_invoices SET stock_received = 1, stock_received_at = ? WHERE id = ? AND stock_received = 0`
    )
    .run(now, invoiceId);

  if (res.changes === 0) {
    return { alreadyReceived: true };
  }

  const lines = db
    .prepare('SELECT * FROM purchase_invoice_items WHERE invoice_id = ?')
    .all(invoiceId) as Array<{
    ingredient_id: string;
    quantity: number;
    unit_cost_piastres: number;
    batch_code: string;
    expires_at: string | null;
  }>;

  for (const line of lines) {
    db.prepare(
      `UPDATE ingredients
       SET theoretical_qty = theoretical_qty + ?, physical_qty = physical_qty + ?, cost_per_unit_piastres = ?, updated_at = ?
       WHERE id = ? AND branch_id = ?`
    ).run(line.quantity, line.quantity, line.unit_cost_piastres, now, line.ingredient_id, actor.branchId);

    db.prepare(
      `INSERT INTO stock_batches (id, organization_id, branch_id, ingredient_id, batch_code, quantity_remaining, unit_cost_piastres, expires_at, location, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'main_store', ?)`
    ).run(
      crypto.randomUUID(),
      actor.organizationId,
      actor.branchId,
      line.ingredient_id,
      line.batch_code || `INV-${invoiceNumber}`,
      line.quantity,
      line.unit_cost_piastres,
      line.expires_at ?? null,
      now
    );

    db.prepare(
      `INSERT INTO stock_movements (id, organization_id, branch_id, ingredient_id, movement_type, quantity_delta, unit_cost_piastres, source_type, source_id, reason, location, employee_id, created_at)
       VALUES (?, ?, ?, ?, 'purchase_receipt', ?, ?, 'purchase_invoice', ?, ?, 'main_store', ?, ?)`
    ).run(
      crypto.randomUUID(),
      actor.organizationId,
      actor.branchId,
      line.ingredient_id,
      line.quantity,
      line.unit_cost_piastres,
      invoiceId,
      `Goods received from invoice ${invoiceNumber}`,
      actor.id,
      now
    );
  }

  return { alreadyReceived: false };
}

export function createPurchaseInvoice(
  db: SqliteDatabase,
  actor: AuthEmployee,
  input: {
    idempotencyKey: string;
    supplierId: string;
    invoiceNumber: string;
    paidPiastres: number;
    receiveStockNow: boolean;
    notes: string;
    items: Array<{
      ingredientId: string;
      quantity: number;
      unit?: IngredientUnit;
      unitCostPiastres: number;
      batchCode?: string;
      expiresAt?: string;
    }>;
  }
) {
  return withTransaction(db, () => {
    const existing = db
      .prepare('SELECT id FROM purchase_invoices WHERE idempotency_key = ?')
      .get(input.idempotencyKey) as { id: string } | undefined;
    if (existing) {
      return listPurchasingState(db, actor.branchId);
    }

    const sup = db
      .prepare('SELECT id FROM suppliers WHERE id = ? AND branch_id = ?')
      .get(input.supplierId, actor.branchId) as { id: string } | undefined;
    if (!sup) throw new Error('Supplier not found in branch');

    const normalizedItems = input.items.map((item) => {
      const ing = db
        .prepare('SELECT id, unit FROM ingredients WHERE id = ? AND branch_id = ?')
        .get(item.ingredientId, actor.branchId) as { id: string; unit: IngredientUnit } | undefined;
      if (!ing) throw new Error(`Ingredient not found in branch: ${item.ingredientId}`);

      const lineTotalPiastres = Math.round(item.quantity * item.unitCostPiastres);
      const baseQty = item.unit ? convertIngredientUnit(item.quantity, item.unit, ing.unit) : item.quantity;
      const baseUnitCost = Math.max(1, Math.round(lineTotalPiastres / baseQty));
      return {
        ...item,
        baseQty,
        baseUnitCost,
        lineTotalPiastres,
      };
    });

    const totalPiastres = normalizedItems.reduce((acc, it) => acc + it.lineTotalPiastres, 0);
    const paidPiastres = Math.min(totalPiastres, input.paidPiastres);
    const debtAdded = totalPiastres - paidPiastres;
    const now = new Date().toISOString();
    const invoiceId = crypto.randomUUID();

    db.prepare(
      `INSERT INTO purchase_invoices (id, organization_id, branch_id, supplier_id, invoice_number, idempotency_key, total_piastres, paid_piastres, stock_received, notes, created_by_employee_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
    ).run(
      invoiceId,
      actor.organizationId,
      actor.branchId,
      input.supplierId,
      input.invoiceNumber,
      input.idempotencyKey,
      totalPiastres,
      paidPiastres,
      input.notes,
      actor.id,
      now
    );

    for (const item of normalizedItems) {
      db.prepare(
        `INSERT INTO purchase_invoice_items (id, invoice_id, ingredient_id, quantity, unit_cost_piastres, line_total_piastres, batch_code, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        invoiceId,
        item.ingredientId,
        item.baseQty,
        item.baseUnitCost,
        item.lineTotalPiastres,
        item.batchCode ?? '',
        item.expiresAt ?? null
      );
    }

    if (debtAdded > 0) {
      db.prepare('UPDATE suppliers SET balance_due_piastres = balance_due_piastres + ? WHERE id = ?').run(
        debtAdded,
        input.supplierId
      );
    }

    if (paidPiastres > 0) {
      db.prepare(
        `INSERT INTO supplier_payments (id, organization_id, branch_id, supplier_id, invoice_id, amount_piastres, method, notes, employee_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'cash', 'Initial invoice payment', ?, ?)`
      ).run(crypto.randomUUID(), actor.organizationId, actor.branchId, input.supplierId, invoiceId, paidPiastres, actor.id, now);
    }

    if (input.receiveStockNow) {
      applyInvoiceStockOnce(db, actor, invoiceId, input.invoiceNumber);
    }

    recordAuditEvent(db, {
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      employeeId: actor.id,
      action: 'purchasing.invoice_created',
      entityType: 'purchase_invoice',
      entityId: invoiceId,
      details: { invoiceNumber: input.invoiceNumber, totalPiastres, paidPiastres, receiveStockNow: input.receiveStockNow },
    });

    enqueueOutboxEvent(db, {
      idempotencyKey: `purchase-inv-${input.idempotencyKey}`,
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      aggregateType: 'purchase_invoice',
      aggregateId: invoiceId,
      eventType: 'purchasing.invoice_created',
      payload: { invoiceId, totalPiastres, paidPiastres },
    });

    return listPurchasingState(db, actor.branchId);
  });
}

export function receivePurchaseInvoiceStock(
  db: SqliteDatabase,
  actor: AuthEmployee,
  invoiceId: string
) {
  return withTransaction(db, () => {
    const inv = db
      .prepare('SELECT invoice_number FROM purchase_invoices WHERE id = ? AND branch_id = ?')
      .get(invoiceId, actor.branchId) as { invoice_number: string } | undefined;
    if (!inv) throw new Error('Purchase invoice not found');
    const res = applyInvoiceStockOnce(db, actor, invoiceId, inv.invoice_number);
    return { ...res, state: listPurchasingState(db, actor.branchId) };
  });
}

export function recordSupplierPayment(
  db: SqliteDatabase,
  actor: AuthEmployee,
  input: { invoiceId: string; amountPiastres: number; method: 'cash' | 'bank_transfer' | 'card' | 'meeza'; notes: string }
) {
  return withTransaction(db, () => {
    const inv = db
      .prepare('SELECT * FROM purchase_invoices WHERE id = ? AND branch_id = ?')
      .get(input.invoiceId, actor.branchId) as
      | { id: string; supplier_id: string; total_piastres: number; paid_piastres: number }
      | undefined;
    if (!inv) throw new Error('Purchase invoice not found');

    const remaining = inv.total_piastres - inv.paid_piastres;
    const paymentAmt = Math.min(remaining, input.amountPiastres);
    if (paymentAmt <= 0) throw new Error('Invoice is already fully paid');

    const now = new Date().toISOString();
    db.prepare('UPDATE purchase_invoices SET paid_piastres = paid_piastres + ? WHERE id = ?').run(paymentAmt, inv.id);
    db.prepare('UPDATE suppliers SET balance_due_piastres = MAX(0, balance_due_piastres - ?) WHERE id = ?').run(
      paymentAmt,
      inv.supplier_id
    );
    db.prepare(
      `INSERT INTO supplier_payments (id, organization_id, branch_id, supplier_id, invoice_id, amount_piastres, method, notes, employee_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      actor.organizationId,
      actor.branchId,
      inv.supplier_id,
      inv.id,
      paymentAmt,
      input.method,
      input.notes,
      actor.id,
      now
    );

    return listPurchasingState(db, actor.branchId);
  });
}

export function recordSupplierReturn(
  db: SqliteDatabase,
  actor: AuthEmployee,
  input: {
    supplierId: string;
    invoiceId?: string | null;
    reason: string;
    overridePin: string;
    items: Array<{ ingredientId: string; quantity: number; unitCostPiastres: number }>;
  }
) {
  return withTransaction(db, () => {
    const authorizer = verifyOverridePin(db, actor.organizationId, input.overridePin, 'purchasing:manage', actor.branchId);
    const sup = db
      .prepare('SELECT id FROM suppliers WHERE id = ? AND branch_id = ?')
      .get(input.supplierId, actor.branchId) as { id: string } | undefined;
    if (!sup) throw new Error('Supplier not found in branch');

    const now = new Date().toISOString();
    const returnId = crypto.randomUUID();
    const totalCredit = input.items.reduce((acc, it) => acc + Math.round(it.quantity * it.unitCostPiastres), 0);

    db.prepare(
      `INSERT INTO supplier_returns (id, organization_id, branch_id, supplier_id, invoice_id, total_credit_piastres, reason, employee_id, authorized_by_employee_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      returnId,
      actor.organizationId,
      actor.branchId,
      input.supplierId,
      input.invoiceId ?? null,
      totalCredit,
      input.reason,
      actor.id,
      authorizer.id,
      now
    );

    for (const item of input.items) {
      const ing = db
        .prepare('SELECT id FROM ingredients WHERE id = ? AND branch_id = ?')
        .get(item.ingredientId, actor.branchId) as { id: string } | undefined;
      if (!ing) throw new Error(`Ingredient not found in branch: ${item.ingredientId}`);

      const lineTotal = Math.round(item.quantity * item.unitCostPiastres);
      db.prepare(
        `INSERT INTO supplier_return_items (id, return_id, ingredient_id, quantity, unit_cost_piastres, line_total_piastres)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(crypto.randomUUID(), returnId, item.ingredientId, item.quantity, item.unitCostPiastres, lineTotal);

      db.prepare(
        `UPDATE ingredients SET theoretical_qty = theoretical_qty - ?, physical_qty = physical_qty - ?, updated_at = ?
         WHERE id = ? AND branch_id = ?`
      ).run(item.quantity, item.quantity, now, item.ingredientId, actor.branchId);

      db.prepare(
        `INSERT INTO stock_movements (id, organization_id, branch_id, ingredient_id, movement_type, quantity_delta, unit_cost_piastres, source_type, source_id, reason, location, employee_id, authorized_by_employee_id, created_at)
         VALUES (?, ?, ?, ?, 'purchase_return', ?, ?, 'supplier_return', ?, ?, 'main_store', ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        actor.organizationId,
        actor.branchId,
        item.ingredientId,
        -item.quantity,
        item.unitCostPiastres,
        returnId,
        `Returned to supplier: ${input.reason}`,
        actor.id,
        authorizer.id,
        now
      );
    }

    db.prepare('UPDATE suppliers SET balance_due_piastres = MAX(0, balance_due_piastres - ?) WHERE id = ?').run(
      totalCredit,
      input.supplierId
    );

    recordAuditEvent(db, {
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      employeeId: actor.id,
      authorizedByEmployeeId: authorizer.id,
      action: 'purchasing.supplier_return',
      entityType: 'supplier_return',
      entityId: returnId,
      details: { supplierId: input.supplierId, totalCreditPiastres: totalCredit, reason: input.reason },
    });

    enqueueOutboxEvent(db, {
      idempotencyKey: `supplier-return-${returnId}`,
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      aggregateType: 'supplier_return',
      aggregateId: returnId,
      eventType: 'purchasing.supplier_return',
      payload: { returnId, supplierId: input.supplierId, totalCreditPiastres: totalCredit },
    });

    return listPurchasingState(db, actor.branchId);
  });
}
