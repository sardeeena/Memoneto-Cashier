import type { SqliteDatabase } from '@momento/database';
import { formatPiastresPlain } from '@momento/domain';

export interface OwnerFinancialReport {
  dateRange: { fromIso: string; toIso: string };
  sales: {
    completedOrders: number;
    voidedOrders: number;
    grossSubtotalPiastres: number;
    discountsPiastres: number;
    serviceChargePiastres: number;
    taxPiastres: number;
    totalBilledPiastres: number;
    totalCollectedPiastres: number;
    totalRefundedPiastres: number;
    netCollectedPiastres: number;
    voidedValuePiastres: number;
  };
  paymentMethods: Array<{
    method: string;
    collectedPiastres: number;
    txCount: number;
  }>;
  profitAndCost: {
    estimatedCogsPiastres: number;
    expensesPiastres: number;
    estimatedGrossProfitPiastres: number;
  };
  inventory: {
    totalValuationPiastres: number;
    lowStockCount: number;
    wasteAndDamageCostPiastres: number;
    consumptionByIngredient: Array<{
      ingredientId: string;
      nameEn: string;
      nameAr: string;
      unit: string;
      consumedQty: number;
      estimatedCostPiastres: number;
    }>;
  };
  purchasing: {
    totalPurchasedPiastres: number;
    totalPaidToSuppliersPiastres: number;
    outstandingSupplierDebtPiastres: number;
  };
  cashShifts: Array<{
    id: string;
    status: string;
    openingBalancePiastres: number;
    expectedBalancePiastres: number;
    actualBalancePiastres: number | null;
    variancePiastres: number | null;
    varianceReason: string;
    openedAt: string;
    closedAt: string | null;
  }>;
  attendanceSummary: Array<{
    employeeId: string;
    fullName: string;
    shiftCount: number;
    overtimeMinutes: number;
  }>;
  loyaltySummary: {
    totalPointsIssued: number;
    totalPointsRedeemed: number;
    activeCustomers: number;
  };
}

export function generateOwnerFinancialReport(
  db: SqliteDatabase,
  branchId: string,
  fromIso: string,
  toIso: string
): OwnerFinancialReport {
  const salesRow = db
    .prepare(
      `SELECT
        COUNT(CASE WHEN status IN ('completed', 'partially_paid', 'refunded') THEN 1 END) as completed_orders,
        COUNT(CASE WHEN status = 'cancelled' THEN 1 END) as voided_orders,
        COALESCE(SUM(CASE WHEN status != 'cancelled' THEN subtotal_piastres ELSE 0 END), 0) as gross_subtotal,
        COALESCE(SUM(CASE WHEN status != 'cancelled' THEN discount_piastres ELSE 0 END), 0) as discounts,
        COALESCE(SUM(CASE WHEN status != 'cancelled' THEN service_charge_piastres ELSE 0 END), 0) as service_charge,
        COALESCE(SUM(CASE WHEN status != 'cancelled' THEN tax_piastres ELSE 0 END), 0) as tax,
        COALESCE(SUM(CASE WHEN status != 'cancelled' THEN total_piastres ELSE 0 END), 0) as total_billed,
        COALESCE(SUM(CASE WHEN status != 'cancelled' THEN paid_piastres ELSE 0 END), 0) as total_collected,
        COALESCE(SUM(refunded_piastres), 0) as total_refunded,
        COALESCE(SUM(CASE WHEN status = 'cancelled' THEN total_piastres ELSE 0 END), 0) as voided_value
       FROM orders
       WHERE branch_id = ? AND created_at >= ? AND created_at <= ?`
    )
    .get(branchId, fromIso, toIso) as Record<string, number>;

  const paymentMethods = db
    .prepare(
      `SELECT method, COALESCE(SUM(amount_piastres), 0) as collectedPiastres, COUNT(*) as txCount
       FROM payments
       WHERE branch_id = ? AND created_at >= ? AND created_at <= ?
       GROUP BY method
       ORDER BY collectedPiastres DESC`
    )
    .all(branchId, fromIso, toIso) as Array<{ method: string; collectedPiastres: number; txCount: number }>;

  const expensesRow = db
    .prepare(
      `SELECT COALESCE(SUM(amount_piastres), 0) as total_expenses
       FROM expenses
       WHERE branch_id = ? AND created_at >= ? AND created_at <= ?`
    )
    .get(branchId, fromIso, toIso) as { total_expenses: number };

  const consumptionRows = db
    .prepare(
      `SELECT
         sm.ingredient_id as ingredientId,
         i.name_en as nameEn,
         i.name_ar as nameAr,
         i.unit as unit,
         COALESCE(SUM(ABS(sm.quantity_delta)), 0) as consumedQty,
         COALESCE(SUM(CAST(ROUND(ABS(sm.quantity_delta) * sm.unit_cost_piastres) AS INTEGER)), 0) as estimatedCostPiastres
       FROM stock_movements sm
       JOIN ingredients i ON i.id = sm.ingredient_id
       WHERE sm.branch_id = ? AND sm.movement_type = 'sale_consumption' AND sm.created_at >= ? AND sm.created_at <= ?
       GROUP BY sm.ingredient_id, i.name_en, i.name_ar, i.unit
       ORDER BY estimatedCostPiastres DESC`
    )
    .all(branchId, fromIso, toIso) as OwnerFinancialReport['inventory']['consumptionByIngredient'];

  const estimatedCogsPiastres = consumptionRows.reduce((acc, r) => acc + r.estimatedCostPiastres, 0);

  const wasteRow = db
    .prepare(
      `SELECT COALESCE(SUM(CAST(ROUND(ABS(quantity_delta) * unit_cost_piastres) AS INTEGER)), 0) as waste_cost
       FROM stock_movements
       WHERE branch_id = ? AND movement_type IN ('wastage', 'damage') AND created_at >= ? AND created_at <= ?`
    )
    .get(branchId, fromIso, toIso) as { waste_cost: number };

  const invValRow = db
    .prepare(
      `SELECT
         COALESCE(SUM(CAST(ROUND(physical_qty * cost_per_unit_piastres) AS INTEGER)), 0) as total_val,
         COUNT(CASE WHEN physical_qty <= minimum_level_qty THEN 1 END) as low_stock_cnt
       FROM ingredients WHERE branch_id = ?`
    )
    .get(branchId) as { total_val: number; low_stock_cnt: number };

  const purchaseRow = db
    .prepare(
      `SELECT
         COALESCE(SUM(total_piastres), 0) as total_purchased,
         COALESCE(SUM(paid_piastres), 0) as total_paid
       FROM purchase_invoices
       WHERE branch_id = ? AND created_at >= ? AND created_at <= ?`
    )
    .get(branchId, fromIso, toIso) as { total_purchased: number; total_paid: number };

  const supplierDebtRow = db
    .prepare(`SELECT COALESCE(SUM(balance_due_piastres), 0) as debt FROM suppliers WHERE branch_id = ?`)
    .get(branchId) as { debt: number };

  const cashShifts = db
    .prepare(
      `SELECT
         id, status,
         opening_balance_piastres as openingBalancePiastres,
         expected_balance_piastres as expectedBalancePiastres,
         actual_balance_piastres as actualBalancePiastres,
         variance_piastres as variancePiastres,
         variance_reason as varianceReason,
         opened_at as openedAt,
         closed_at as closedAt
       FROM cash_sessions
       WHERE branch_id = ? AND opened_at >= ? AND opened_at <= ?
       ORDER BY opened_at DESC LIMIT 30`
    )
    .all(branchId, fromIso, toIso) as OwnerFinancialReport['cashShifts'];

  const attendanceSummary = db
    .prepare(
      `SELECT
         e.id as employeeId,
         e.full_name as fullName,
         COUNT(a.id) as shiftCount,
         COALESCE(SUM(a.overtime_minutes), 0) as overtimeMinutes
       FROM employees e
       LEFT JOIN attendance_records a ON a.employee_id = e.id AND a.clock_in_at >= ? AND a.clock_in_at <= ?
       WHERE e.branch_id = ?
       GROUP BY e.id, e.full_name
       ORDER BY e.full_name`
    )
    .all(fromIso, toIso, branchId) as OwnerFinancialReport['attendanceSummary'];

  const loyaltyRow = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN points_delta > 0 THEN points_delta ELSE 0 END), 0) as issued,
         COALESCE(SUM(CASE WHEN points_delta < 0 THEN ABS(points_delta) ELSE 0 END), 0) as redeemed
       FROM loyalty_transactions
       WHERE branch_id = ? AND created_at >= ? AND created_at <= ?`
    )
    .get(branchId, fromIso, toIso) as { issued: number; redeemed: number };

  const activeCustomers = (
    db.prepare(`SELECT COUNT(*) as cnt FROM customers WHERE branch_id = ?`).get(branchId) as { cnt: number }
  ).cnt;

  const netCollectedPiastres = salesRow.total_collected - salesRow.total_refunded;
  const estimatedGrossProfitPiastres = netCollectedPiastres - estimatedCogsPiastres - expensesRow.total_expenses;

  return {
    dateRange: { fromIso, toIso },
    sales: {
      completedOrders: salesRow.completed_orders,
      voidedOrders: salesRow.voided_orders,
      grossSubtotalPiastres: salesRow.gross_subtotal,
      discountsPiastres: salesRow.discounts,
      serviceChargePiastres: salesRow.service_charge,
      taxPiastres: salesRow.tax,
      totalBilledPiastres: salesRow.total_billed,
      totalCollectedPiastres: salesRow.total_collected,
      totalRefundedPiastres: salesRow.total_refunded,
      netCollectedPiastres,
      voidedValuePiastres: salesRow.voided_value,
    },
    paymentMethods,
    profitAndCost: {
      estimatedCogsPiastres,
      expensesPiastres: expensesRow.total_expenses,
      estimatedGrossProfitPiastres,
    },
    inventory: {
      totalValuationPiastres: invValRow.total_val,
      lowStockCount: invValRow.low_stock_cnt,
      wasteAndDamageCostPiastres: wasteRow.waste_cost,
      consumptionByIngredient: consumptionRows,
    },
    purchasing: {
      totalPurchasedPiastres: purchaseRow.total_purchased,
      totalPaidToSuppliersPiastres: purchaseRow.total_paid,
      outstandingSupplierDebtPiastres: supplierDebtRow.debt,
    },
    cashShifts,
    attendanceSummary,
    loyaltySummary: {
      totalPointsIssued: loyaltyRow.issued,
      totalPointsRedeemed: loyaltyRow.redeemed,
      activeCustomers,
    },
  };
}

function escapeCsvCell(value: string | number): string {
  const s = String(value);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportOwnerReportCsv(report: OwnerFinancialReport): string {
  const rows: string[][] = [
    ['MOMENTO Financial Report (EGP)', `${report.dateRange.fromIso} to ${report.dateRange.toIso}`],
    [],
    ['Metric', 'Value (EGP)'],
    ['Completed Orders', String(report.sales.completedOrders)],
    ['Voided Orders', String(report.sales.voidedOrders)],
    ['Gross Subtotal', formatPiastresPlain(report.sales.grossSubtotalPiastres)],
    ['Discounts', formatPiastresPlain(report.sales.discountsPiastres)],
    ['Service Charge', formatPiastresPlain(report.sales.serviceChargePiastres)],
    ['Tax', formatPiastresPlain(report.sales.taxPiastres)],
    ['Total Collected', formatPiastresPlain(report.sales.totalCollectedPiastres)],
    ['Total Refunded', formatPiastresPlain(report.sales.totalRefundedPiastres)],
    ['Net Collected', formatPiastresPlain(report.sales.netCollectedPiastres)],
    ['Estimated COGS', formatPiastresPlain(report.profitAndCost.estimatedCogsPiastres)],
    ['Operating Expenses', formatPiastresPlain(report.profitAndCost.expensesPiastres)],
    ['Estimated Gross Profit', formatPiastresPlain(report.profitAndCost.estimatedGrossProfitPiastres)],
    ['Inventory Valuation', formatPiastresPlain(report.inventory.totalValuationPiastres)],
    ['Waste & Damage Cost', formatPiastresPlain(report.inventory.wasteAndDamageCostPiastres)],
    ['Supplier Purchases', formatPiastresPlain(report.purchasing.totalPurchasedPiastres)],
    ['Outstanding Supplier Debt', formatPiastresPlain(report.purchasing.outstandingSupplierDebtPiastres)],
    [],
    ['Payment Method', 'Collected (EGP)', 'Transactions'],
    ...report.paymentMethods.map((pm) => [pm.method, formatPiastresPlain(pm.collectedPiastres), String(pm.txCount)]),
    [],
    ['Ingredient Consumption', 'Unit', 'Quantity', 'Estimated Cost (EGP)'],
    ...report.inventory.consumptionByIngredient.map((ing) => [
      ing.nameEn,
      ing.unit,
      String(ing.consumedQty),
      formatPiastresPlain(ing.estimatedCostPiastres),
    ]),
  ];

  // UTF-8 BOM ensures Excel opens Arabic & English cleanly
  return '\uFEFF' + rows.map((r) => r.map(escapeCsvCell).join(',')).join('\r\n');
}
