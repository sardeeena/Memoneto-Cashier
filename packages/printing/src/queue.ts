import crypto from 'node:crypto';
import type { SqliteDatabase } from '@momento/database';
import { buildEscPosPayload } from './escpos';
import { createPrinterAdapter } from './adapters';

export interface PrintJobRecord {
  id: string;
  jobType: 'receipt' | 'kitchen_ticket';
  targetId: string;
  isReprint: boolean;
  widthMm: 58 | 80;
  status: 'queued' | 'printed' | 'failed';
  adapterUsed: string;
  hardwareVerified: boolean;
  payloadText: string;
  escposBase64: string;
  manualConfirmed: boolean;
  errorMessage: string;
  createdAt: string;
  printedAt: string | null;
}

export async function enqueueAndDispatchPrintJob(
  db: SqliteDatabase,
  params: {
    organizationId: string;
    branchId: string;
    jobType: 'receipt' | 'kitchen_ticket';
    targetId: string;
    isReprint: boolean;
    widthMm: 58 | 80;
    payloadText: string;
    openCashDrawer?: boolean;
    printerMode: 'simulator' | 'windows_usb';
    printerTarget: string;
    simulateFailure?: boolean;
  }
): Promise<PrintJobRecord> {
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const escposBuf = buildEscPosPayload(params.payloadText, params.openCashDrawer ?? false);
  const escposBase64 = escposBuf.toString('base64');

  const adapter = createPrinterAdapter(
    params.printerMode,
    params.printerTarget,
    params.simulateFailure ?? false
  );

  let status: 'queued' | 'printed' | 'failed' = 'queued';
  let errorMessage = '';
  let printedAt: string | null = null;
  let adapterUsed = adapter.name;
  let hardwareVerified = adapter.hardwareVerified;

  try {
    const result = await adapter.sendRaw(escposBuf);
    adapterUsed = result.adapterUsed;
    hardwareVerified = result.hardwareVerified;
    if (result.success) {
      status = 'printed';
      printedAt = new Date().toISOString();
    } else {
      status = 'failed';
      errorMessage = result.errorMessage ?? 'Print dispatch failed';
    }
  } catch (err) {
    status = 'failed';
    errorMessage = err instanceof Error ? err.message : 'Unexpected print adapter exception';
  }

  db.prepare(
    `INSERT INTO print_jobs (id, organization_id, branch_id, job_type, target_id, is_reprint, width_mm, status, adapter_used, hardware_verified, payload_text, escpos_base64, manual_confirmed, error_message, created_at, printed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
  ).run(
    id,
    params.organizationId,
    params.branchId,
    params.jobType,
    params.targetId,
    params.isReprint ? 1 : 0,
    params.widthMm,
    status,
    adapterUsed,
    hardwareVerified ? 1 : 0,
    params.payloadText,
    escposBase64,
    errorMessage,
    createdAt,
    printedAt
  );

  return {
    id,
    jobType: params.jobType,
    targetId: params.targetId,
    isReprint: params.isReprint,
    widthMm: params.widthMm,
    status,
    adapterUsed,
    hardwareVerified,
    payloadText: params.payloadText,
    escposBase64,
    manualConfirmed: false,
    errorMessage,
    createdAt,
    printedAt,
  };
}

export function confirmManualPrint(db: SqliteDatabase, branchId: string, printJobId: string): void {
  db.prepare(
    `UPDATE print_jobs SET manual_confirmed = 1 WHERE id = ? AND branch_id = ?`
  ).run(printJobId, branchId);
}
