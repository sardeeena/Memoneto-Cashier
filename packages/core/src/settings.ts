import type { SqliteDatabase } from '@momento/database';
import type { AuthEmployee, OrganizationBranchSettings } from '@momento/domain';
import { recordAuditEvent } from '@momento/auth';
import { enqueueOutboxEvent } from '@momento/sync';

interface BranchSettingsRow {
  organization_id: string;
  organization_name: string;
  branch_id: string;
  branch_name: string;
  currency: 'EGP';
  timezone: 'Africa/Cairo';
  default_language: 'en' | 'ar';
  tax_bps: number;
  tax_inclusive: number;
  tax_label_en: string;
  tax_label_ar: string;
  service_charge_bps: number;
  allow_partial_payments: number;
  receipt_width_mm: 58 | 80;
  receipt_header_en: string;
  receipt_header_ar: string;
  receipt_footer_en: string;
  receipt_footer_ar: string;
  printer_mode: 'simulator' | 'windows_usb';
  printer_target: string;
  egypt_ereceipt_enabled: number;
  loyalty_piastres_per_point: number;
  loyalty_point_value_piastres: number;
  backup_retention_days: number;
}

export function getBranchSettings(db: SqliteDatabase, branchId: string): OrganizationBranchSettings {
  const row = db
    .prepare(
      `SELECT
         o.id as organization_id, o.name as organization_name, o.currency, o.timezone,
         b.id as branch_id, b.name as branch_name, b.default_language, b.tax_bps, b.tax_inclusive,
         b.tax_label_en, b.tax_label_ar, b.service_charge_bps, b.allow_partial_payments,
         b.receipt_width_mm, b.receipt_header_en, b.receipt_header_ar,
         b.receipt_footer_en, b.receipt_footer_ar, b.printer_mode, b.printer_target,
         b.egypt_ereceipt_enabled, b.loyalty_piastres_per_point, b.loyalty_point_value_piastres,
         b.backup_retention_days
       FROM branches b
       JOIN organizations o ON o.id = b.organization_id
       WHERE b.id = ?`
    )
    .get(branchId) as BranchSettingsRow | undefined;

  if (!row) throw new Error('Branch settings not found');

  return {
    organizationId: row.organization_id,
    organizationName: row.organization_name,
    branchId: row.branch_id,
    branchName: row.branch_name,
    currency: row.currency,
    timezone: row.timezone,
    defaultLanguage: row.default_language,
    taxBps: row.tax_bps,
    taxInclusive: row.tax_inclusive === 1,
    taxLabelEn: row.tax_label_en,
    taxLabelAr: row.tax_label_ar,
    serviceChargeBps: row.service_charge_bps,
    allowPartialPayments: row.allow_partial_payments === 1,
    receiptWidthMm: row.receipt_width_mm,
    receiptHeaderEn: row.receipt_header_en,
    receiptHeaderAr: row.receipt_header_ar,
    receiptFooterEn: row.receipt_footer_en,
    receiptFooterAr: row.receipt_footer_ar,
    printerMode: row.printer_mode,
    printerTarget: row.printer_target,
    egyptEReceiptEnabled: row.egypt_ereceipt_enabled === 1,
    loyaltyPiastresPerPoint: row.loyalty_piastres_per_point,
    loyaltyPointValuePiastres: row.loyalty_point_value_piastres,
    backupRetentionDays: row.backup_retention_days,
  };
}

export function updateBranchSettings(
  db: SqliteDatabase,
  actor: AuthEmployee,
  patch: Partial<OrganizationBranchSettings>
): OrganizationBranchSettings {
  const now = new Date().toISOString();
  if (patch.organizationName) {
    db.prepare('UPDATE organizations SET name = ? WHERE id = ?').run(patch.organizationName, actor.organizationId);
  }

  const current = getBranchSettings(db, actor.branchId);
  const next = { ...current, ...patch };

  db.prepare(
    `UPDATE branches SET
       name = ?, default_language = ?, tax_bps = ?, tax_inclusive = ?,
       tax_label_en = ?, tax_label_ar = ?, service_charge_bps = ?, allow_partial_payments = ?,
       receipt_width_mm = ?, receipt_header_en = ?, receipt_header_ar = ?,
       receipt_footer_en = ?, receipt_footer_ar = ?, printer_mode = ?, printer_target = ?,
       egypt_ereceipt_enabled = ?, loyalty_piastres_per_point = ?, loyalty_point_value_piastres = ?,
       backup_retention_days = ?, updated_at = ?
     WHERE id = ? AND organization_id = ?`
  ).run(
    next.branchName,
    next.defaultLanguage,
    next.taxBps,
    next.taxInclusive ? 1 : 0,
    next.taxLabelEn,
    next.taxLabelAr,
    next.serviceChargeBps,
    next.allowPartialPayments ? 1 : 0,
    next.receiptWidthMm,
    next.receiptHeaderEn,
    next.receiptHeaderAr,
    next.receiptFooterEn,
    next.receiptFooterAr,
    next.printerMode,
    next.printerTarget,
    next.egyptEReceiptEnabled ? 1 : 0,
    next.loyaltyPiastresPerPoint,
    next.loyaltyPointValuePiastres,
    next.backupRetentionDays,
    now,
    actor.branchId,
    actor.organizationId
  );

  recordAuditEvent(db, {
    organizationId: actor.organizationId,
    branchId: actor.branchId,
    employeeId: actor.id,
    action: 'settings.updated',
    entityType: 'branch',
    entityId: actor.branchId,
    details: patch as Record<string, unknown>,
  });

  enqueueOutboxEvent(db, {
    idempotencyKey: `settings-${actor.branchId}-${now}`,
    organizationId: actor.organizationId,
    branchId: actor.branchId,
    aggregateType: 'branch',
    aggregateId: actor.branchId,
    eventType: 'branch.settings_updated',
    payload: next as unknown as Record<string, unknown>,
  });

  return getBranchSettings(db, actor.branchId);
}
