import { describe, it, expect } from 'vitest';
import {
  applyBasisPoints,
  calculateLineTotalPiastres,
  calculateOrderTotals,
  formatPiastres,
  parseEgpToPiastres,
} from '@momento/domain';
import { openDatabase, runMigrations } from '@momento/database';

describe('Integer Monetary Arithmetic (Piastres)', () => {
  it('parses EGP strings without floating point drift', () => {
    expect(parseEgpToPiastres('19.99')).toBe(1999);
    expect(parseEgpToPiastres('0.10')).toBe(10);
    expect(parseEgpToPiastres('1250')).toBe(125000);
    expect(formatPiastres(1999, 'en')).toBe('19.99 EGP');
    expect(formatPiastres(1999, 'ar')).toBe('19.99 ج.م');
  });

  it('computes deterministic basis-points discounts, service charge, and taxes', () => {
    const line1 = calculateLineTotalPiastres({
      unitPricePiastres: 7500, // 75.00
      variantDeltaPiastres: 1500, // +15.00
      modifiersTotalPiastres: 2000, // +20.00
      quantity: 2,
    });
    expect(line1).toBe(22000); // 110.00 * 2 = 220.00 EGP

    const totals = calculateOrderTotals(
      [
        {
          unitPricePiastres: 7500,
          variantDeltaPiastres: 1500,
          modifiersTotalPiastres: 2000,
          quantity: 2,
        },
      ],
      {
        discountType: 'percent',
        discountValue: 1000, // 10%
        serviceChargeBps: 1200, // 12%
        taxBps: 1400, // 14% configurable test rate
        taxInclusive: false,
      }
    );

    expect(totals.subtotalPiastres).toBe(22000);
    expect(totals.discountPiastres).toBe(2200);
    expect(totals.serviceChargePiastres).toBe(applyBasisPoints(19800, 1200)); // 2376
    expect(totals.taxableBasePiastres).toBe(22176);
    expect(totals.taxPiastres).toBe(applyBasisPoints(22176, 1400)); // 3105
    expect(totals.totalPiastres).toBe(25281);
  });

  it('extracts tax-inclusive component deterministically', () => {
    const totals = calculateOrderTotals(
      [{ unitPricePiastres: 11400, variantDeltaPiastres: 0, modifiersTotalPiastres: 0, quantity: 1 }],
      { discountType: 'none', discountValue: 0, serviceChargeBps: 0, taxBps: 1400, taxInclusive: true }
    );
    expect(totals.totalPiastres).toBe(11400);
    expect(totals.taxPiastres).toBe(1400);
  });
});

describe('SQLite Versioned Migrations', () => {
  it('runs migrations idempotently on a clean database', () => {
    const db = openDatabase(':memory:');
    const first = runMigrations(db);
    expect(first.applied.length).toBeGreaterThanOrEqual(2);

    const second = runMigrations(db);
    expect(second.applied.length).toBe(0);
    expect(second.alreadyApplied.length).toBe(first.applied.length);

    const tables = db
      .prepare(`SELECT name FROM sqlite_master WHERE type='table'`)
      .all() as Array<{ name: string }>;
    const names = new Set(tables.map((t) => t.name));
    for (const required of [
      'organizations',
      'branches',
      'employees',
      'orders',
      'order_items',
      'payments',
      'refunds',
      'preparation_tickets',
      'ingredients',
      'recipes',
      'stock_movements',
      'purchase_invoices',
      'cash_sessions',
      'outbox_events',
      'print_jobs',
      'backup_records',
    ]) {
      expect(names.has(required)).toBe(true);
    }
    db.close();
  });
});
