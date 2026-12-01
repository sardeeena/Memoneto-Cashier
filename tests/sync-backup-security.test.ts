import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  closeDatabase,
  createDatabaseBackup,
  openDatabase,
  runMigrations,
  verifyAndRestoreBackup,
} from '@momento/database';
import { bootstrapOwnerAccount, verifySessionToken } from '@momento/auth';
import { createEmployee, toggleEmployeeActive } from '@momento/core';
import {
  enqueueOutboxEvent,
  getSyncSummary,
  processOutboxBatch,
  retryDeadLetterEvent,
  type CloudSyncTransport,
  type OutboxEventRow,
} from '@momento/sync';
import { buildLocalServer } from '../apps/local-server/src/server';

describe('Offline Sync, Dead-Letter Recovery, Encrypted Backups & Security', () => {
  it('handles offline queuing, retry backoff, dead-lettering, and recovery on reconnect', async () => {
    const db = openDatabase(':memory:');
    runMigrations(db);
    const boot = bootstrapOwnerAccount(db, {
      organizationName: 'Momento Sync',
      branchName: 'HQ',
      ownerFullName: 'Owner',
      username: 'owner',
      password: 'Password1234',
      pin: '1234',
    });

    enqueueOutboxEvent(db, {
      idempotencyKey: 'evt-sync-1',
      organizationId: boot.organizationId,
      branchId: boot.branchId,
      aggregateType: 'order',
      aggregateId: 'ord-1',
      eventType: 'order.created',
      payload: { total: 5000 },
    });

    // Offline transport
    const offlineTransport: CloudSyncTransport = {
      isConfigured: false,
      async pushBatch() {
        return { acknowledgedKeys: [], failed: [] };
      },
    };
    const offRes = await processOutboxBatch(db, offlineTransport, { branchId: boot.branchId });
    expect(offRes.offline).toBe(true);
    expect(getSyncSummary(db, boot.branchId).counts.pending).toBe(1);

    // Conflict transport triggers dead-letter queue
    const conflictTransport: CloudSyncTransport = {
      isConfigured: true,
      async pushBatch(events: OutboxEventRow[]) {
        return {
          acknowledgedKeys: [],
          failed: events.map((e) => ({ idempotencyKey: e.idempotency_key, error: 'Schema conflict', conflict: true })),
        };
      },
    };
    const confRes = await processOutboxBatch(db, conflictTransport, { branchId: boot.branchId });
    expect(confRes.deadLettered).toBe(1);

    const dlqSummary = getSyncSummary(db, boot.branchId);
    expect(dlqSummary.deadLetterCount).toBe(1);
    const dlqId = String((dlqSummary.deadLetters[0] as { id: string }).id);

    // Retry dead letter & sync with online healthy transport
    expect(retryDeadLetterEvent(db, boot.branchId, dlqId)).toBe(true);
    const onlineTransport: CloudSyncTransport = {
      isConfigured: true,
      async pushBatch(events: OutboxEventRow[]) {
        return { acknowledgedKeys: events.map((e) => e.idempotency_key), failed: [] };
      },
    };
    const okRes = await processOutboxBatch(db, onlineTransport, { branchId: boot.branchId, forceAll: true });
    expect(okRes.synced).toBe(1);
    expect(getSyncSummary(db, boot.branchId).counts.synced).toBe(1);

    db.close();
  });

  it('creates encrypted SHA-256 verified SQLite hot backup and restores cleanly', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'momento-bak-'));
    const dbPath = path.join(tmpDir, 'prod.sqlite');
    const restorePath = path.join(tmpDir, 'restored.sqlite');
    const backupDir = path.join(tmpDir, 'backups');

    const db = openDatabase(dbPath);
    runMigrations(db);
    const boot = bootstrapOwnerAccount(db, {
      organizationName: 'Momento Backup Cafe',
      branchName: 'Branch 1',
      ownerFullName: 'Owner',
      username: 'owner',
      password: 'Password1234',
      pin: '1234',
    });

    const meta = await createDatabaseBackup({
      db,
      organizationId: boot.organizationId,
      branchId: boot.branchId,
      backupType: 'manual',
      backupDir,
      encryptionSecret: 'test-backup-encryption-secret',
    });

    expect(meta.encrypted).toBe(true);
    expect(meta.integrityVerified).toBe(true);

    const restored = verifyAndRestoreBackup({
      backupFilePath: meta.filePath,
      expectedSha256: meta.sha256Checksum,
      targetDbPath: restorePath,
      encryptionSecret: 'test-backup-encryption-secret',
    });
    expect(restored.integrityOk).toBe(true);

    const rDb = openDatabase(restorePath);
    const orgRow = rDb.prepare('SELECT name FROM organizations').get() as { name: string };
    expect(orgRow.name).toBe('Momento Backup Cafe');

    closeDatabase(dbPath);
    closeDatabase(restorePath);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('revokes sessions immediately on employee disable and enforces Fastify RBAC routes', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'momento-srv-'));
    const dbPath = path.join(tmpDir, 'srv.sqlite');
    const { app, db } = buildLocalServer({ dbPath });

    const health = await app.inject({ method: 'GET', url: '/api/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json().initialized).toBe(false);

    const setup = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: {
        organizationName: 'Momento LAN',
        branchName: 'Zamalek',
        ownerFullName: 'Owner',
        username: 'owner',
        password: 'OwnerPassword123',
        pin: '9999',
      },
    });
    expect(setup.statusCode).toBe(201);
    const ownerToken = setup.json().token as string;
    const ownerEmp = setup.json().employee;

    // Create cashier
    createEmployee(db, ownerEmp, {
      fullName: 'Cashier One',
      username: 'cashier1',
      password: 'CashierPassword123',
      pin: '2222',
      role: 'cashier',
      baseSalaryPiastres: 500000,
    });

    const cashierLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { mode: 'pin', pin: '2222' },
    });
    expect(cashierLogin.statusCode).toBe(200);
    const cashierToken = cashierLogin.json().token as string;
    const cashierId = cashierLogin.json().employee.id as string;

    // Cashier cannot access owner financial report (403 Forbidden)
    const forbiddenReport = await app.inject({
      method: 'GET',
      url: '/api/reports/owner',
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    expect(forbiddenReport.statusCode).toBe(403);

    // Owner CAN access owner financial report (200 OK)
    const okReport = await app.inject({
      method: 'GET',
      url: '/api/reports/owner',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(okReport.statusCode).toBe(200);

    // Disabling cashier immediately revokes cashierToken
    toggleEmployeeActive(db, ownerEmp, cashierId, false);
    expect(verifySessionToken(db, cashierToken)).toBeNull();

    const afterDisable = await app.inject({
      method: 'GET',
      url: '/api/pos/bootstrap',
      headers: { authorization: `Bearer ${cashierToken}` },
    });
    expect(afterDisable.statusCode).toBe(401);

    await app.close();
    closeDatabase(dbPath);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    void crypto;
  });
});
