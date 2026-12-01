import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import {
  closeDatabase,
  createDatabaseBackup,
  openDatabase,
  pruneExpiredBackups,
  rotateBackupEncryptionKey,
  runMigrations,
  seedOptionalDevCafeData,
  verifyAndRestoreBackup,
} from '@momento/database';
import {
  approveLanDevice,
  authenticateEmployee,
  bootstrapOwnerAccount,
  recoverOwnerCredentials,
  registerLanDevice,
  revokeLanDevice,
  verifyOverridePin,
  verifySessionToken,
} from '@momento/auth';
import { convertIngredientUnit } from '@momento/domain';
import {
  addItemsToOrder,
  createEmployee,
  createOrder,
  createPurchaseInvoice,
  createSupplier,
  deleteSampleCustomer,
  getBranchSettings,
  getEgyptianCafeStarterCatalogue,
  getMenuCatalog,
  importCatalogueBundle,
  listInventoryState,
  listPurchasingState,
  listStaffAndCustomers,
  listTables,
  openCashShift,
  payOrder,
  recordStockCount,
  recordSupplierReturn,
  refundOrder,
  toggleEmployeeActive,
  updateIngredient,
  updateProduct,
  upsertRecipe,
} from '@momento/core';
import { buildEscPosPayload } from '@momento/printing';
import { buildLocalServer } from '../apps/local-server/src/server';
import {
  isAllowedLanOrigin,
  isClientIpAllowed,
  isIpInCidr,
  resolveServerNetworkConfig,
} from '../apps/local-server/src/network';
import {
  ManagedServiceSupervisor,
  redactSensitiveLogLine,
  resolvePersistentAppPaths,
  waitForServiceReady,
} from '../apps/desktop/src/lifecycle';

describe('Security Hardening, Immutability, & Cross-Branch RBAC', () => {
  it('enforces singleton Owner initialization lock under concurrent bootstrap requests', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'momento-setup-lock-'));
    const dbPath = path.join(tmpDir, 'setup.sqlite');
    const { app, db } = buildLocalServer({ dbPath });

    // Direct concurrent bootstrapOwnerAccount calls
    const results = await Promise.allSettled([
      Promise.resolve().then(() =>
        bootstrapOwnerAccount(db, {
          organizationName: 'Cafe One',
          branchName: 'Branch 1',
          ownerFullName: 'Owner One',
          username: 'owner1',
          password: 'Password123!',
          pin: '1111',
        })
      ),
      Promise.resolve().then(() =>
        bootstrapOwnerAccount(db, {
          organizationName: 'Cafe Two',
          branchName: 'Branch 2',
          ownerFullName: 'Owner Two',
          username: 'owner2',
          password: 'Password456!',
          pin: '2222',
        })
      ),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);

    // HTTP /api/auth/setup must return 409 Conflict once initialized
    const conflictRes = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: {
        organizationName: 'Attacker Cafe',
        branchName: 'Rogue',
        ownerFullName: 'Attacker',
        username: 'attacker',
        password: 'Password789!',
        pin: '3333',
      },
    });
    expect(conflictRes.statusCode).toBe(409);

    await app.close();
    closeDatabase(dbPath);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('locks out PIN brute-force attempts after 5 failures and allows offline Owner recovery', () => {
    const db = openDatabase(':memory:');
    runMigrations(db);
    const boot = bootstrapOwnerAccount(db, {
      organizationName: 'Momento Lock',
      branchName: 'HQ',
      ownerFullName: 'Owner',
      username: 'owner',
      password: 'OldPassword123',
      pin: '4321',
    });

    for (let i = 0; i < 4; i++) {
      expect(() =>
        authenticateEmployee(db, {
          mode: 'pin',
          pin: '0000',
          deviceId: 'kiosk-1',
          ipAddress: '192.168.1.20',
          isLoopback: false,
        })
      ).toThrow('INVALID_CREDENTIALS');
    }

    expect(() =>
      authenticateEmployee(db, {
        mode: 'pin',
        pin: '0000',
        deviceId: 'kiosk-1',
        ipAddress: '192.168.1.20',
        isLoopback: false,
      })
    ).toThrow('PIN_LOGIN_LOCKED');

    // Correct PIN is also blocked while rate-limit window is active on that device
    expect(() =>
      authenticateEmployee(db, {
        mode: 'pin',
        pin: '4321',
        deviceId: 'kiosk-1',
        ipAddress: '192.168.1.20',
        isLoopback: false,
      })
    ).toThrow('PIN_LOGIN_LOCKED');

    // Offline recovery updates password + PIN and revokes all active Owner sessions
    expect(verifySessionToken(db, boot.token)).not.toBeNull();
    const rec = recoverOwnerCredentials(db, {
      username: 'owner',
      newPassword: 'RecoveredPassword999!',
      newPin: '8765',
      operatorLabel: 'vitest-cli',
    });
    expect(rec.sessionsRevoked).toBeGreaterThanOrEqual(1);
    expect(verifySessionToken(db, boot.token)).toBeNull();

    const reauth = authenticateEmployee(db, {
      mode: 'password',
      username: 'owner',
      password: 'RecoveredPassword999!',
    });
    expect(reauth.employee.username).toBe('owner');

    const audit = db
      .prepare(`SELECT action FROM audit_events WHERE action = 'auth.owner_recovered_offline'`)
      .get() as { action: string } | undefined;
    expect(audit?.action).toBe('auth.owner_recovered_offline');

    db.close();
  });

  it('blocks cross-branch overrides/staff disabling and protects owner account from modification', () => {
    const db = openDatabase(':memory:');
    runMigrations(db);
    const boot = bootstrapOwnerAccount(db, {
      organizationName: 'Momento MultiBranch',
      branchName: 'Branch A',
      ownerFullName: 'Owner',
      username: 'owner',
      password: 'Password1234',
      pin: '9999',
    });

    const branchBId = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO branches (id, organization_id, name, default_language, receipt_header_en, receipt_header_ar, created_at, updated_at)
       VALUES (?, ?, 'Branch B', 'en', 'Momento B', 'Momento B', ?, ?)`
    ).run(branchBId, boot.organizationId, now, now);

    // Create Branch A manager
    createEmployee(db, boot.employee, {
      fullName: 'Manager A',
      username: 'mgr_a',
      password: 'Password1234',
      pin: '5555',
      role: 'manager',
      baseSalaryPiastres: 800000,
    });

    const mgrAAuth = authenticateEmployee(db, { mode: 'password', username: 'mgr_a', password: 'Password1234' });
    const branchBMgrId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO employees (id, organization_id, branch_id, username, full_name, role_code, password_hash, pin_hash, permissions_json, base_salary_piastres, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 'mgr_b', 'Manager B', 'manager', ?, ?, ?, 0, 1, ?, ?)`
    ).run(branchBMgrId, boot.organizationId, branchBId, 'h', 'h', '["staff:manage"]', now, now);

    // Branch A manager PIN MUST NOT override actions in Branch B
    expect(() =>
      verifyOverridePin(db, boot.organizationId, '5555', 'pos:void', branchBId)
    ).toThrow('INVALID_OVERRIDE_PIN');

    // Owner PIN CAN override org-wide
    const ownerOverride = verifyOverridePin(db, boot.organizationId, '9999', 'pos:void', branchBId);
    expect(ownerOverride.role).toBe('owner');

    // Branch A manager cannot disable Branch B employee
    expect(() => toggleEmployeeActive(db, mgrAAuth.employee, branchBMgrId, false)).toThrow(
      'FORBIDDEN_CROSS_BRANCH'
    );

    // Non-owner cannot disable Owner account
    expect(() => toggleEmployeeActive(db, mgrAAuth.employee, boot.employee.id, false)).toThrow(
      'CANNOT_MODIFY_OWNER_ACCOUNT'
    );

    db.close();
  });

  it('enforces SQLite append-only immutability triggers on audit, payment, refund, and stock movement tables', async () => {
    const db = openDatabase(':memory:');
    runMigrations(db);
    const boot = bootstrapOwnerAccount(db, {
      organizationName: 'Immutable Cafe',
      branchName: 'HQ',
      ownerFullName: 'Owner',
      username: 'owner',
      password: 'Password1234',
      pin: '1234',
    });
    seedOptionalDevCafeData(db, boot.organizationId, boot.branchId);
    openCashShift(db, boot.employee, { openingBalancePiastres: 10000, notes: '' });

    const menu = getMenuCatalog(db, boot.branchId);
    const prod = menu.products[0];
    const ord = createOrder(db, boot.employee, {
      idempotencyKey: crypto.randomUUID(),
      orderType: 'takeaway',
      notes: '',
      discountType: 'none',
      discountValue: 0,
      hold: false,
      sendToKitchen: false,
      items: [{ productId: prod.id, modifierIds: [], quantity: 1, notes: '' }],
    });

    await payOrder(db, boot.employee, String(ord.order.id), {
      idempotencyKey: crypto.randomUUID(),
      payments: [{ method: 'cash', amountPiastres: Number(ord.order.total_piastres) }],
      allowPartial: false,
    });

    refundOrder(db, boot.employee, String(ord.order.id), {
      idempotencyKey: crypto.randomUUID(),
      amountPiastres: 500,
      method: 'cash',
      reason: 'Immutability test refund',
      restoreStock: false,
      overridePin: '1234',
    });

    expect(() =>
      db.prepare('DELETE FROM audit_events').run()
    ).toThrow(/IMMUTABLE_AUDIT_RECORD/);

    expect(() =>
      db.prepare(`UPDATE order_status_history SET reason = 'tampered'`).run()
    ).toThrow(/IMMUTABLE_ORDER_HISTORY/);

    const mvCount = (db.prepare('SELECT COUNT(*) as cnt FROM stock_movements').get() as { cnt: number }).cnt;
    expect(mvCount).toBeGreaterThan(0);
    expect(() =>
      db.prepare('DELETE FROM stock_movements').run()
    ).toThrow(/IMMUTABLE_STOCK_MOVEMENT/);

    expect(() =>
      db.prepare(`UPDATE payments SET amount_piastres = 0`).run()
    ).toThrow(/IMMUTABLE_PAYMENT_RECORD/);

    expect(() =>
      db.prepare(`DELETE FROM refunds`).run()
    ).toThrow(/IMMUTABLE_REFUND_RECORD/);

    db.close();
  });
});

describe('LAN Networking, Device Authorization & Authenticated WebSockets', () => {
  it('validates CIDR allowlists, blocks public bind hosts, and rejects non-LAN origins', () => {
    expect(isIpInCidr('192.168.1.45', '192.168.1.0/24')).toBe(true);
    expect(isIpInCidr('192.168.2.45', '192.168.1.0/24')).toBe(false);
    expect(isClientIpAllowed('8.8.8.8', 'lan')).toBe(false);
    expect(isClientIpAllowed('192.168.1.55', 'localhost')).toBe(false);
    expect(isClientIpAllowed('192.168.1.55', 'lan', ['192.168.1.0/24'])).toBe(true);
    expect(isAllowedLanOrigin('http://192.168.1.10:3000')).toBe(true);
    expect(isAllowedLanOrigin('https://evil.example.com')).toBe(false);

    expect(() =>
      resolveServerNetworkConfig({
        MOMENTO_NETWORK_MODE: 'lan',
        MOMENTO_LOCAL_SERVER_HOST: '8.8.8.8',
      } as unknown as NodeJS.ProcessEnv)
    ).toThrow(/Refusing to bind local server to public IP/);

    const lanCfg = resolveServerNetworkConfig({
      MOMENTO_NETWORK_MODE: 'lan',
      MOMENTO_ALLOWED_SUBNETS: '192.168.10.0/24',
      MOMENTO_LOCAL_SERVER_PORT: '4123',
    } as unknown as NodeJS.ProcessEnv);
    expect(lanCfg.mode).toBe('lan');
    expect(lanCfg.bindHost).toBe('0.0.0.0');
    expect(lanCfg.requireDeviceApproval).toBe(true);
  });

  it('requires LAN device approval when enabled and authenticates branch-scoped WebSocket connections', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'momento-lan-ws-'));
    const dbPath = path.join(tmpDir, 'lan.sqlite');
    const prevApproval = process.env.MOMENTO_REQUIRE_DEVICE_APPROVAL;
    process.env.MOMENTO_REQUIRE_DEVICE_APPROVAL = 'true';

    const { app, db, broadcast } = buildLocalServer({
      dbPath,
      networkConfig: {
        mode: 'lan',
        bindHost: '127.0.0.1',
        port: 0,
        allowedSubnets: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'],
        requireDeviceApproval: true,
        lanUrls: [],
      },
    });

    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const port = Number(new URL(address).port);

    const setup = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: {
        organizationName: 'Momento LAN Cafe',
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

    // Register a new waiter tablet over LAN -> pending approval
    const reg = registerLanDevice(db, {
      deviceId: 'waiter-tab-01',
      name: 'Waiter iPad 1',
      deviceType: 'waiter_tablet',
      ipAddress: '192.168.1.77',
      autoApprove: false,
    });
    expect(reg.isApproved).toBe(false);

    // Unapproved device cannot sign in
    expect(() =>
      authenticateEmployee(db, {
        mode: 'pin',
        pin: '9999',
        deviceId: 'waiter-tab-01',
        deviceToken: reg.deviceToken,
        ipAddress: '192.168.1.77',
        isLoopback: false,
      })
    ).toThrow('DEVICE_NOT_APPROVED');

    // Admin approves device via API -> login succeeds
    const approveRes = await app.inject({
      method: 'POST',
      url: '/api/admin/devices/waiter-tab-01/approve',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(approveRes.statusCode).toBe(200);
    const loginAfterApprove = authenticateEmployee(db, {
      mode: 'pin',
      pin: '9999',
      deviceId: 'waiter-tab-01',
      deviceToken: reg.deviceToken,
      ipAddress: '192.168.1.77',
      isLoopback: false,
    });
    expect(verifySessionToken(db, loginAfterApprove.token)).not.toBeNull();

    // Unauthenticated WebSocket MUST be closed with 4001 after handshake timeout or invalid payload
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      ws.on('open', () => ws.send(JSON.stringify({ type: 'noop' })));
      ws.on('close', (code) => {
        expect(code).toBe(4001);
        resolve();
      });
      ws.on('error', reject);
    });

    // Query-string tokens MUST be rejected with 4001 TOKEN_IN_QUERY_FORBIDDEN
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(ownerToken)}`);
      ws.on('close', (code) => {
        expect(code).toBe(4001);
        resolve();
      });
      ws.on('error', reject);
    });

    // Authenticated WebSocket via Sec-WebSocket-Protocol connects & isolates cross-branch broadcasts
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ['momento-auth', ownerToken]);
      const received: Array<{ event: string }> = [];
      ws.on('message', (data) => {
        try {
          const msg = JSON.parse(data.toString()) as {
            event: string;
            branchId?: string;
            payload?: { ownBranch?: boolean };
          };
          received.push(msg);
          if (msg.event === 'ws:connected') {
            expect(msg.branchId).toBe(ownerEmp.branchId);
            broadcast('order:created', { secret: true }, 'other-branch-id');
            broadcast('order:created', { ownBranch: true }, ownerEmp.branchId);
          } else if (msg.event === 'order:created') {
            expect(received.filter((m) => m.event === 'order:created')).toHaveLength(1);
            expect(msg.payload).toEqual({ ownBranch: true });
            ws.close();
            resolve();
          }
        } catch (err) {
          ws.close();
          reject(err);
        }
      });
      ws.on('error', reject);
    });

    // Post-connect first-frame JSON auth connects, then revoking device closes live socket with 4001
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      let authenticated = false;
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'auth', token: loginAfterApprove.token }));
      });
      ws.on('message', async (data) => {
        const msg = JSON.parse(data.toString()) as { event: string };
        if (msg.event === 'ws:connected') {
          authenticated = true;
          await app.inject({
            method: 'POST',
            url: '/api/admin/devices/waiter-tab-01/revoke',
            headers: { authorization: `Bearer ${ownerToken}` },
          });
        }
      });
      ws.on('close', (code) => {
        expect(authenticated).toBe(true);
        expect(code).toBe(4001);
        resolve();
      });
      ws.on('error', reject);
    });

    expect(verifySessionToken(db, loginAfterApprove.token)).toBeNull();
    void approveLanDevice;
    void revokeLanDevice;

    if (prevApproval === undefined) {
      delete process.env.MOMENTO_REQUIRE_DEVICE_APPROVAL;
    } else {
      process.env.MOMENTO_REQUIRE_DEVICE_APPROVAL = prevApproval;
    }
    await app.close();
    closeDatabase(dbPath);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});

describe('POS Payments (Meeza, Overpayment Guard, Add Items), Units, Stock Count & Supplier Returns', () => {
  it('rejects overpayment, supports Meeza split payment & adding items to existing orders', async () => {
    const db = openDatabase(':memory:');
    runMigrations(db);
    const boot = bootstrapOwnerAccount(db, {
      organizationName: 'Momento POS',
      branchName: 'Maadi',
      ownerFullName: 'Owner',
      username: 'owner',
      password: 'Password1234',
      pin: '1234',
    });
    seedOptionalDevCafeData(db, boot.organizationId, boot.branchId);
    openCashShift(db, boot.employee, { openingBalancePiastres: 0, notes: '' });

    const menu = getMenuCatalog(db, boot.branchId);
    const prod1 = menu.products[0];
    const prod2 = menu.products[1];

    const ord = createOrder(db, boot.employee, {
      idempotencyKey: crypto.randomUUID(),
      orderType: 'takeaway',
      notes: '',
      discountType: 'none',
      discountValue: 0,
      hold: false,
      sendToKitchen: true,
      items: [{ productId: prod1.id, modifierIds: [], quantity: 1, notes: '' }],
    });

    const updatedOrd = addItemsToOrder(db, boot.employee, String(ord.order.id), {
      items: [{ productId: prod2.id, modifierIds: [], quantity: 1, notes: 'Extra hot' }],
      sendToKitchen: true,
    });
    expect(updatedOrd.items.length).toBe(2);
    const total = Number(updatedOrd.order.total_piastres);

    // Overpayment MUST be rejected
    await expect(
      payOrder(db, boot.employee, String(ord.order.id), {
        idempotencyKey: crypto.randomUUID(),
        payments: [{ method: 'meeza', amountPiastres: total + 500 }],
        allowPartial: false,
      })
    ).rejects.toThrow('PAYMENT_EXCEEDS_BALANCE_DUE');

    // Exact Meeza + cash split settles order
    const meezaHalf = Math.floor(total / 2);
    const cashRest = total - meezaHalf;
    const paid = await payOrder(db, boot.employee, String(ord.order.id), {
      idempotencyKey: crypto.randomUUID(),
      payments: [
        { method: 'meeza', amountPiastres: meezaHalf, reference: 'MEEZA-8821' },
        { method: 'cash', amountPiastres: cashRest },
      ],
      allowPartial: false,
    });
    expect(paid.orderDetails.order.status).toBe('completed');

    // Refund via Meeza
    const refunded = refundOrder(db, boot.employee, String(ord.order.id), {
      idempotencyKey: crypto.randomUUID(),
      amountPiastres: meezaHalf,
      method: 'meeza',
      reason: 'Customer return',
      restoreStock: false,
      overridePin: '1234',
    });
    expect(refunded.order.refunded_piastres).toBe(meezaHalf);

    db.close();
  });

  it('converts ingredient units, records physical stock counts, and processes supplier returns', () => {
    expect(convertIngredientUnit(1.5, 'kg', 'g')).toBe(1500);
    expect(convertIngredientUnit(250, 'ml', 'l')).toBe(0.25);
    expect(() => convertIngredientUnit(1, 'kg', 'ml')).toThrow('INCOMPATIBLE_UNITS');

    const db = openDatabase(':memory:');
    runMigrations(db);
    const boot = bootstrapOwnerAccount(db, {
      organizationName: 'Momento Stock',
      branchName: 'HQ',
      ownerFullName: 'Owner',
      username: 'owner',
      password: 'Password1234',
      pin: '1234',
    });
    seedOptionalDevCafeData(db, boot.organizationId, boot.branchId);

    const invStart = listInventoryState(db, boot.branchId);
    const beans = (invStart.ingredients as Array<{ id: string; name_en: string; physical_qty: number }>).find(
      (i) => i.name_en === 'Arabica Espresso Beans'
    )!; // unit is 'g'

    const supState = createSupplier(db, boot.employee, {
      name: 'Cairo Roasters',
      phone: '0100000000',
      email: '',
      notes: '',
    });
    const supplier = supState.suppliers[0] as { id: string };

    // Purchase 2 kg at 40000 piastres/kg => converts to +2000 g in stock, total 80000 piastres
    const afterInv = createPurchaseInvoice(db, boot.employee, {
      idempotencyKey: 'inv-kg-1',
      supplierId: supplier.id,
      invoiceNumber: 'INV-KG-1',
      paidPiastres: 0,
      receiveStockNow: true,
      notes: '',
      items: [{ ingredientId: beans.id, quantity: 2, unit: 'kg', unitCostPiastres: 40000 }],
    });
    const invRow = afterInv.invoices[0] as { id: string; total_piastres: number };
    expect(invRow.total_piastres).toBe(80000);

    const beansAfterPurchase = (
      listInventoryState(db, boot.branchId).ingredients as Array<{ id: string; physical_qty: number }>
    ).find((i) => i.id === beans.id)!;
    expect(beansAfterPurchase.physical_qty).toBe(beans.physical_qty + 2000);

    // Physical stock count adjusts physical_qty & logs stock_counts
    const afterCount = recordStockCount(db, boot.employee, {
      notes: 'Weekly shelf check',
      overridePin: '1234',
      lines: [{ ingredientId: beans.id, countedQty: beansAfterPurchase.physical_qty - 100 }],
    });
    expect(afterCount.stockCounts.length).toBe(1);
    const beansAfterCount = (afterCount.ingredients as Array<{ id: string; physical_qty: number }>).find(
      (i) => i.id === beans.id
    )!;
    expect(beansAfterCount.physical_qty).toBe(beansAfterPurchase.physical_qty - 100);

    // Supplier return of 500 g at 40 piastres/g lowers stock by 500 and reduces supplier debt by 20,000
    const afterReturn = recordSupplierReturn(db, boot.employee, {
      supplierId: supplier.id,
      invoiceId: invRow.id,
      reason: 'Damaged bag',
      overridePin: '1234',
      items: [{ ingredientId: beans.id, quantity: 500, unitCostPiastres: 40 }],
    });
    const supAfterReturn = (
      listPurchasingState(db, boot.branchId).suppliers as Array<{ id: string; balance_due_piastres: number }>
    ).find((s) => s.id === supplier.id)!;
    expect(supAfterReturn.balance_due_piastres).toBe(60000);
    expect(afterReturn.returns.length).toBe(1);

    db.close();
  });
});

describe('Electron Lifecycle, Arabic ESC/POS Codepage & Backup Key Rotation / Retention', () => {
  it('resolves persistent paths outside temp dirs, redacts logs, and verifies service readiness', async () => {
    expect(() => resolvePersistentAppPaths(os.tmpdir())).toThrow(/temporary directory/);

    const base = path.join(os.homedir(), 'momento-appdata-sim');
    const paths = resolvePersistentAppPaths(base);
    expect(paths.dbPath).toBe(path.join(base, 'data', 'momento.sqlite'));
    expect(paths.backupDir).toBe(path.join(base, 'backups'));
    expect(paths.logFilePath).toBe(path.join(base, 'logs', 'desktop.log'));

    const redacted = redactSensitiveLogLine(
      'Authorization: Bearer secret_jwt_token_123 {"password":"MyPassword!","pin":"1234"}'
    );
    expect(redacted).not.toContain('secret_jwt_token_123');
    expect(redacted).not.toContain('MyPassword!');
    expect(redacted).not.toContain('"1234"');

    let attempts = 0;
    await waitForServiceReady('http://127.0.0.1:49999/api/health', {
      intervalMs: 10,
      timeoutMs: 1000,
      fetchImpl: (async () => {
        attempts += 1;
        return new Response('ok', { status: attempts >= 2 ? 200 : 503 });
      }) as typeof fetch,
    });
    expect(attempts).toBe(2);

    const tmpLogDir = fs.mkdtempSync(path.join(os.tmpdir(), 'momento-sup-'));
    const supervisor = new ManagedServiceSupervisor({ logFilePath: path.join(tmpLogDir, 'sup.log') });
    await supervisor.stopAll();
    expect(supervisor.getStatus()).toEqual([]);
    fs.rmSync(tmpLogDir, { recursive: true, force: true });
  });

  it('selects ESC/POS Arabic PC864 codepage when Arabic characters exist and rotates/prunes backups', async () => {
    const arBuf = buildEscPosPayload('فاتورة مومنتو - قهوة عربية', true);
    // ESC @ (1B 40) followed by ESC t 0x16 (1B 74 16)
    expect(arBuf[0]).toBe(0x1b);
    expect(arBuf[1]).toBe(0x40);
    expect(arBuf[2]).toBe(0x1b);
    expect(arBuf[3]).toBe(0x74);
    expect(arBuf[4]).toBe(0x16);

    const enBuf = buildEscPosPayload('MOMENTO RECEIPT', false);
    expect(enBuf[4]).toBe(0x00);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'momento-rot-'));
    const dbPath = path.join(tmpDir, 'main.sqlite');
    const restorePath = path.join(tmpDir, 'restored.sqlite');
    const backupDir = path.join(tmpDir, 'backups');

    const db = openDatabase(dbPath);
    runMigrations(db);
    const boot = bootstrapOwnerAccount(db, {
      organizationName: 'Rotate Cafe',
      branchName: 'HQ',
      ownerFullName: 'Owner',
      username: 'owner',
      password: 'Password1234',
      pin: '1234',
    });

    const bak = await createDatabaseBackup({
      db,
      organizationId: boot.organizationId,
      branchId: boot.branchId,
      backupType: 'manual',
      backupDir,
      encryptionSecret: 'old-secret-1234',
    });

    const rotated = rotateBackupEncryptionKey({
      db,
      backupId: bak.id,
      oldSecret: 'old-secret-1234',
      newSecret: 'new-secret-5678',
    });

    // Old secret must now fail
    expect(() =>
      verifyAndRestoreBackup({
        backupFilePath: rotated.filePath,
        expectedSha256: rotated.sha256Checksum,
        targetDbPath: restorePath,
        encryptionSecret: 'old-secret-1234',
      })
    ).toThrow();

    // New secret succeeds
    const ok = verifyAndRestoreBackup({
      backupFilePath: rotated.filePath,
      expectedSha256: rotated.sha256Checksum,
      targetDbPath: restorePath,
      encryptionSecret: 'new-secret-5678',
    });
    expect(ok.integrityOk).toBe(true);

    // Backdate created_at and verify retention pruning deletes file & DB record
    db.prepare('UPDATE backup_records SET created_at = ? WHERE id = ?').run(
      '2020-01-01T00:00:00.000Z',
      bak.id
    );
    const pruned = pruneExpiredBackups(db, boot.branchId, 30);
    expect(pruned.removedCount).toBe(1);
    expect(fs.existsSync(rotated.filePath)).toBe(false);

    closeDatabase(dbPath);
    closeDatabase(restorePath);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});

describe('Egyptian Café Starter Catalogue, Transactional Import & Editing', () => {
  it('imports broad starter menu, enforces RBAC/rollback/idempotency, isolates branches, and supports editing & sample cleanup', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'momento-cat-import-'));
    const dbPath = path.join(tmpDir, 'catalogue.sqlite');
    const { app, db } = buildLocalServer({
      dbPath,
      networkConfig: {
        mode: 'localhost',
        bindHost: '127.0.0.1',
        port: 0,
        allowedSubnets: ['127.0.0.1/32'],
        requireDeviceApproval: false,
        lanUrls: [],
      },
    });

    const setup = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: {
        organizationName: 'Momento Zamalek',
        branchName: 'Zamalek Flagship',
        ownerFullName: 'Owner',
        username: 'owner',
        password: 'OwnerPassword123',
        pin: '9999',
      },
    });
    expect(setup.statusCode).toBe(201);
    const ownerToken = setup.json().token as string;
    const ownerEmp = setup.json().employee;

    // Create a cashier -> must be rejected (403 FORBIDDEN) from importing or editing catalogue
    createEmployee(db, ownerEmp, {
      fullName: 'Cashier',
      username: 'cashier1',
      password: 'CashierPassword123',
      pin: '1111',
      role: 'cashier',
      baseSalaryPiastres: 400000,
    });
    const cashierAuth = authenticateEmployee(db, {
      mode: 'password',
      username: 'cashier1',
      password: 'CashierPassword123',
      deviceId: 'pos-01',
      ipAddress: '127.0.0.1',
      isLoopback: true,
    });

    const forbiddenRes = await app.inject({
      method: 'POST',
      url: '/api/catalogue/import',
      headers: { authorization: `Bearer ${cashierAuth.token}` },
      payload: { useStarter: true },
    });
    expect(forbiddenRes.statusCode).toBe(403);

    // Transactional rollback test: bad recipe SKU rolls back all inserted categories/ingredients/products
    const badBundle = getEgyptianCafeStarterCatalogue();
    badBundle.recipes.push({
      productSku: 'NON-EXISTENT-SKU-999',
      variantNameEn: null,
      lines: [{ ingredientNameEn: 'Arabica Espresso Beans', quantity: 10 }],
    });
    expect(() => importCatalogueBundle(db, ownerEmp, badBundle)).toThrow(/IMPORT_UNKNOWN_PRODUCT_SKU/);
    expect(getMenuCatalog(db, ownerEmp.branchId).categories).toHaveLength(0);
    expect(getMenuCatalog(db, ownerEmp.branchId).products).toHaveLength(0);
    expect(listInventoryState(db, ownerEmp.branchId).ingredients).toHaveLength(0);

    // Import full starter catalogue (default: actual stock = 0, sample customers = false)
    const beforeSettings = getBranchSettings(db, ownerEmp.branchId);
    const importRes = await app.inject({
      method: 'POST',
      url: '/api/catalogue/import',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        useStarter: true,
        options: { includeTables: true, populateSuggestedOpeningStock: false, includeSampleCustomers: false },
      },
    });
    expect(importRes.statusCode).toBe(201);
    const summary1 = importRes.json();
    expect(summary1.imported.categories).toBe(6);
    expect(summary1.imported.products).toBeGreaterThanOrEqual(40);
    expect(summary1.imported.ingredients).toBe(29);
    expect(summary1.imported.recipes).toBeGreaterThanOrEqual(40);
    expect(summary1.imported.suppliers).toBe(5);
    expect(summary1.imported.tables).toBe(12);
    expect(summary1.imported.sampleCustomers).toBe(0);
    expect(summary1.actualStockInitialized).toBe(false);

    // Tax rate & service charge must remain untouched
    const afterSettings = getBranchSettings(db, ownerEmp.branchId);
    expect(afterSettings.taxBps).toBe(beforeSettings.taxBps);
    expect(afterSettings.serviceChargeBps).toBe(beforeSettings.serviceChargeBps);

    // Actual stock must be 0 on all imported ingredients while suggested unit costs & minimum levels are set
    const invState = listInventoryState(db, ownerEmp.branchId);
    const ingredients = invState.ingredients as Array<Record<string, unknown>>;
    expect(ingredients.length).toBe(29);
    for (const ing of ingredients) {
      expect(Number(ing.theoretical_qty)).toBe(0);
      expect(Number(ing.physical_qty)).toBe(0);
      expect(Number(ing.cost_per_unit_piastres)).toBeGreaterThan(0);
      expect(Number(ing.minimum_level_qty)).toBeGreaterThan(0);
    }

    // Edit an imported product, ingredient, and recipe -> then re-import to verify duplicate safety & edit preservation
    const menu = getMenuCatalog(db, ownerEmp.branchId);
    const latte = menu.products.find((p) => p.sku === 'ESP-LAT')!;
    expect(latte).toBeDefined();
    expect(latte.variants.length).toBeGreaterThanOrEqual(2);
    expect(latte.modifiers.length).toBeGreaterThanOrEqual(4);

    updateProduct(db, ownerEmp, {
      id: latte.id,
      nameEn: 'Signature Caffè Latte',
      basePricePiastres: 10500,
    });

    const beans = ingredients.find((i) => i.name_en === 'Arabica Espresso Beans')!;
    updateIngredient(db, ownerEmp, {
      id: String(beans.id),
      costPerUnitPiastres: 185,
      minimumLevelQty: 3000,
    });

    upsertRecipe(db, ownerEmp, {
      productId: latte.id,
      lines: [{ ingredientId: String(beans.id), quantity: 20 }],
    });

    const repeatRes = await app.inject({
      method: 'POST',
      url: '/api/catalogue/import',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        useStarter: true,
        options: { includeTables: true, populateSuggestedOpeningStock: false, includeSampleCustomers: true },
      },
    });
    expect(repeatRes.json().imported.categories).toBe(0);
    expect(repeatRes.json().imported.products).toBe(0);
    expect(repeatRes.json().imported.ingredients).toBe(0);
    expect(repeatRes.json().imported.recipes).toBe(0);
    expect(repeatRes.json().skippedDuplicates.categories).toBe(6);
    expect(repeatRes.json().skippedDuplicates.products).toBe(menu.products.length);
    expect(repeatRes.json().imported.sampleCustomers).toBe(3);

    // Custom edits must remain intact after repeat import
    const latteAfter = getMenuCatalog(db, ownerEmp.branchId).products.find((p) => p.sku === 'ESP-LAT')!;
    expect(latteAfter.nameEn).toBe('Signature Caffè Latte');
    expect(latteAfter.basePricePiastres).toBe(10500);

    // Safe sample customer removal succeeds when zero orders exist, and rejects customers with order history
    const staffCust = listStaffAndCustomers(db, ownerEmp.organizationId, ownerEmp.branchId);
    const customers = staffCust.customers as Array<Record<string, unknown>>;
    expect(customers).toHaveLength(3);
    const sample1Id = String(customers[0].id);
    const afterRemove = deleteSampleCustomer(db, ownerEmp, sample1Id);
    expect(afterRemove.customers).toHaveLength(2);

    const linkedCustId = String((afterRemove.customers as Array<Record<string, unknown>>)[0].id);
    createOrder(db, ownerEmp, {
      idempotencyKey: crypto.randomUUID(),
      orderType: 'takeaway',
      customerId: linkedCustId,
      notes: '',
      discountType: 'none',
      discountValue: 0,
      hold: false,
      sendToKitchen: false,
      items: [{ productId: latte.id, modifierIds: [], quantity: 1, notes: '' }],
    });
    expect(() => deleteSampleCustomer(db, ownerEmp, linkedCustId)).toThrow(/CUSTOMER_HAS_ORDER_HISTORY/);

    // Branch isolation: Branch B sees zero of Branch A's imported items or sample customers
    const branchBId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO branches (id, organization_id, name, created_at, updated_at) VALUES (?, ?, 'Maadi Branch', ?, ?)`
    ).run(branchBId, ownerEmp.organizationId, nowIso, nowIso);
    expect(getMenuCatalog(db, branchBId).categories).toHaveLength(0);
    expect(getMenuCatalog(db, branchBId).products).toHaveLength(0);
    expect(listInventoryState(db, branchBId).ingredients).toHaveLength(0);
    expect(listTables(db, branchBId)).toHaveLength(0);
    expect(listStaffAndCustomers(db, ownerEmp.organizationId, branchBId).customers).toHaveLength(0);

    await app.close();
    closeDatabase(dbPath);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
