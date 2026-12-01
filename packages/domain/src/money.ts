/**
 * MOMENTO Monetary Arithmetic Engine
 * All financial values are stored and calculated strictly as integer minor units (piastres).
 * 1 EGP = 100 piastres. Floating-point arithmetic is never used for monetary totals.
 */

export type Piastres = number; // Integer minor units (1 EGP = 100 piastres)

export function assertSafeIntegerPiastres(value: number, label = 'amount'): Piastres {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`Monetary value for ${label} must be a safe integer (piastres), received: ${value}`);
  }
  return value;
}

/**
 * Parses a decimal EGP string (e.g. "45.50") into integer piastres without float drift.
 */
export function parseEgpToPiastres(input: string | number): Piastres {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new Error('Invalid monetary number');
    return Math.round(input * 100);
  }
  const trimmed = input.trim();
  if (!/^-?\d+(\.\d{1,2})?$/.test(trimmed)) {
    throw new Error(`Invalid EGP monetary format: "${input}"`);
  }
  const negative = trimmed.startsWith('-');
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [wholePart, fracPart = ''] = unsigned.split('.');
  const paddedFrac = (fracPart + '00').slice(0, 2);
  const piastres = Number(wholePart) * 100 + Number(paddedFrac);
  return negative ? -piastres : piastres;
}

export function formatPiastres(piastres: Piastres, locale: 'en' | 'ar' = 'en'): string {
  const safe = assertSafeIntegerPiastres(piastres, 'formatPiastres');
  const negative = safe < 0;
  const abs = Math.abs(safe);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  const wholeFormatted = whole.toLocaleString('en-US');
  const fracStr = String(frac).padStart(2, '0');
  const currency = locale === 'ar' ? 'ج.م' : 'EGP';
  return `${negative ? '-' : ''}${wholeFormatted}.${fracStr} ${currency}`;
}

export function formatPiastresPlain(piastres: Piastres): string {
  const safe = assertSafeIntegerPiastres(piastres, 'formatPiastresPlain');
  const negative = safe < 0;
  const abs = Math.abs(safe);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  return `${negative ? '-' : ''}${whole}.${String(frac).padStart(2, '0')}`;
}

/**
 * Integer basis-points percentage calculation (10000 bps = 100.00%, 1400 bps = 14.00%).
 * Uses half-up integer division to stay strictly deterministic without IEEE-754 rounding drift.
 */
export function applyBasisPoints(amountPiastres: Piastres, bps: number): Piastres {
  const safeAmount = assertSafeIntegerPiastres(amountPiastres, 'applyBasisPoints.amount');
  const safeBps = assertSafeIntegerPiastres(bps, 'applyBasisPoints.bps');
  if (safeBps === 0 || safeAmount === 0) return 0;
  const sign = safeAmount < 0 ? -1 : 1;
  const absProduct = Math.abs(safeAmount) * Math.abs(safeBps);
  const rounded = Math.floor((absProduct + 5000) / 10000);
  return sign * (safeBps < 0 ? -rounded : rounded);
}

export interface OrderLineCalcInput {
  unitPricePiastres: Piastres;
  variantDeltaPiastres: Piastres;
  modifiersTotalPiastres: Piastres;
  quantity: number;
  lineDiscountPiastres?: Piastres;
}

export interface OrderCalcConfig {
  discountType: 'none' | 'fixed' | 'percent';
  discountValue: number; // fixed = piastres, percent = basis points (0..10000)
  serviceChargeBps: number; // e.g., 0 or 1200 (12%)
  taxBps: number; // configurable, never hardcoded
  taxInclusive: boolean;
}

export interface OrderTotalsResult {
  subtotalPiastres: Piastres;
  discountPiastres: Piastres;
  taxableBasePiastres: Piastres;
  serviceChargePiastres: Piastres;
  taxPiastres: Piastres;
  totalPiastres: Piastres;
}

export function calculateLineTotalPiastres(line: OrderLineCalcInput): Piastres {
  const unit = assertSafeIntegerPiastres(line.unitPricePiastres, 'unitPricePiastres');
  const delta = assertSafeIntegerPiastres(line.variantDeltaPiastres, 'variantDeltaPiastres');
  const mods = assertSafeIntegerPiastres(line.modifiersTotalPiastres, 'modifiersTotalPiastres');
  const qty = assertSafeIntegerPiastres(line.quantity, 'quantity');
  if (qty <= 0) throw new Error('Line quantity must be positive');
  const lineDisc = assertSafeIntegerPiastres(line.lineDiscountPiastres ?? 0, 'lineDiscountPiastres');
  const gross = (unit + delta + mods) * qty;
  return Math.max(0, gross - lineDisc);
}

export function calculateOrderTotals(
  lines: OrderLineCalcInput[],
  config: OrderCalcConfig
): OrderTotalsResult {
  let subtotalPiastres = 0;
  for (const line of lines) {
    subtotalPiastres += calculateLineTotalPiastres(line);
  }

  let discountPiastres = 0;
  if (config.discountType === 'fixed') {
    discountPiastres = Math.min(subtotalPiastres, Math.max(0, assertSafeIntegerPiastres(config.discountValue, 'discountValue')));
  } else if (config.discountType === 'percent') {
    const bps = Math.min(10000, Math.max(0, assertSafeIntegerPiastres(config.discountValue, 'discountBps')));
    discountPiastres = applyBasisPoints(subtotalPiastres, bps);
  }

  const netAfterDiscount = Math.max(0, subtotalPiastres - discountPiastres);
  const serviceChargePiastres = applyBasisPoints(netAfterDiscount, config.serviceChargeBps);
  const taxableBasePiastres = netAfterDiscount + serviceChargePiastres;

  let taxPiastres = 0;
  let totalPiastres = taxableBasePiastres;

  if (config.taxBps > 0) {
    if (config.taxInclusive) {
      // Extract tax component from tax-inclusive price using integer math
      taxPiastres = Math.floor((taxableBasePiastres * config.taxBps + Math.floor((10000 + config.taxBps) / 2)) / (10000 + config.taxBps));
      totalPiastres = taxableBasePiastres;
    } else {
      taxPiastres = applyBasisPoints(taxableBasePiastres, config.taxBps);
      totalPiastres = taxableBasePiastres + taxPiastres;
    }
  }

  return {
    subtotalPiastres,
    discountPiastres,
    taxableBasePiastres,
    serviceChargePiastres,
    taxPiastres,
    totalPiastres,
  };
}
