import crypto from 'node:crypto';
import type { SqliteDatabase } from '@momento/database';
import { withTransaction } from '@momento/database';
import {
  calculateLineTotalPiastres,
  calculateOrderTotals,
  hasPermission,
  type AuthEmployee,
} from '@momento/domain';
import { recordAuditEvent, verifyOverridePin } from '@momento/auth';
import { enqueueOutboxEvent } from '@momento/sync';
import {
  enqueueAndDispatchPrintJob,
  renderKitchenTicketText,
  renderReceiptText,
  type PrintJobRecord,
} from '@momento/printing';
import { getBranchSettings } from './settings';

export interface CreateOrderInput {
  idempotencyKey: string;
  orderType: 'dine_in' | 'takeaway' | 'delivery';
  tableId?: string | null;
  customerId?: string | null;
  notes: string;
  discountType: 'none' | 'fixed' | 'percent';
  discountValue: number;
  overridePin?: string;
  hold: boolean;
  sendToKitchen: boolean;
  items: Array<{
    productId: string;
    variantId?: string | null;
    modifierIds: string[];
    quantity: number;
    notes: string;
    lineDiscountPiastres?: number;
  }>;
}

function generateOrderNumber(db: SqliteDatabase, branchId: string): string {
  const countRow = db
    .prepare('SELECT COUNT(*) as cnt FROM orders WHERE branch_id = ?')
    .get(branchId) as { cnt: number };
  return `M-${String(countRow.cnt + 1).padStart(5, '0')}`;
}

function deductRecipeStockForOrder(
  db: SqliteDatabase,
  params: {
    organizationId: string;
    branchId: string;
    orderId: string;
    orderNumber: string;
    employeeId: string;
    reverse?: boolean;
  }
): void {
  const items = db
    .prepare('SELECT product_id, variant_id, quantity FROM order_items WHERE order_id = ?')
    .all(params.orderId) as Array<{ product_id: string; variant_id: string | null; quantity: number }>;

  const now = new Date().toISOString();
  for (const item of items) {
    // Prefer size-specific recipe, fallback to base product recipe (scoped by branch_id)
    let recipe = item.variant_id
      ? (db
          .prepare('SELECT id FROM recipes WHERE product_id = ? AND variant_id = ? AND branch_id = ?')
          .get(item.product_id, item.variant_id, params.branchId) as { id: string } | undefined)
      : undefined;

    if (!recipe) {
      recipe = db
        .prepare('SELECT id FROM recipes WHERE product_id = ? AND variant_id IS NULL AND branch_id = ?')
        .get(item.product_id, params.branchId) as { id: string } | undefined;
    }

    if (!recipe) continue;

    const recipeItems = db
      .prepare(
        `SELECT ri.ingredient_id, ri.quantity, i.cost_per_unit_piastres
         FROM recipe_items ri
         JOIN ingredients i ON i.id = ri.ingredient_id
         WHERE ri.recipe_id = ?`
      )
      .all(recipe.id) as Array<{ ingredient_id: string; quantity: number; cost_per_unit_piastres: number }>;

    for (const ri of recipeItems) {
      const qtyChange = ri.quantity * item.quantity * (params.reverse ? 1 : -1);
      db.prepare(
        `UPDATE ingredients SET theoretical_qty = theoretical_qty + ?, physical_qty = physical_qty + ?, updated_at = ?
         WHERE id = ? AND branch_id = ?`
      ).run(qtyChange, qtyChange, now, ri.ingredient_id, params.branchId);

      db.prepare(
        `INSERT INTO stock_movements (id, organization_id, branch_id, ingredient_id, movement_type, quantity_delta, unit_cost_piastres, source_type, source_id, reason, location, employee_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'order', ?, ?, 'main_store', ?, ?)`
      ).run(
        crypto.randomUUID(),
        params.organizationId,
        params.branchId,
        ri.ingredient_id,
        params.reverse ? 'refund_restoration' : 'sale_consumption',
        qtyChange,
        ri.cost_per_unit_piastres,
        params.orderId,
        params.reverse ? `Stock restored from order ${params.orderNumber}` : `Recipe consumption for order ${params.orderNumber}`,
        params.employeeId,
        now
      );
    }
  }
}

export function getOrderDetails(db: SqliteDatabase, branchId: string, orderId: string) {
  const order = db
    .prepare(
      `SELECT o.*, t.name as table_name, c.full_name as customer_name, c.phone as customer_phone, e.full_name as cashier_name
       FROM orders o
       LEFT JOIN cafe_tables t ON t.id = o.table_id
       LEFT JOIN customers c ON c.id = o.customer_id
       LEFT JOIN employees e ON e.id = o.created_by_employee_id
       WHERE o.id = ? AND o.branch_id = ?`
    )
    .get(orderId, branchId) as Record<string, unknown> | undefined;

  if (!order) return null;

  const items = db
    .prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY created_at ASC')
    .all(orderId);
  const payments = db
    .prepare('SELECT * FROM payments WHERE order_id = ? ORDER BY created_at ASC')
    .all(orderId);
  const refunds = db
    .prepare('SELECT * FROM refunds WHERE order_id = ? ORDER BY created_at ASC')
    .all(orderId);
  const printJobs = db
    .prepare('SELECT * FROM print_jobs WHERE target_id = ? ORDER BY created_at DESC')
    .all(orderId);

  return { order, items, payments, refunds, printJobs };
}

export function listBranchOrders(db: SqliteDatabase, branchId: string, statusFilter?: string) {
  const where = statusFilter ? 'AND o.status = ?' : '';
  const args = statusFilter ? [branchId, statusFilter] : [branchId];
  return db
    .prepare(
      `SELECT o.*, t.name as table_name, c.full_name as customer_name, e.full_name as cashier_name
       FROM orders o
       LEFT JOIN cafe_tables t ON t.id = o.table_id
       LEFT JOIN customers c ON c.id = o.customer_id
       LEFT JOIN employees e ON e.id = o.created_by_employee_id
       WHERE o.branch_id = ? ${where}
       ORDER BY o.created_at DESC LIMIT 100`
    )
    .all(...args);
}

export function createOrder(db: SqliteDatabase, actor: AuthEmployee, input: CreateOrderInput) {
  return withTransaction(db, () => {
    const existingByIdem = db
      .prepare('SELECT id FROM orders WHERE idempotency_key = ? AND branch_id = ?')
      .get(input.idempotencyKey, actor.branchId) as { id: string } | undefined;

    if (existingByIdem) {
      return getOrderDetails(db, actor.branchId, existingByIdem.id)!;
    }

    if (input.discountType !== 'none' && input.discountValue > 0 && !hasPermission(actor.permissions, 'pos:discount')) {
      if (!input.overridePin) {
        throw new Error('DISCOUNT_AUTHORIZATION_REQUIRED');
      }
      verifyOverridePin(db, actor.organizationId, input.overridePin, 'pos:discount', actor.branchId);
    }

    const settings = getBranchSettings(db, actor.branchId);
    const now = new Date().toISOString();
    const orderId = crypto.randomUUID();
    const orderNumber = generateOrderNumber(db, actor.branchId);

    const openShift = db
      .prepare(`SELECT id FROM cash_sessions WHERE branch_id = ? AND status = 'open' ORDER BY opened_at DESC LIMIT 1`)
      .get(actor.branchId) as { id: string } | undefined;

    const preparedLines: Array<{
      productId: string;
      variantId: string | null;
      nameEn: string;
      nameAr: string;
      variantNameEn: string;
      variantNameAr: string;
      modifiersJson: string;
      modifiersText: string;
      unitPricePiastres: number;
      variantDeltaPiastres: number;
      modifiersTotalPiastres: number;
      lineDiscountPiastres: number;
      quantity: number;
      lineTotalPiastres: number;
      notes: string;
      station: 'barista' | 'kitchen';
    }> = [];

    for (const itemInput of input.items) {
      const product = db
        .prepare('SELECT * FROM products WHERE id = ? AND branch_id = ? AND is_active = 1')
        .get(itemInput.productId, actor.branchId) as
        | {
            id: string;
            name_en: string;
            name_ar: string;
            base_price_piastres: number;
            station: 'barista' | 'kitchen';
          }
        | undefined;

      if (!product) {
        throw new Error(`Product not found or inactive: ${itemInput.productId}`);
      }

      let variantDeltaPiastres = 0;
      let variantNameEn = '';
      let variantNameAr = '';
      const variantId = itemInput.variantId || null;

      if (variantId) {
        const variant = db
          .prepare('SELECT * FROM product_variants WHERE id = ? AND product_id = ?')
          .get(variantId, product.id) as
          | { id: string; name_en: string; name_ar: string; price_delta_piastres: number }
          | undefined;
        if (!variant) throw new Error(`Invalid variant ${variantId} for product ${product.name_en}`);
        variantDeltaPiastres = variant.price_delta_piastres;
        variantNameEn = variant.name_en;
        variantNameAr = variant.name_ar;
      }

      let modifiersTotalPiastres = 0;
      const modifierSnapshots: Array<{ id: string; nameEn: string; nameAr: string; pricePiastres: number }> = [];
      for (const modId of itemInput.modifierIds) {
        const mod = db
          .prepare('SELECT * FROM product_modifiers WHERE id = ? AND product_id = ? AND is_active = 1')
          .get(modId, product.id) as
          | { id: string; name_en: string; name_ar: string; price_piastres: number }
          | undefined;
        if (!mod) throw new Error(`Invalid modifier ${modId}`);
        modifiersTotalPiastres += mod.price_piastres;
        modifierSnapshots.push({
          id: mod.id,
          nameEn: mod.name_en,
          nameAr: mod.name_ar,
          pricePiastres: mod.price_piastres,
        });
      }

      const lineTotalPiastres = calculateLineTotalPiastres({
        unitPricePiastres: product.base_price_piastres,
        variantDeltaPiastres,
        modifiersTotalPiastres,
        quantity: itemInput.quantity,
        lineDiscountPiastres: itemInput.lineDiscountPiastres ?? 0,
      });

      preparedLines.push({
        productId: product.id,
        variantId,
        nameEn: product.name_en,
        nameAr: product.name_ar,
        variantNameEn,
        variantNameAr,
        modifiersJson: JSON.stringify(modifierSnapshots),
        modifiersText: modifierSnapshots.map((m) => m.nameEn).join(', '),
        unitPricePiastres: product.base_price_piastres,
        variantDeltaPiastres,
        modifiersTotalPiastres,
        lineDiscountPiastres: itemInput.lineDiscountPiastres ?? 0,
        quantity: itemInput.quantity,
        lineTotalPiastres,
        notes: itemInput.notes,
        station: product.station,
      });
    }

    const totals = calculateOrderTotals(
      preparedLines.map((l) => ({
        unitPricePiastres: l.unitPricePiastres,
        variantDeltaPiastres: l.variantDeltaPiastres,
        modifiersTotalPiastres: l.modifiersTotalPiastres,
        quantity: l.quantity,
        lineDiscountPiastres: l.lineDiscountPiastres,
      })),
      {
        discountType: input.discountType,
        discountValue: input.discountValue,
        serviceChargeBps: input.orderType === 'dine_in' ? settings.serviceChargeBps : 0,
        taxBps: settings.taxBps,
        taxInclusive: settings.taxInclusive,
      }
    );

    const status = input.hold ? 'held' : input.sendToKitchen ? 'sent_to_kitchen' : 'draft';
    let tableName = '';

    if (input.tableId) {
      const tbl = db
        .prepare('SELECT id, name FROM cafe_tables WHERE id = ? AND branch_id = ?')
        .get(input.tableId, actor.branchId) as { id: string; name: string } | undefined;
      if (!tbl) throw new Error('Selected table not found');
      tableName = tbl.name;
      db.prepare(
        `UPDATE cafe_tables SET status = 'occupied', active_order_id = ?, updated_at = ? WHERE id = ?`
      ).run(orderId, now, tbl.id);
    }

    db.prepare(
      `INSERT INTO orders (
        id, organization_id, branch_id, order_number, idempotency_key, order_type, status,
        table_id, customer_id, cash_session_id, created_by_employee_id, notes,
        discount_type, discount_value, subtotal_piastres, discount_piastres,
        service_charge_piastres, tax_piastres, total_piastres, paid_piastres, refunded_piastres,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`
    ).run(
      orderId,
      actor.organizationId,
      actor.branchId,
      orderNumber,
      input.idempotencyKey,
      input.orderType,
      status,
      input.tableId ?? null,
      input.customerId ?? null,
      openShift?.id ?? null,
      actor.id,
      input.notes,
      input.discountType,
      input.discountValue,
      totals.subtotalPiastres,
      totals.discountPiastres,
      totals.serviceChargePiastres,
      totals.taxPiastres,
      totals.totalPiastres,
      now,
      now
    );

    const insertItem = db.prepare(
      `INSERT INTO order_items (
        id, organization_id, branch_id, order_id, product_id, variant_id,
        product_name_en_snapshot, product_name_ar_snapshot,
        variant_name_en_snapshot, variant_name_ar_snapshot, modifiers_json,
        unit_price_piastres, variant_delta_piastres, modifiers_total_piastres,
        line_discount_piastres, quantity, line_total_piastres, notes, station, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const line of preparedLines) {
      insertItem.run(
        crypto.randomUUID(),
        actor.organizationId,
        actor.branchId,
        orderId,
        line.productId,
        line.variantId,
        line.nameEn,
        line.nameAr,
        line.variantNameEn,
        line.variantNameAr,
        line.modifiersJson,
        line.unitPricePiastres,
        line.variantDeltaPiastres,
        line.modifiersTotalPiastres,
        line.lineDiscountPiastres,
        line.quantity,
        line.lineTotalPiastres,
        line.notes,
        line.station,
        now
      );
    }

    db.prepare(
      `INSERT INTO order_status_history (id, organization_id, branch_id, order_id, from_status, to_status, changed_by_employee_id, reason, created_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, 'Order created', ?)`
    ).run(crypto.randomUUID(), actor.organizationId, actor.branchId, orderId, status, actor.id, now);

    if (input.sendToKitchen && !input.hold) {
      const stations = Array.from(new Set(preparedLines.map((l) => l.station)));
      for (const station of stations) {
        const stationItems = preparedLines.filter((l) => l.station === station);
        db.prepare(
          `INSERT INTO preparation_tickets (id, organization_id, branch_id, order_id, order_number, station, status, items_json, notes, table_name, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?)`
        ).run(
          crypto.randomUUID(),
          actor.organizationId,
          actor.branchId,
          orderId,
          orderNumber,
          station,
          JSON.stringify(stationItems),
          input.notes,
          tableName,
          now
        );
      }
    }

    enqueueOutboxEvent(db, {
      idempotencyKey: `order-created-${input.idempotencyKey}`,
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      aggregateType: 'order',
      aggregateId: orderId,
      eventType: 'order.created',
      payload: { orderId, orderNumber, totalPiastres: totals.totalPiastres, status },
    });

    return getOrderDetails(db, actor.branchId, orderId)!;
  });
}

export function addItemsToOrder(
  db: SqliteDatabase,
  actor: AuthEmployee,
  orderId: string,
  input: {
    items: CreateOrderInput['items'];
    sendToKitchen: boolean;
  }
) {
  return withTransaction(db, () => {
    const order = db
      .prepare('SELECT * FROM orders WHERE id = ? AND branch_id = ?')
      .get(orderId, actor.branchId) as
      | {
          id: string;
          order_number: string;
          order_type: 'dine_in' | 'takeaway' | 'delivery';
          status: string;
          table_id: string | null;
          discount_type: 'none' | 'fixed' | 'percent';
          discount_value: number;
          notes: string;
          paid_piastres: number;
        }
      | undefined;

    if (!order) throw new Error('Order not found');
    if (order.status === 'cancelled' || order.status === 'refunded' || order.status === 'completed') {
      throw new Error(`Cannot add items to order in status ${order.status}`);
    }

    const settings = getBranchSettings(db, actor.branchId);
    const now = new Date().toISOString();
    const tableRow = order.table_id
      ? (db.prepare('SELECT name FROM cafe_tables WHERE id = ?').get(order.table_id) as { name: string } | undefined)
      : undefined;

    const newLines: Array<{
      productId: string;
      variantId: string | null;
      nameEn: string;
      nameAr: string;
      variantNameEn: string;
      variantNameAr: string;
      modifiersJson: string;
      modifiersText: string;
      unitPricePiastres: number;
      variantDeltaPiastres: number;
      modifiersTotalPiastres: number;
      lineDiscountPiastres: number;
      quantity: number;
      lineTotalPiastres: number;
      notes: string;
      station: 'barista' | 'kitchen';
    }> = [];

    for (const itemInput of input.items) {
      const product = db
        .prepare('SELECT * FROM products WHERE id = ? AND branch_id = ? AND is_active = 1')
        .get(itemInput.productId, actor.branchId) as
        | { id: string; name_en: string; name_ar: string; base_price_piastres: number; station: 'barista' | 'kitchen' }
        | undefined;
      if (!product) throw new Error(`Product not found or inactive: ${itemInput.productId}`);

      let variantDeltaPiastres = 0;
      let variantNameEn = '';
      let variantNameAr = '';
      const variantId = itemInput.variantId || null;
      if (variantId) {
        const variant = db
          .prepare('SELECT * FROM product_variants WHERE id = ? AND product_id = ?')
          .get(variantId, product.id) as
          | { id: string; name_en: string; name_ar: string; price_delta_piastres: number }
          | undefined;
        if (!variant) throw new Error(`Invalid variant ${variantId}`);
        variantDeltaPiastres = variant.price_delta_piastres;
        variantNameEn = variant.name_en;
        variantNameAr = variant.name_ar;
      }

      let modifiersTotalPiastres = 0;
      const modifierSnapshots: Array<{ id: string; nameEn: string; nameAr: string; pricePiastres: number }> = [];
      for (const modId of itemInput.modifierIds) {
        const mod = db
          .prepare('SELECT * FROM product_modifiers WHERE id = ? AND product_id = ? AND is_active = 1')
          .get(modId, product.id) as
          | { id: string; name_en: string; name_ar: string; price_piastres: number }
          | undefined;
        if (!mod) throw new Error(`Invalid modifier ${modId}`);
        modifiersTotalPiastres += mod.price_piastres;
        modifierSnapshots.push({ id: mod.id, nameEn: mod.name_en, nameAr: mod.name_ar, pricePiastres: mod.price_piastres });
      }

      const lineTotalPiastres = calculateLineTotalPiastres({
        unitPricePiastres: product.base_price_piastres,
        variantDeltaPiastres,
        modifiersTotalPiastres,
        quantity: itemInput.quantity,
        lineDiscountPiastres: itemInput.lineDiscountPiastres ?? 0,
      });

      newLines.push({
        productId: product.id,
        variantId,
        nameEn: product.name_en,
        nameAr: product.name_ar,
        variantNameEn,
        variantNameAr,
        modifiersJson: JSON.stringify(modifierSnapshots),
        modifiersText: modifierSnapshots.map((m) => m.nameEn).join(', '),
        unitPricePiastres: product.base_price_piastres,
        variantDeltaPiastres,
        modifiersTotalPiastres,
        lineDiscountPiastres: itemInput.lineDiscountPiastres ?? 0,
        quantity: itemInput.quantity,
        lineTotalPiastres,
        notes: itemInput.notes,
        station: product.station,
      });
    }

    const insertItem = db.prepare(
      `INSERT INTO order_items (
        id, organization_id, branch_id, order_id, product_id, variant_id,
        product_name_en_snapshot, product_name_ar_snapshot,
        variant_name_en_snapshot, variant_name_ar_snapshot, modifiers_json,
        unit_price_piastres, variant_delta_piastres, modifiers_total_piastres,
        line_discount_piastres, quantity, line_total_piastres, notes, station, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const line of newLines) {
      insertItem.run(
        crypto.randomUUID(),
        actor.organizationId,
        actor.branchId,
        orderId,
        line.productId,
        line.variantId,
        line.nameEn,
        line.nameAr,
        line.variantNameEn,
        line.variantNameAr,
        line.modifiersJson,
        line.unitPricePiastres,
        line.variantDeltaPiastres,
        line.modifiersTotalPiastres,
        line.lineDiscountPiastres,
        line.quantity,
        line.lineTotalPiastres,
        line.notes,
        line.station,
        now
      );
    }

    const allItems = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(orderId) as Array<{
      unit_price_piastres: number;
      variant_delta_piastres: number;
      modifiers_total_piastres: number;
      quantity: number;
      line_discount_piastres: number;
    }>;

    const totals = calculateOrderTotals(
      allItems.map((i) => ({
        unitPricePiastres: i.unit_price_piastres,
        variantDeltaPiastres: i.variant_delta_piastres,
        modifiersTotalPiastres: i.modifiers_total_piastres,
        quantity: i.quantity,
        lineDiscountPiastres: i.line_discount_piastres,
      })),
      {
        discountType: order.discount_type,
        discountValue: order.discount_value,
        serviceChargeBps: order.order_type === 'dine_in' ? settings.serviceChargeBps : 0,
        taxBps: settings.taxBps,
        taxInclusive: settings.taxInclusive,
      }
    );

    const nextStatus = order.paid_piastres > 0 ? 'partially_paid' : input.sendToKitchen ? 'sent_to_kitchen' : order.status;
    db.prepare(
      `UPDATE orders SET subtotal_piastres = ?, discount_piastres = ?, service_charge_piastres = ?, tax_piastres = ?, total_piastres = ?, status = ?, updated_at = ? WHERE id = ?`
    ).run(
      totals.subtotalPiastres,
      totals.discountPiastres,
      totals.serviceChargePiastres,
      totals.taxPiastres,
      totals.totalPiastres,
      nextStatus,
      now,
      orderId
    );

    if (input.sendToKitchen) {
      const stations = Array.from(new Set(newLines.map((l) => l.station)));
      for (const station of stations) {
        const stationItems = newLines.filter((l) => l.station === station);
        db.prepare(
          `INSERT INTO preparation_tickets (id, organization_id, branch_id, order_id, order_number, station, status, items_json, notes, table_name, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?)`
        ).run(
          crypto.randomUUID(),
          actor.organizationId,
          actor.branchId,
          orderId,
          order.order_number,
          station,
          JSON.stringify(stationItems),
          order.notes,
          tableRow?.name ?? '',
          now
        );
      }
    }

    return getOrderDetails(db, actor.branchId, orderId)!;
  });
}

export async function payOrder(
  db: SqliteDatabase,
  actor: AuthEmployee,
  orderId: string,
  input: {
    idempotencyKey: string;
    payments: Array<{
      method: 'cash' | 'card' | 'meeza' | 'wallet' | 'bank_transfer' | 'loyalty';
      amountPiastres: number;
      tenderedPiastres?: number;
      reference?: string;
      loyaltyPointsRedeemed?: number;
    }>;
    allowPartial: boolean;
    overridePin?: string;
    simulatePrinterFailure?: boolean;
  }
): Promise<{
  orderDetails: NonNullable<ReturnType<typeof getOrderDetails>>;
  printJob: PrintJobRecord | null;
}> {
  const settings = getBranchSettings(db, actor.branchId);

  const txResult = withTransaction(db, () => {
    const order = db
      .prepare('SELECT * FROM orders WHERE id = ? AND branch_id = ?')
      .get(orderId, actor.branchId) as
      | {
          id: string;
          order_number: string;
          order_type: string;
          status: string;
          table_id: string | null;
          customer_id: string | null;
          subtotal_piastres: number;
          discount_piastres: number;
          service_charge_piastres: number;
          tax_piastres: number;
          total_piastres: number;
          paid_piastres: number;
          created_at: string;
        }
      | undefined;

    if (!order) throw new Error('Order not found');
    if (order.status === 'cancelled' || order.status === 'refunded') {
      throw new Error(`Cannot pay order in status ${order.status}`);
    }
    if (order.status === 'completed' && order.paid_piastres >= order.total_piastres) {
      return { alreadyCompleted: true, orderNumber: order.order_number, tableId: order.table_id };
    }

    // Check duplicate payment submission by idempotencyKey
    const dupPay = db
      .prepare('SELECT id FROM payments WHERE order_id = ? AND idempotency_key = ?')
      .get(orderId, input.idempotencyKey) as { id: string } | undefined;
    if (dupPay) {
      return { alreadyCompleted: true, orderNumber: order.order_number, tableId: order.table_id };
    }

    const totalIncoming = input.payments.reduce((acc, p) => acc + p.amountPiastres, 0);
    const remainingDue = order.total_piastres - order.paid_piastres;
    if (totalIncoming <= 0) throw new Error('Payment amount must be positive');
    if (totalIncoming > remainingDue) {
      throw new Error(`PAYMENT_EXCEEDS_BALANCE_DUE: Payment (${totalIncoming}) exceeds remaining balance due (${remainingDue})`);
    }
    if (totalIncoming < remainingDue) {
      if (!input.allowPartial || !settings.allowPartialPayments || !hasPermission(actor.permissions, 'pos:partial_payment')) {
        throw new Error('PARTIAL_PAYMENT_NOT_ALLOWED');
      }
    }

    const openShift = db
      .prepare(`SELECT id FROM cash_sessions WHERE branch_id = ? AND status = 'open' ORDER BY opened_at DESC LIMIT 1`)
      .get(actor.branchId) as { id: string } | undefined;

    const now = new Date().toISOString();
    let cashDelta = 0;

    for (const p of input.payments) {
      if (p.method === 'loyalty') {
        if (!order.customer_id) throw new Error('Loyalty redemption requires an associated customer');
        if (!hasPermission(actor.permissions, 'loyalty:redeem')) {
          if (!input.overridePin) throw new Error('LOYALTY_OVERRIDE_REQUIRED');
          verifyOverridePin(db, actor.organizationId, input.overridePin, 'loyalty:redeem', actor.branchId);
        }
        const pointsNeeded =
          p.loyaltyPointsRedeemed ?? Math.ceil(p.amountPiastres / settings.loyaltyPointValuePiastres);
        const cust = db
          .prepare('SELECT loyalty_points FROM customers WHERE id = ? AND organization_id = ?')
          .get(order.customer_id, actor.organizationId) as { loyalty_points: number } | undefined;
        if (!cust || cust.loyalty_points < pointsNeeded) {
          throw new Error('Insufficient customer loyalty points');
        }
        db.prepare('UPDATE customers SET loyalty_points = loyalty_points - ?, updated_at = ? WHERE id = ?').run(
          pointsNeeded,
          now,
          order.customer_id
        );
        db.prepare(
          `INSERT INTO loyalty_transactions (id, organization_id, branch_id, customer_id, order_id, points_delta, reason, authorized_by_employee_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'Redeemed at POS payment', ?, ?)`
        ).run(
          crypto.randomUUID(),
          actor.organizationId,
          actor.branchId,
          order.customer_id,
          orderId,
          -pointsNeeded,
          actor.id,
          now
        );
      }

      const appliedAmount = Math.min(p.amountPiastres, Math.max(0, order.total_piastres - (order.paid_piastres + cashDelta)));
      const tendered = p.method === 'cash' ? (p.tenderedPiastres ?? p.amountPiastres) : p.amountPiastres;
      const change = p.method === 'cash' ? Math.max(0, tendered - p.amountPiastres) : 0;

      db.prepare(
        `INSERT INTO payments (id, organization_id, branch_id, order_id, cash_session_id, employee_id, idempotency_key, method, amount_piastres, tendered_piastres, change_piastres, reference, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        actor.organizationId,
        actor.branchId,
        orderId,
        openShift?.id ?? null,
        actor.id,
        input.idempotencyKey,
        p.method,
        p.amountPiastres,
        tendered,
        change,
        p.reference ?? '',
        now
      );

      if (p.method === 'cash') {
        cashDelta += p.amountPiastres;
      }
      void appliedAmount;
    }

    if (cashDelta > 0 && openShift) {
      db.prepare(
        `UPDATE cash_sessions SET expected_balance_piastres = expected_balance_piastres + ? WHERE id = ?`
      ).run(cashDelta, openShift.id);
    }

    const newPaid = order.paid_piastres + totalIncoming;
    const isFullyPaid = newPaid >= order.total_piastres;
    const nextStatus = isFullyPaid ? 'completed' : 'partially_paid';

    db.prepare(
      `UPDATE orders SET paid_piastres = ?, status = ?, cash_session_id = COALESCE(cash_session_id, ?), updated_at = ?, completed_at = CASE WHEN ? THEN ? ELSE completed_at END WHERE id = ?`
    ).run(newPaid, nextStatus, openShift?.id ?? null, now, isFullyPaid ? 1 : 0, now, orderId);

    db.prepare(
      `INSERT INTO order_status_history (id, organization_id, branch_id, order_id, from_status, to_status, changed_by_employee_id, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'Payment recorded', ?)`
    ).run(crypto.randomUUID(), actor.organizationId, actor.branchId, orderId, order.status, nextStatus, actor.id, now);

    // Deduct recipe stock & award loyalty once order reaches completed for the first time
    if (isFullyPaid && order.status !== 'completed') {
      deductRecipeStockForOrder(db, {
        organizationId: actor.organizationId,
        branchId: actor.branchId,
        orderId,
        orderNumber: order.order_number,
        employeeId: actor.id,
      });

      if (order.table_id) {
        db.prepare(
          `UPDATE cafe_tables SET status = 'available', active_order_id = NULL, assigned_waiter_id = NULL, updated_at = ? WHERE id = ?`
        ).run(now, order.table_id);
      }

      if (order.customer_id) {
        const earnedPoints = Math.floor(order.total_piastres / settings.loyaltyPiastresPerPoint);
        db.prepare(
          `UPDATE customers SET loyalty_points = loyalty_points + ?, total_spent_piastres = total_spent_piastres + ?, visit_count = visit_count + 1, updated_at = ? WHERE id = ?`
        ).run(earnedPoints, order.total_piastres, now, order.customer_id);
        if (earnedPoints > 0) {
          db.prepare(
            `INSERT INTO loyalty_transactions (id, organization_id, branch_id, customer_id, order_id, points_delta, reason, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 'Earned from completed order', ?)`
          ).run(
            crypto.randomUUID(),
            actor.organizationId,
            actor.branchId,
            order.customer_id,
            orderId,
            earnedPoints,
            now
          );
        }
      }
    }

    enqueueOutboxEvent(db, {
      idempotencyKey: `payment-${orderId}-${input.idempotencyKey}`,
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      aggregateType: 'order',
      aggregateId: orderId,
      eventType: isFullyPaid ? 'order.completed_paid' : 'order.partially_paid',
      payload: { orderId, paidPiastres: newPaid, payments: input.payments },
    });

    return { alreadyCompleted: false, orderNumber: order.order_number, tableId: order.table_id };
  });

  const details = getOrderDetails(db, actor.branchId, orderId)!;
  let printJob: PrintJobRecord | null = null;

  if (!txResult.alreadyCompleted) {
    // Non-blocking receipt printing: sale is already committed above!
    const ord = details.order as Record<string, unknown>;
    const items = details.items as Array<Record<string, unknown>>;
    const payments = details.payments as Array<Record<string, unknown>>;
    const hasCashPayment = payments.some((p) => p.method === 'cash');

    const receiptText = renderReceiptText({
      widthMm: settings.receiptWidthMm,
      headerEn: settings.receiptHeaderEn,
      headerAr: settings.receiptHeaderAr,
      footerEn: settings.receiptFooterEn,
      footerAr: settings.receiptFooterAr,
      branchName: settings.branchName,
      orderNumber: String(ord.order_number),
      orderType: String(ord.order_type),
      tableName: ord.table_name ? String(ord.table_name) : undefined,
      cashierName: String(ord.cashier_name || actor.fullName),
      createdAtIso: String(ord.created_at),
      isReprint: false,
      items: items.map((it) => {
        const mods = JSON.parse(String(it.modifiers_json || '[]')) as Array<{ nameEn: string }>;
        return {
          nameEn: String(it.product_name_en_snapshot),
          nameAr: String(it.product_name_ar_snapshot),
          variantEn: it.variant_name_en_snapshot ? String(it.variant_name_en_snapshot) : undefined,
          modifiersText: mods.map((m) => m.nameEn).join(', '),
          quantity: Number(it.quantity),
          lineTotalPiastres: Number(it.line_total_piastres),
        };
      }),
      subtotalPiastres: Number(ord.subtotal_piastres),
      discountPiastres: Number(ord.discount_piastres),
      serviceChargePiastres: Number(ord.service_charge_piastres),
      taxLabelEn: settings.taxLabelEn,
      taxPiastres: Number(ord.tax_piastres),
      totalPiastres: Number(ord.total_piastres),
      payments: payments.map((p) => ({
        method: String(p.method),
        amountPiastres: Number(p.amount_piastres),
        tenderedPiastres: Number(p.tendered_piastres),
        changePiastres: Number(p.change_piastres),
      })),
      openCashDrawer: hasCashPayment,
    });

    printJob = await enqueueAndDispatchPrintJob(db, {
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      jobType: 'receipt',
      targetId: orderId,
      isReprint: false,
      widthMm: settings.receiptWidthMm,
      payloadText: receiptText,
      openCashDrawer: hasCashPayment,
      printerMode: settings.printerMode,
      printerTarget: settings.printerTarget,
      simulateFailure: input.simulatePrinterFailure,
    });
  }

  return { orderDetails: details, printJob };
}

export async function reprintOrderReceipt(
  db: SqliteDatabase,
  actor: AuthEmployee,
  orderId: string,
  simulateFailure = false
): Promise<PrintJobRecord> {
  const details = getOrderDetails(db, actor.branchId, orderId);
  if (!details) throw new Error('Order not found');
  const settings = getBranchSettings(db, actor.branchId);
  const ord = details.order as Record<string, unknown>;
  const items = details.items as Array<Record<string, unknown>>;
  const payments = details.payments as Array<Record<string, unknown>>;

  const receiptText = renderReceiptText({
    widthMm: settings.receiptWidthMm,
    headerEn: settings.receiptHeaderEn,
    headerAr: settings.receiptHeaderAr,
    footerEn: settings.receiptFooterEn,
    footerAr: settings.receiptFooterAr,
    branchName: settings.branchName,
    orderNumber: String(ord.order_number),
    orderType: String(ord.order_type),
    tableName: ord.table_name ? String(ord.table_name) : undefined,
    cashierName: String(ord.cashier_name || actor.fullName),
    createdAtIso: String(ord.created_at),
    isReprint: true,
    items: items.map((it) => {
      const mods = JSON.parse(String(it.modifiers_json || '[]')) as Array<{ nameEn: string }>;
      return {
        nameEn: String(it.product_name_en_snapshot),
        nameAr: String(it.product_name_ar_snapshot),
        variantEn: it.variant_name_en_snapshot ? String(it.variant_name_en_snapshot) : undefined,
        modifiersText: mods.map((m) => m.nameEn).join(', '),
        quantity: Number(it.quantity),
        lineTotalPiastres: Number(it.line_total_piastres),
      };
    }),
    subtotalPiastres: Number(ord.subtotal_piastres),
    discountPiastres: Number(ord.discount_piastres),
    serviceChargePiastres: Number(ord.service_charge_piastres),
    taxLabelEn: settings.taxLabelEn,
    taxPiastres: Number(ord.tax_piastres),
    totalPiastres: Number(ord.total_piastres),
    payments: payments.map((p) => ({
      method: String(p.method),
      amountPiastres: Number(p.amount_piastres),
      tenderedPiastres: Number(p.tendered_piastres),
      changePiastres: Number(p.change_piastres),
    })),
    openCashDrawer: false,
  });

  return enqueueAndDispatchPrintJob(db, {
    organizationId: actor.organizationId,
    branchId: actor.branchId,
    jobType: 'receipt',
    targetId: orderId,
    isReprint: true,
    widthMm: settings.receiptWidthMm,
    payloadText: receiptText,
    openCashDrawer: false,
    printerMode: settings.printerMode,
    printerTarget: settings.printerTarget,
    simulateFailure,
  });
}

export function voidOrder(
  db: SqliteDatabase,
  actor: AuthEmployee,
  orderId: string,
  input: { reason: string; overridePin: string }
) {
  return withTransaction(db, () => {
    const authorizer = verifyOverridePin(db, actor.organizationId, input.overridePin, 'pos:void', actor.branchId);
    const order = db
      .prepare('SELECT id, order_number, status, paid_piastres, table_id FROM orders WHERE id = ? AND branch_id = ?')
      .get(orderId, actor.branchId) as
      | { id: string; order_number: string; status: string; paid_piastres: number; table_id: string | null }
      | undefined;

    if (!order) throw new Error('Order not found');
    if (order.paid_piastres > 0 || order.status === 'completed') {
      throw new Error('Paid orders cannot be voided; issue a refund instead');
    }
    if (order.status === 'cancelled') {
      throw new Error('Order is already cancelled');
    }

    const now = new Date().toISOString();
    db.prepare(`UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ?`).run(now, orderId);
    db.prepare(
      `INSERT INTO order_status_history (id, organization_id, branch_id, order_id, from_status, to_status, changed_by_employee_id, reason, created_at)
       VALUES (?, ?, ?, ?, ?, 'cancelled', ?, ?, ?)`
    ).run(crypto.randomUUID(), actor.organizationId, actor.branchId, orderId, order.status, actor.id, input.reason, now);

    if (order.table_id) {
      db.prepare(
        `UPDATE cafe_tables SET status = 'available', active_order_id = NULL, updated_at = ? WHERE id = ?`
      ).run(now, order.table_id);
    }

    recordAuditEvent(db, {
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      employeeId: actor.id,
      authorizedByEmployeeId: authorizer.id,
      action: 'order.voided',
      entityType: 'order',
      entityId: orderId,
      details: { orderNumber: order.order_number, reason: input.reason },
    });

    enqueueOutboxEvent(db, {
      idempotencyKey: `order-void-${orderId}`,
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      aggregateType: 'order',
      aggregateId: orderId,
      eventType: 'order.voided',
      payload: { orderId, reason: input.reason, authorizedBy: authorizer.id },
    });

    return getOrderDetails(db, actor.branchId, orderId)!;
  });
}

export function refundOrder(
  db: SqliteDatabase,
  actor: AuthEmployee,
  orderId: string,
  input: {
    idempotencyKey: string;
    amountPiastres: number;
    method: 'cash' | 'card' | 'meeza' | 'wallet' | 'bank_transfer';
    reason: string;
    restoreStock: boolean;
    overridePin: string;
  }
) {
  return withTransaction(db, () => {
    const authorizer = verifyOverridePin(db, actor.organizationId, input.overridePin, 'pos:refund', actor.branchId);
    const existingRefund = db
      .prepare('SELECT id FROM refunds WHERE idempotency_key = ?')
      .get(input.idempotencyKey) as { id: string } | undefined;
    if (existingRefund) return getOrderDetails(db, actor.branchId, orderId)!;

    const order = db
      .prepare('SELECT id, order_number, status, paid_piastres, refunded_piastres FROM orders WHERE id = ? AND branch_id = ?')
      .get(orderId, actor.branchId) as
      | { id: string; order_number: string; status: string; paid_piastres: number; refunded_piastres: number }
      | undefined;

    if (!order) throw new Error('Order not found');
    const refundableRemaining = order.paid_piastres - order.refunded_piastres;
    if (input.amountPiastres > refundableRemaining) {
      throw new Error(`Refund exceeds remaining refundable balance (${refundableRemaining} piastres)`);
    }

    const openShift = db
      .prepare(`SELECT id FROM cash_sessions WHERE branch_id = ? AND status = 'open' ORDER BY opened_at DESC LIMIT 1`)
      .get(actor.branchId) as { id: string } | undefined;

    const now = new Date().toISOString();
    const refundId = crypto.randomUUID();

    db.prepare(
      `INSERT INTO refunds (id, organization_id, branch_id, order_id, cash_session_id, processed_by_employee_id, authorized_by_employee_id, idempotency_key, method, amount_piastres, reason, restore_stock, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      refundId,
      actor.organizationId,
      actor.branchId,
      orderId,
      openShift?.id ?? null,
      actor.id,
      authorizer.id,
      input.idempotencyKey,
      input.method,
      input.amountPiastres,
      input.reason,
      input.restoreStock ? 1 : 0,
      now
    );

    if (input.method === 'cash' && openShift) {
      db.prepare(
        `UPDATE cash_sessions SET expected_balance_piastres = expected_balance_piastres - ? WHERE id = ?`
      ).run(input.amountPiastres, openShift.id);
    }

    const newRefunded = order.refunded_piastres + input.amountPiastres;
    const nextStatus = newRefunded >= order.paid_piastres ? 'refunded' : order.status;

    db.prepare('UPDATE orders SET refunded_piastres = ?, status = ?, updated_at = ? WHERE id = ?').run(
      newRefunded,
      nextStatus,
      now,
      orderId
    );

    if (input.restoreStock) {
      deductRecipeStockForOrder(db, {
        organizationId: actor.organizationId,
        branchId: actor.branchId,
        orderId,
        orderNumber: order.order_number,
        employeeId: actor.id,
        reverse: true,
      });
    }

    recordAuditEvent(db, {
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      employeeId: actor.id,
      authorizedByEmployeeId: authorizer.id,
      action: 'order.refunded',
      entityType: 'refund',
      entityId: refundId,
      details: { orderId, amountPiastres: input.amountPiastres, method: input.method, restoreStock: input.restoreStock, reason: input.reason },
    });

    enqueueOutboxEvent(db, {
      idempotencyKey: `refund-${input.idempotencyKey}`,
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      aggregateType: 'refund',
      aggregateId: refundId,
      eventType: 'order.refunded',
      payload: { refundId, orderId, amountPiastres: input.amountPiastres, method: input.method },
    });

    return getOrderDetails(db, actor.branchId, orderId)!;
  });
}

export async function printKitchenTicketForOrder(
  db: SqliteDatabase,
  actor: AuthEmployee,
  ticketId: string,
  isReprint = false
) {
  const ticket = db
    .prepare('SELECT * FROM preparation_tickets WHERE id = ? AND branch_id = ?')
    .get(ticketId, actor.branchId) as
    | {
        id: string;
        order_id: string;
        order_number: string;
        station: string;
        items_json: string;
        notes: string;
        table_name: string;
        created_at: string;
      }
    | undefined;
  if (!ticket) throw new Error('Preparation ticket not found');

  const settings = getBranchSettings(db, actor.branchId);
  const items = JSON.parse(ticket.items_json) as Array<{
    nameEn: string;
    nameAr: string;
    variantNameEn?: string;
    modifiersText?: string;
    notes?: string;
    quantity: number;
  }>;

  const text = renderKitchenTicketText({
    widthMm: settings.receiptWidthMm,
    orderNumber: ticket.order_number,
    orderType: ticket.table_name ? 'dine_in' : 'takeaway',
    tableName: ticket.table_name || undefined,
    station: ticket.station,
    createdAtIso: ticket.created_at,
    isReprint,
    notes: ticket.notes,
    items: items.map((i) => ({
      nameEn: i.nameEn,
      nameAr: i.nameAr,
      variantEn: i.variantNameEn,
      modifiersText: i.modifiersText,
      notes: i.notes,
      quantity: i.quantity,
    })),
  });

  return enqueueAndDispatchPrintJob(db, {
    organizationId: actor.organizationId,
    branchId: actor.branchId,
    jobType: 'kitchen_ticket',
    targetId: ticket.id,
    isReprint,
    widthMm: settings.receiptWidthMm,
    payloadText: text,
    printerMode: settings.printerMode,
    printerTarget: settings.printerTarget,
  });
}
