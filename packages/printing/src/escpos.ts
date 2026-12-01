import { formatCairoDateTime, formatPiastres, type Piastres } from '@momento/domain';

export interface ReceiptTemplateInput {
  widthMm: 58 | 80;
  headerEn: string;
  headerAr: string;
  footerEn: string;
  footerAr: string;
  branchName: string;
  orderNumber: string;
  orderType: string;
  tableName?: string;
  cashierName: string;
  createdAtIso: string;
  isReprint: boolean;
  items: Array<{
    nameEn: string;
    nameAr: string;
    variantEn?: string;
    modifiersText?: string;
    quantity: number;
    lineTotalPiastres: Piastres;
  }>;
  subtotalPiastres: Piastres;
  discountPiastres: Piastres;
  serviceChargePiastres: Piastres;
  taxLabelEn: string;
  taxPiastres: Piastres;
  totalPiastres: Piastres;
  payments: Array<{ method: string; amountPiastres: Piastres; tenderedPiastres?: Piastres; changePiastres?: Piastres }>;
  openCashDrawer?: boolean;
}

export interface KitchenTicketInput {
  widthMm: 58 | 80;
  orderNumber: string;
  orderType: string;
  tableName?: string;
  station: string;
  createdAtIso: string;
  isReprint: boolean;
  notes?: string;
  items: Array<{
    nameEn: string;
    nameAr: string;
    variantEn?: string;
    modifiersText?: string;
    notes?: string;
    quantity: number;
  }>;
}

const ESC = 0x1b;
const GS = 0x1d;

function padRow(left: string, right: string, cols: number): string {
  const maxLeft = Math.max(4, cols - right.length - 1);
  const clippedLeft = left.length > maxLeft ? left.slice(0, maxLeft) : left;
  const spaces = Math.max(1, cols - clippedLeft.length - right.length);
  return `${clippedLeft}${' '.repeat(spaces)}${right}`;
}

function centerLine(text: string, cols: number): string {
  if (text.length >= cols) return text.slice(0, cols);
  const pad = Math.floor((cols - text.length) / 2);
  return `${' '.repeat(pad)}${text}`;
}

export function renderReceiptText(input: ReceiptTemplateInput): string {
  const cols = input.widthMm === 58 ? 32 : 48;
  const sep = '-'.repeat(cols);
  const lines: string[] = [];

  if (input.isReprint) {
    lines.push(centerLine('*** REPRINT / نسخة مكررة ***', cols));
    lines.push(sep);
  }

  lines.push(centerLine(input.headerEn, cols));
  if (input.headerAr && input.headerAr !== input.headerEn) {
    lines.push(centerLine(input.headerAr, cols));
  }
  lines.push(centerLine(input.branchName, cols));
  lines.push(sep);
  lines.push(padRow(`Order: ${input.orderNumber}`, input.orderType.toUpperCase(), cols));
  if (input.tableName) {
    lines.push(`Table: ${input.tableName}`);
  }
  lines.push(`Cashier: ${input.cashierName}`);
  lines.push(`Time (Cairo): ${formatCairoDateTime(input.createdAtIso, 'en')}`);
  lines.push(sep);

  for (const item of input.items) {
    const label = `${item.quantity}x ${item.nameEn}${item.variantEn ? ` (${item.variantEn})` : ''}`;
    const price = formatPiastres(item.lineTotalPiastres, 'en');
    lines.push(padRow(label, price, cols));
    if (item.modifiersText) {
      lines.push(`   + ${item.modifiersText}`);
    }
  }

  lines.push(sep);
  lines.push(padRow('Subtotal', formatPiastres(input.subtotalPiastres, 'en'), cols));
  if (input.discountPiastres > 0) {
    lines.push(padRow('Discount', `-${formatPiastres(input.discountPiastres, 'en')}`, cols));
  }
  if (input.serviceChargePiastres > 0) {
    lines.push(padRow('Service Charge', formatPiastres(input.serviceChargePiastres, 'en'), cols));
  }
  if (input.taxPiastres > 0) {
    lines.push(padRow(input.taxLabelEn || 'Tax', formatPiastres(input.taxPiastres, 'en'), cols));
  }
  lines.push(padRow('TOTAL', formatPiastres(input.totalPiastres, 'en'), cols));
  lines.push(sep);

  for (const p of input.payments) {
    lines.push(padRow(`Paid (${p.method.toUpperCase()})`, formatPiastres(p.amountPiastres, 'en'), cols));
    if (p.tenderedPiastres && p.tenderedPiastres > 0) {
      lines.push(padRow('  Tendered', formatPiastres(p.tenderedPiastres, 'en'), cols));
    }
    if (p.changePiastres && p.changePiastres > 0) {
      lines.push(padRow('  Change', formatPiastres(p.changePiastres, 'en'), cols));
    }
  }

  lines.push(sep);
  lines.push(centerLine(input.footerEn, cols));
  lines.push(centerLine('Internal POS Receipt - Not ETA e-Receipt', cols));
  return lines.join('\n');
}

export function renderKitchenTicketText(input: KitchenTicketInput): string {
  const cols = input.widthMm === 58 ? 32 : 48;
  const sep = '='.repeat(cols);
  const lines: string[] = [];

  if (input.isReprint) {
    lines.push(centerLine('*** REPRINT TICKET ***', cols));
  }
  lines.push(centerLine(`KITCHEN / ${input.station.toUpperCase()}`, cols));
  lines.push(sep);
  lines.push(padRow(`#${input.orderNumber}`, input.orderType.toUpperCase(), cols));
  if (input.tableName) lines.push(`Table: ${input.tableName}`);
  lines.push(`Time: ${formatCairoDateTime(input.createdAtIso, 'en')}`);
  lines.push(sep);

  for (const item of input.items) {
    lines.push(`${item.quantity}x ${item.nameEn}${item.variantEn ? ` [${item.variantEn}]` : ''}`);
    if (item.modifiersText) lines.push(`   + ${item.modifiersText}`);
    if (item.notes) lines.push(`   NOTE: ${item.notes}`);
  }

  if (input.notes) {
    lines.push(sep);
    lines.push(`ORDER NOTE: ${input.notes}`);
  }
  lines.push(sep);
  return lines.join('\n');
}

export function containsArabicText(text: string): boolean {
  return /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(text);
}

export function buildEscPosPayload(text: string, openCashDrawer = false): Buffer {
  const init = Buffer.from([ESC, 0x40]); // ESC @ Initialize
  // Select PC864 Arabic codepage (22 = 0x16) when Arabic characters are present; standard PC437 otherwise
  const codePageCmd = containsArabicText(text)
    ? Buffer.from([ESC, 0x74, 0x16])
    : Buffer.from([ESC, 0x74, 0x00]);
  const body = Buffer.from(`${text}\n\n\n`, 'utf8');
  const cut = Buffer.from([GS, 0x56, 0x42, 0x00]); // GS V B 0 Partial cut
  const drawerPulse = openCashDrawer
    ? Buffer.from([ESC, 0x70, 0x00, 0x19, 0xfa]) // ESC p m t1 t2
    : Buffer.alloc(0);

  return Buffer.concat([init, codePageCmd, body, cut, drawerPulse]);
}
