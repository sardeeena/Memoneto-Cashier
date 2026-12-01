import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import { openDatabase, runMigrations, seedOptionalDevCafeData } from '@momento/database';
import { bootstrapOwnerAccount } from '@momento/auth';
import {
  adjustIngredientStock,
  createOrder,
  createPurchaseInvoice,
  createSupplier,
  getMenuCatalog,
  listInventoryState,
  listTables,
  mergeTableOrders,
  payOrder,
  receivePurchaseInvoiceStock,
  recordSupplierPayment,
  splitOrderItemsToNewBill,
  transferTableOrder,
} from '@momento/core';

describe('Inventory, Purchasing Idempotency, and Floor Tables', () => {
  it('prevents double stock increase when receiving a purchase invoice twice and tracks supplier debt', () => {
    const db = openDatabase(':memory:');
    runMigrations(db);
    const boot = bootstrapOwnerAccount(db, {
      organizationName: 'Momento',
      branchName: 'Main',
      ownerFullName: 'Owner',
      username: 'owner',
      password: 'Password1234',
      pin: '1234',
    });
    seedOptionalDevCafeData(db, boot.organizationId, boot.branchId);

    const invBefore = listInventoryState(db, boot.branchId);
    const beans = (invBefore.ingredients as Array<{ id: string; name_en: string; physical_qty: number }>).find(
      (i) => i.name_en === 'Arabica Espresso Beans'
    )!;
    const supState = createSupplier(db, boot.employee, {
      name: 'Nile Coffee Imports',
      phone: '01012345678',
      email: '',
      notes: '',
    });
    const supplier = supState.suppliers[0] as { id: string };

    const afterInv = createPurchaseInvoice(db, boot.employee, {
      idempotencyKey: 'inv-100',
      supplierId: supplier.id,
      invoiceNumber: 'INV-100',
      paidPiastres: 50000,
      receiveStockNow: true,
      notes: '',
      items: [{ ingredientId: beans.id, quantity: 2000, unitCostPiastres: 150 }], // 300,000 piastres total
    });

    const createdInv = afterInv.invoices[0] as { id: string };
    // Calling receivePurchaseInvoiceStock again MUST NOT increase stock twice
    const secondReceive = receivePurchaseInvoiceStock(db, boot.employee, createdInv.id);
    expect(secondReceive.alreadyReceived).toBe(true);

    const invAfter = listInventoryState(db, boot.branchId);
    const beansAfter = (invAfter.ingredients as Array<{ id: string; physical_qty: number }>).find(
      (i) => i.id === beans.id
    )!;
    expect(beansAfter.physical_qty).toBe(beans.physical_qty + 2000);

    // Supplier debt = 300,000 - 50,000 = 250,000
    const supAfter = secondReceive.state.suppliers.find((s) => (s as { id: string }).id === supplier.id) as {
      balance_due_piastres: number;
    };
    expect(supAfter.balance_due_piastres).toBe(250000);

    const paidState = recordSupplierPayment(db, boot.employee, {
      invoiceId: createdInv.id,
      amountPiastres: 100000,
      method: 'bank_transfer',
      notes: 'Partial settlement',
    });
    const supFinal = paidState.suppliers.find((s) => (s as { id: string }).id === supplier.id) as {
      balance_due_piastres: number;
    };
    expect(supFinal.balance_due_piastres).toBe(150000);

    // Stock adjustment / wastage tracks discrepancy cleanly
    adjustIngredientStock(db, boot.employee, {
      ingredientId: beans.id,
      movementType: 'stock_count_variance',
      quantityDelta: -50,
      reason: 'Physical shelf count check',
      location: 'main_store',
      overridePin: '1234',
    });
    const beansCounted = (
      listInventoryState(db, boot.branchId).ingredients as Array<{
        id: string;
        theoretical_qty: number;
        physical_qty: number;
      }>
    ).find((i) => i.id === beans.id)!;
    expect(beansCounted.physical_qty).toBe(beansAfter.physical_qty - 50);
    expect(beansCounted.theoretical_qty).toBe(beansAfter.physical_qty);

    db.close();
  });

  it('supports table transfer, merge, and bill splitting', async () => {
    const db = openDatabase(':memory:');
    runMigrations(db);
    const boot = bootstrapOwnerAccount(db, {
      organizationName: 'Momento',
      branchName: 'Main',
      ownerFullName: 'Owner',
      username: 'owner',
      password: 'Password1234',
      pin: '1234',
    });
    seedOptionalDevCafeData(db, boot.organizationId, boot.branchId);

    const tables = listTables(db, boot.branchId) as Array<{ id: string; name: string }>;
    const t1 = tables[0];
    const t2 = tables[1];
    const t3 = tables[2];
    const menu = getMenuCatalog(db, boot.branchId);
    const p1 = menu.products[0];
    const p2 = menu.products[3];

    const o1 = createOrder(db, boot.employee, {
      idempotencyKey: crypto.randomUUID(),
      orderType: 'dine_in',
      tableId: t1.id,
      notes: '',
      discountType: 'none',
      discountValue: 0,
      hold: false,
      sendToKitchen: true,
      items: [{ productId: p1.id, modifierIds: [], quantity: 1, notes: '' }],
    });

    // Transfer T1 -> T2
    const afterTransfer = transferTableOrder(db, boot.employee, t1.id, t2.id) as Array<{
      id: string;
      active_order_id: string | null;
    }>;
    expect(afterTransfer.find((t) => t.id === t1.id)?.active_order_id).toBeNull();
    expect(afterTransfer.find((t) => t.id === t2.id)?.active_order_id).toBe(String(o1.order.id));

    // Create order on T3 and merge T3 -> T2
    createOrder(db, boot.employee, {
      idempotencyKey: crypto.randomUUID(),
      orderType: 'dine_in',
      tableId: t3.id,
      notes: '',
      discountType: 'none',
      discountValue: 0,
      hold: false,
      sendToKitchen: true,
      items: [{ productId: p2.id, modifierIds: [], quantity: 1, notes: '' }],
    });

    const afterMerge = mergeTableOrders(db, boot.employee, t3.id, t2.id) as Array<{
      id: string;
      active_order_total: number | null;
    }>;
    const mergedT2 = afterMerge.find((t) => t.id === t2.id)!;
    expect(mergedT2.active_order_total).toBe(p1.basePricePiastres + p2.basePricePiastres);

    // Split one item onto a separate bill
    const mergedItems = db
      .prepare('SELECT id FROM order_items WHERE order_id = ?')
      .all(String(o1.order.id)) as Array<{ id: string }>;
    expect(mergedItems.length).toBe(2);

    const splitRes = splitOrderItemsToNewBill(db, boot.employee, String(o1.order.id), [mergedItems[1].id]);
    const splitPay = await payOrder(db, boot.employee, splitRes.splitOrderId, {
      idempotencyKey: crypto.randomUUID(),
      payments: [{ method: 'card', amountPiastres: p2.basePricePiastres }],
      allowPartial: false,
    });
    expect(splitPay.orderDetails.order.status).toBe('completed');

    db.close();
  });
});
