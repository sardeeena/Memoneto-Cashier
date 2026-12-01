import { NextRequest, NextResponse } from 'next/server';
import { handleApiError, requireApiAuth } from '@/lib/server/api-context';
import {
  createDatabaseBackup,
  pruneExpiredBackups,
  rotateBackupEncryptionKey,
  seedOptionalDevCafeData,
  verifyAndRestoreBackup,
} from '@momento/database';
import { approveLanDevice, listBranchDevices, revokeLanDevice } from '@momento/auth';
import {
  getBranchSettings,
  getEgyptianCafeStarterCatalogue,
  importCatalogueBundle,
  type CatalogueBundleInput,
  updateBranchSettings,
} from '@momento/core';
import { updateSettingsSchema } from '@momento/validation';
import { createPrinterAdapter, enqueueAndDispatchPrintJob } from '@momento/printing';
import { getSyncSummary, processOutboxBatch, retryDeadLetterEvent, SupabaseCloudSyncTransport } from '@momento/sync';
import { resolveServerNetworkConfig } from '@/apps/local-server/src/network';

export async function GET(req: NextRequest) {
  try {
    const { db, actor } = requireApiAuth(req, 'admin:settings');
    const settings = getBranchSettings(db, actor.branchId);
    const adapter = createPrinterAdapter(settings.printerMode, settings.printerTarget);
    const printerStatus = await adapter.detectConnection();
    const netCfg = resolveServerNetworkConfig();
    const backups = db
      .prepare('SELECT * FROM backup_records WHERE branch_id = ? ORDER BY created_at DESC LIMIT 20')
      .all(actor.branchId);
    const auditLogs = db
      .prepare(
        `SELECT a.*, e.full_name as actor_name
         FROM audit_events a
         LEFT JOIN employees e ON e.id = a.employee_id
         WHERE a.branch_id = ?
         ORDER BY a.created_at DESC LIMIT 40`
      )
      .all(actor.branchId);

    return NextResponse.json({
      settings,
      printerStatus,
      network: {
        mode: netCfg.mode,
        bindHost: netCfg.bindHost,
        port: netCfg.port,
        allowedSubnets: netCfg.allowedSubnets,
        requireDeviceApproval: netCfg.requireDeviceApproval,
        lanUrls: netCfg.lanUrls,
      },
      devices: listBranchDevices(db, actor.branchId),
      sync: getSyncSummary(db, actor.branchId),
      backups,
      auditLogs,
    });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const action = String(body.action || '');

    if (action === 'update_settings') {
      const { db, actor } = requireApiAuth(req, 'admin:settings');
      const parsed = updateSettingsSchema.parse(body.settings || body);
      return NextResponse.json({ settings: updateBranchSettings(db, actor, parsed) });
    }

    if (action === 'approve_device') {
      const { db, actor } = requireApiAuth(req, 'admin:settings');
      return NextResponse.json({ devices: approveLanDevice(db, actor, String(body.deviceId)) });
    }

    if (action === 'revoke_device') {
      const { db, actor } = requireApiAuth(req, 'admin:settings');
      return NextResponse.json({ devices: revokeLanDevice(db, actor, String(body.deviceId)) });
    }

    if (action === 'test_print') {
      const { db, actor } = requireApiAuth(req, 'admin:settings');
      const settings = getBranchSettings(db, actor.branchId);
      const printJob = await enqueueAndDispatchPrintJob(db, {
        organizationId: actor.organizationId,
        branchId: actor.branchId,
        jobType: 'receipt',
        targetId: 'diagnostic-test',
        isReprint: false,
        widthMm: settings.receiptWidthMm,
        payloadText: `MOMENTO PRINTER DIAGNOSTIC\nBranch: ${settings.branchName}\nWidth: ${settings.receiptWidthMm}mm\nMode: ${settings.printerMode}\nTarget: ${settings.printerTarget}\nTime: ${new Date().toISOString()}`,
        printerMode: settings.printerMode,
        printerTarget: settings.printerTarget,
        simulateFailure: Boolean(body.simulateFailure),
      });
      return NextResponse.json({ printJob });
    }

    if (action === 'sync_run') {
      const { db, actor } = requireApiAuth(req, 'admin:sync');
      const transport = new SupabaseCloudSyncTransport();
      const result = await processOutboxBatch(db, transport, { branchId: actor.branchId });
      return NextResponse.json({ result, sync: getSyncSummary(db, actor.branchId) });
    }

    if (action === 'retry_dlq') {
      const { db, actor } = requireApiAuth(req, 'admin:sync');
      const retried = retryDeadLetterEvent(db, actor.branchId, String(body.deadLetterId));
      return NextResponse.json({ retried, sync: getSyncSummary(db, actor.branchId) });
    }

    if (action === 'create_backup') {
      const { db, actor } = requireApiAuth(req, 'admin:backups');
      const settings = getBranchSettings(db, actor.branchId);
      const backup = await createDatabaseBackup({
        db,
        organizationId: actor.organizationId,
        branchId: actor.branchId,
        backupType: 'manual',
      });
      const pruned = pruneExpiredBackups(db, actor.branchId, settings.backupRetentionDays);
      return NextResponse.json({ backup, pruned });
    }

    if (action === 'verify_restore') {
      const { db, actor } = requireApiAuth(req, 'admin:backups');
      const rec = db
        .prepare('SELECT * FROM backup_records WHERE id = ? AND branch_id = ?')
        .get(String(body.backupId), actor.branchId) as
        | { file_path: string; sha256_checksum: string }
        | undefined;
      if (!rec) return NextResponse.json({ error: 'Backup record not found' }, { status: 404 });
      const res = verifyAndRestoreBackup({
        backupFilePath: rec.file_path,
        expectedSha256: rec.sha256_checksum,
        targetDbPath: `${rec.file_path}.verified-restore.sqlite`,
      });
      return NextResponse.json({ verified: res.integrityOk, testedPath: res.restoredTo });
    }

    if (action === 'rotate_backup_key') {
      const { db, actor } = requireApiAuth(req, 'admin:backups');
      const rec = db
        .prepare('SELECT id FROM backup_records WHERE id = ? AND branch_id = ?')
        .get(String(body.backupId), actor.branchId) as { id: string } | undefined;
      if (!rec) return NextResponse.json({ error: 'Backup record not found' }, { status: 404 });
      const rotated = rotateBackupEncryptionKey({
        db,
        backupId: rec.id,
        oldSecret: String(body.oldSecret || ''),
        newSecret: String(body.newSecret || ''),
      });
      return NextResponse.json({ rotated });
    }

    if (action === 'import_starter_catalogue') {
      const { db, actor } = requireApiAuth(req, 'admin:settings');
      const opts = (body.options || {}) as Partial<CatalogueBundleInput['options']>;
      const bundle = getEgyptianCafeStarterCatalogue(opts);
      return NextResponse.json(importCatalogueBundle(db, actor, bundle));
    }

    if (action === 'dev_seed') {
      const { db, actor } = requireApiAuth(req, 'admin:settings');
      return NextResponse.json(seedOptionalDevCafeData(db, actor.organizationId, actor.branchId));
    }

    return NextResponse.json({ error: `Unsupported admin action: ${action}` }, { status: 400 });
  } catch (err) {
    return handleApiError(err);
  }
}
