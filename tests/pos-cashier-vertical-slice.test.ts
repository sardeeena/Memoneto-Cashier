import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import { openDatabase, runMigrations, seedOptionalDevCafeData } from '@momento/database';
import { authenticateEmployee, bootstrapOwnerAccount } from '@momento/auth';
import {
  closeCashShift,
  createEmployee,
  createOrder,
  getMenuCatalog,
  openCashShift,
  payOrder,
  refundOrder,
  reprintOrderReceipt,
  voidOrder,
} from '@momento/core';
import { generateOwnerFinancialReport } from '@momento/reporting';

function setupEnv() {
  const db = openDatabase(':memory:');
  runMigrations(db);
  const boot = bootstrapOwnerAccount(db, {
    organizationName: 'Momento Test Café',
    branchName: 'Maadi Branch',
    ownerFullName: 'Owner Test',
    username: 'owner',
    password: 'StrongPassword123',
    pin: '9999',
  });
  seedOptionalDevCafeData(db, boot.organizationId, boot.branchId);
  return { db, boot };
}

describe('First Milestone Cashier Vertical Slice & Financial Lifecycle', () => {
  it('completes sign-in -> open shift -> order -> cash payment -> outbox sync -> simulated receipt print -> shift close', async () => {
    const { db, boot } = setupEnv();

    createEmployee(db, boot.employee, {
      fullName: 'Sara Cashier',
      username: 'sara',
      password: 'CashierPassword123',
      pin: '1111',
      role: 'cashier',
      baseSalaryPiastres: 600000,
    });

    const cashierAuth = authenticateEmployee(db, { mode: 'pin', pin: '1111' });
    expect(cashierAuth.employee.role).toBe('cashier');

    openCashShift(db, cashierAuth.employee, { openingBalancePiastres: 50000, notes: 'Morning float' });

    const menu = getMenuCatalog(db, boot.branchId);
    const flatWhite = menu.products.find((p) => p.sku === 'ESP-FW')!;
    const largeVariant = flatWhite.variants.find((v) => v.nameEn.includes('Large'))!;
    const extraShot = flatWhite.modifiers[0];

    const orderRes = createOrder(db, cashierAuth.employee, {
      idempotencyKey: 'ord-key-1',
      orderType: 'takeaway',
      notes: 'Hot',
      discountType: 'none',
      discountValue: 0,
      hold: false,
      sendToKitchen: true,
      items: [
        {
          productId: flatWhite.id,
          variantId: largeVariant.id,
          modifierIds: [extraShot.id],
          quantity: 2,
          notes: '',
        },
      ],
    });

    // (7500 + 1500 + 2000) * 2 = 22000 piastres
    expect(orderRes.order.total_piastres).toBe(22000);

    const payRes = await payOrder(db, cashierAuth.employee, String(orderRes.order.id), {
      idempotencyKey: 'pay-key-1',
      payments: [{ method: 'cash', amountPiastres: 22000, tenderedPiastres: 25000 }],
      allowPartial: false,
    });

    expect(payRes.orderDetails.order.status).toBe('completed');
    expect(payRes.orderDetails.order.paid_piastres).toBe(22000);
    expect(payRes.printJob?.status).toBe('printed');
    expect(payRes.printJob?.hardwareVerified).toBe(false);
    expect(payRes.printJob?.payloadText).toContain('220.00 EGP');

    // Duplicate idempotencyKey submission must NOT duplicate payments
    const dupPay = await payOrder(db, cashierAuth.employee, String(orderRes.order.id), {
      idempotencyKey: 'pay-key-1',
      payments: [{ method: 'cash', amountPiastres: 22000, tenderedPiastres: 25000 }],
      allowPartial: false,
    });
    expect(dupPay.orderDetails.payments.length).toBe(1);

    // Outbox event queued atomically
    const outbox = db
      .prepare(`SELECT COUNT(*) as cnt FROM outbox_events WHERE aggregate_id = ?`)
      .get(String(orderRes.order.id)) as { cnt: number };
    expect(outbox.cnt).toBeGreaterThanOrEqual(2);

    // Shift closure reconciliation: expected = 50000 + 22000 = 72000
    const closed = closeCashShift(db, cashierAuth.employee, {
      actualBalancePiastres: 71500,
      varianceReason: '5 EGP short due to coin rounding',
      overridePin: '9999',
    });
    expect(closed.expectedBalancePiastres).toBe(72000);
    expect(closed.variancePiastres).toBe(-500);

    db.close();
  });

  it('keeps completed sale persisted when thermal printer fails and marks reprints clearly', async () => {
    const { db, boot } = setupEnv();
    openCashShift(db, boot.employee, { openingBalancePiastres: 0, notes: '' });
    const menu = getMenuCatalog(db, boot.branchId);
    const prod = menu.products[0];

    const ord = createOrder(db, boot.employee, {
      idempotencyKey: 'ord-fail-print',
      orderType: 'takeaway',
      notes: '',
      discountType: 'none',
      discountValue: 0,
      hold: false,
      sendToKitchen: false,
      items: [{ productId: prod.id, modifierIds: [], quantity: 1, notes: '' }],
    });

    const payRes = await payOrder(db, boot.employee, String(ord.order.id), {
      idempotencyKey: 'pay-fail-print',
      payments: [{ method: 'cash', amountPiastres: Number(ord.order.total_piastres) }],
      allowPartial: false,
      simulatePrinterFailure: true,
    });

    expect(payRes.orderDetails.order.status).toBe('completed');
    expect(payRes.printJob?.status).toBe('failed');
    expect(payRes.printJob?.errorMessage).toContain('disconnected');

    const reprintJob = await reprintOrderReceipt(db, boot.employee, String(ord.order.id));
    expect(reprintJob.isReprint).toBe(true);
    expect(reprintJob.payloadText).toContain('REPRINT');
    db.close();
  });

  it('supports split payments, partial payments, manager PIN void, and refund with stock restoration', async () => {
    const { db, boot } = setupEnv();
    openCashShift(db, boot.employee, { openingBalancePiastres: 10000, notes: '' });
    const menu = getMenuCatalog(db, boot.branchId);
    const croissant = menu.products.find((p) => p.sku === 'BKR-CR')!;

    // 1. Void unpaid order with manager PIN
    const unpaid = createOrder(db, boot.employee, {
      idempotencyKey: crypto.randomUUID(),
      orderType: 'takeaway',
      notes: '',
      discountType: 'none',
      discountValue: 0,
      hold: true,
      sendToKitchen: false,
      items: [{ productId: croissant.id, modifierIds: [], quantity: 1, notes: '' }],
    });
    const voided = voidOrder(db, boot.employee, String(unpaid.order.id), {
      reason: 'Customer left',
      overridePin: '9999',
    });
    expect(voided.order.status).toBe('cancelled');

    // 2. Partial + Split payment + Refund with stock restore
    const ord = createOrder(db, boot.employee, {
      idempotencyKey: crypto.randomUUID(),
      orderType: 'takeaway',
      notes: '',
      discountType: 'none',
      discountValue: 0,
      hold: false,
      sendToKitchen: false,
      items: [{ productId: croissant.id, modifierIds: [], quantity: 2, notes: '' }], // 13000 piastres
    });

    const partial = await payOrder(db, boot.employee, String(ord.order.id), {
      idempotencyKey: crypto.randomUUID(),
      payments: [{ method: 'cash', amountPiastres: 5000 }],
      allowPartial: true,
    });
    expect(partial.orderDetails.order.status).toBe('partially_paid');

    const settled = await payOrder(db, boot.employee, String(ord.order.id), {
      idempotencyKey: crypto.randomUUID(),
      payments: [{ method: 'card', amountPiastres: 8000, reference: 'VISA-4411' }],
      allowPartial: false,
    });
    expect(settled.orderDetails.order.status).toBe('completed');

    // Croissant started at 24 pcs; 2 sold -> 22
    const afterSale = db
      .prepare(`SELECT physical_qty FROM ingredients WHERE name_en = 'Butter Croissant Pastry'`)
      .get() as { physical_qty: number };
    expect(afterSale.physical_qty).toBe(22);

    const refunded = refundOrder(db, boot.employee, String(ord.order.id), {
      idempotencyKey: crypto.randomUUID(),
      amountPiastres: 5000,
      method: 'cash',
      reason: 'Damaged pastry',
      restoreStock: true,
      overridePin: '9999',
    });
    expect(refunded.order.refunded_piastres).toBe(5000);

    const afterRefund = db
      .prepare(`SELECT physical_qty FROM ingredients WHERE name_en = 'Butter Croissant Pastry'`)
      .get() as { physical_qty: number };
    expect(afterRefund.physical_qty).toBe(24);

    const report = generateOwnerFinancialReport(
      db,
      boot.branchId,
      '2020-01-01T00:00:00.000Z',
      '2030-01-01T00:00:00.000Z'
    );
    expect(report.sales.totalCollectedPiastres).toBe(13000);
    expect(report.sales.totalRefundedPiastres).toBe(5000);
    expect(report.sales.netCollectedPiastres).toBe(8000);

    db.close();
  });
});
