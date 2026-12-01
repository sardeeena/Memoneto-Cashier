import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  openDatabase,
  runMigrations,
  createDatabaseBackup,
  verifyAndRestoreBackup,
  seedOptionalDevCafeData,
  type SqliteDatabase,
} from '@momento/database';
import {
  authenticateEmployee,
  bootstrapOwnerAccount,
  checkRateLimit,
  isSystemInitialized,
  revokeSessionToken,
  verifySessionToken,
} from '@momento/auth';
import { hasPermission, type AuthEmployee, type Permission, type TicketStatus } from '@momento/domain';
import {
  cashMovementSchema,
  closeShiftSchema,
  createCategorySchema,
  createCustomerSchema,
  createEmployeeSchema,
  createIngredientSchema,
  createOrderSchema,
  createProductSchema,
  createPurchaseInvoiceSchema,
  createSupplierSchema,
  createTableSchema,
  initialSetupSchema,
  loginSchema,
  openShiftSchema,
  payOrderSchema,
  refundOrderSchema,
  stockAdjustmentSchema,
  supplierPaymentSchema,
  updateSettingsSchema,
  upsertRecipeSchema,
  voidOrderSchema,
} from '@momento/validation';
import {
  adjustIngredientStock,
  advanceTicketStatus,
  clockAttendance,
  closeCashShift,
  createCategory,
  createCustomer,
  createEmployee,
  createIngredient,
  createOrder,
  createProduct,
  createPurchaseInvoice,
  createSupplier,
  createTable,
  getActiveCashShift,
  getBranchSettings,
  getMenuCatalog,
  getOrderDetails,
  listBranchOrders,
  listCashShifts,
  listInventoryState,
  listPreparationTickets,
  listPurchasingState,
  listStaffAndCustomers,
  listTables,
  mergeTableOrders,
  openCashShift,
  payOrder,
  printKitchenTicketForOrder,
  receivePurchaseInvoiceStock,
  recordCashMovement,
  recordSupplierPayment,
  refundOrder,
  reprintOrderReceipt,
  splitOrderItemsToNewBill,
  toggleEmployeeActive,
  transferTableOrder,
  updateBranchSettings,
  updateTableAssignment,
  upsertRecipe,
  voidOrder,
} from '@momento/core';
import { confirmManualPrint, createPrinterAdapter } from '@momento/printing';
import { getSyncSummary, processOutboxBatch, retryDeadLetterEvent, SupabaseCloudSyncTransport } from '@momento/sync';
import { exportOwnerReportCsv, generateOwnerFinancialReport } from '@momento/reporting';

export interface LocalServerContext {
  app: FastifyInstance;
  db: SqliteDatabase;
  broadcast: (event: string, payload: unknown) => void;
}

export function buildLocalServer(options?: { dbPath?: string }): LocalServerContext {
  const db = openDatabase(options?.dbPath);
  runMigrations(db);

  const app = Fastify({ logger: false });
  const wsClients = new Set<WebSocket>();

  app.register(cors, {
    origin: (origin, cb) => {
      // Allow local LAN origins, localhost, and Electron file/custom origins; block unknown external origins
      if (
        !origin ||
        origin.startsWith('http://localhost') ||
        origin.startsWith('http://127.0.0.1') ||
        origin.startsWith('http://192.168.') ||
        origin.startsWith('http://10.') ||
        origin.startsWith('app://')
      ) {
        cb(null, true);
      } else {
        cb(null, false);
      }
    },
    credentials: false,
  });

  const broadcast = (event: string, payload: unknown) => {
    const msg = JSON.stringify({ event, payload, timestamp: new Date().toISOString() });
    for (const client of wsClients) {
      if (client.readyState === 1) {
        client.send(msg);
      }
    }
  };

  function requireAuth(
    authHeader: string | undefined,
    permission?: Permission
  ): AuthEmployee {
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    const emp = verifySessionToken(db, token);
    if (!emp) {
      const err = new Error('UNAUTHORIZED');
      (err as Error & { statusCode?: number }).statusCode = 401;
      throw err;
    }
    if (permission && !hasPermission(emp.permissions, permission)) {
      const err = new Error('FORBIDDEN');
      (err as Error & { statusCode?: number }).statusCode = 403;
      throw err;
    }
    return emp;
  }

  app.setErrorHandler((err, _req, reply) => {
    const statusCode = (err as Error & { statusCode?: number }).statusCode || 400;
    reply.status(statusCode).send({ error: err instanceof Error ? err.message : 'Request failed' });
  });

  // Health & Readiness
  app.get('/api/health', async () => {
    const initialized = isSystemInitialized(db);
    return {
      status: 'ok',
      service: 'momento-local-server',
      initialized,
      timezone: 'Africa/Cairo',
      currency: 'EGP',
      timestamp: new Date().toISOString(),
    };
  });

  // Auth & Setup
  app.post('/api/auth/setup', async (req, reply) => {
    const parsed = initialSetupSchema.parse(req.body);
    const result = bootstrapOwnerAccount(db, parsed);
    return reply.status(201).send(result);
  });

  app.post('/api/auth/login', async (req, reply) => {
    const ip = req.ip || 'local';
    const rl = checkRateLimit(`login:${ip}`, 30, 60_000);
    if (!rl.allowed) {
      return reply.status(429).send({ error: `Too many login attempts. Retry in ${rl.retryAfterSec}s.` });
    }
    const parsed = loginSchema.parse(req.body);
    try {
      const res = authenticateEmployee(db, { ...parsed, ipAddress: ip });
      return reply.send(res);
    } catch (err) {
      return reply.status(401).send({ error: err instanceof Error ? err.message : 'Authentication failed' });
    }
  });

  app.get('/api/auth/me', async (req) => {
    const emp = requireAuth(req.headers.authorization);
    const settings = getBranchSettings(db, emp.branchId);
    return { employee: emp, settings };
  });

  app.post('/api/auth/logout', async (req) => {
    const token = req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice(7).trim()
      : '';
    if (token) revokeSessionToken(db, token);
    return { ok: true };
  });

  // POS & Orders
  app.get('/api/pos/bootstrap', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'pos:order');
    return {
      settings: getBranchSettings(db, emp.branchId),
      menu: getMenuCatalog(db, emp.branchId),
      orders: listBranchOrders(db, emp.branchId),
      tables: listTables(db, emp.branchId),
      activeShift: getActiveCashShift(db, emp.branchId),
      sync: getSyncSummary(db, emp.branchId),
    };
  });

  app.post('/api/pos/orders', async (req, reply) => {
    const emp = requireAuth(req.headers.authorization, 'pos:order');
    const parsed = createOrderSchema.parse(req.body);
    const details = createOrder(db, emp, parsed);
    broadcast('order:created', details);
    return reply.status(201).send(details);
  });

  app.get('/api/pos/orders/:id', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'pos:order');
    const { id } = req.params as { id: string };
    const details = getOrderDetails(db, emp.branchId, id);
    if (!details) throw new Error('Order not found');
    return details;
  });

  app.post('/api/pos/orders/:id/pay', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'pos:order');
    const { id } = req.params as { id: string };
    const body = req.body as Record<string, unknown>;
    const parsed = payOrderSchema.parse(body);
    const res = await payOrder(db, emp, id, {
      ...parsed,
      simulatePrinterFailure: Boolean(body.simulatePrinterFailure),
    });
    broadcast('order:paid', res.orderDetails);
    return res;
  });

  app.post('/api/pos/orders/:id/reprint', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'pos:order');
    const { id } = req.params as { id: string };
    const printJob = await reprintOrderReceipt(db, emp, id);
    return { printJob };
  });

  app.post('/api/pos/print-jobs/:id/confirm', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'pos:order');
    const { id } = req.params as { id: string };
    confirmManualPrint(db, emp.branchId, id);
    return { ok: true };
  });

  app.post('/api/pos/orders/:id/void', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'pos:order');
    const { id } = req.params as { id: string };
    const parsed = voidOrderSchema.parse(req.body);
    const res = voidOrder(db, emp, id, parsed);
    broadcast('order:voided', res);
    return res;
  });

  app.post('/api/pos/orders/:id/refund', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'pos:order');
    const { id } = req.params as { id: string };
    const parsed = refundOrderSchema.parse(req.body);
    const res = refundOrder(db, emp, id, parsed);
    broadcast('order:refunded', res);
    return res;
  });

  // Tables
  app.get('/api/tables', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'tables:manage');
    return { tables: listTables(db, emp.branchId) };
  });

  app.post('/api/tables', async (req, reply) => {
    const emp = requireAuth(req.headers.authorization, 'tables:manage');
    const parsed = createTableSchema.parse(req.body);
    const tbl = createTable(db, emp, parsed);
    broadcast('table:updated', tbl);
    return reply.status(201).send(tbl);
  });

  app.post('/api/tables/:id/assign', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'tables:manage');
    const { id } = req.params as { id: string };
    const body = req.body as { status?: string; assignedWaiterId?: string | null };
    const tables = updateTableAssignment(db, emp, id, body);
    broadcast('table:updated', tables);
    return { tables };
  });

  app.post('/api/tables/transfer', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'tables:manage');
    const body = req.body as { fromTableId: string; toTableId: string };
    const tables = transferTableOrder(db, emp, body.fromTableId, body.toTableId);
    broadcast('table:updated', tables);
    return { tables };
  });

  app.post('/api/tables/merge', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'tables:manage');
    const body = req.body as { sourceTableId: string; targetTableId: string };
    const tables = mergeTableOrders(db, emp, body.sourceTableId, body.targetTableId);
    broadcast('table:updated', tables);
    return { tables };
  });

  app.post('/api/pos/orders/:id/split', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'tables:manage');
    const { id } = req.params as { id: string };
    const body = req.body as { itemIds: string[] };
    const res = splitOrderItemsToNewBill(db, emp, id, body.itemIds || []);
    broadcast('order:split', res);
    return res;
  });

  // KDS
  app.get('/api/kds/tickets', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'kds:operate');
    const q = req.query as { station?: string };
    return { tickets: listPreparationTickets(db, emp.branchId, q.station) };
  });

  app.post('/api/kds/tickets/:id/status', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'kds:operate');
    const { id } = req.params as { id: string };
    const body = req.body as { status: TicketStatus };
    const tickets = advanceTicketStatus(db, emp, id, body.status);
    broadcast('ticket:updated', tickets);
    return { tickets };
  });

  app.post('/api/kds/tickets/:id/print', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'kds:operate');
    const { id } = req.params as { id: string };
    const body = (req.body || {}) as { isReprint?: boolean };
    const job = await printKitchenTicketForOrder(db, emp, id, Boolean(body.isReprint));
    return { printJob: job };
  });

  // Cash & Shifts
  app.get('/api/cash/state', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'cash:shift');
    return {
      activeShift: getActiveCashShift(db, emp.branchId),
      history: listCashShifts(db, emp.branchId),
    };
  });

  app.post('/api/cash/open', async (req, reply) => {
    const emp = requireAuth(req.headers.authorization, 'cash:shift');
    const parsed = openShiftSchema.parse(req.body);
    return reply.status(201).send(openCashShift(db, emp, parsed));
  });

  app.post('/api/cash/movement', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'cash:shift');
    const parsed = cashMovementSchema.parse(req.body);
    return recordCashMovement(db, emp, parsed);
  });

  app.post('/api/cash/close', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'cash:shift');
    const parsed = closeShiftSchema.parse(req.body);
    return closeCashShift(db, emp, parsed);
  });

  // Inventory & Menu
  app.get('/api/inventory/state', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'inventory:view');
    return {
      menu: getMenuCatalog(db, emp.branchId),
      inventory: listInventoryState(db, emp.branchId),
    };
  });

  app.post('/api/menu/categories', async (req, reply) => {
    const emp = requireAuth(req.headers.authorization, 'inventory:adjust');
    const parsed = createCategorySchema.parse(req.body);
    return reply.status(201).send(createCategory(db, emp, parsed));
  });

  app.post('/api/menu/products', async (req, reply) => {
    const emp = requireAuth(req.headers.authorization, 'inventory:adjust');
    const parsed = createProductSchema.parse(req.body);
    return reply.status(201).send(createProduct(db, emp, parsed));
  });

  app.post('/api/inventory/ingredients', async (req, reply) => {
    const emp = requireAuth(req.headers.authorization, 'inventory:adjust');
    const parsed = createIngredientSchema.parse(req.body);
    return reply.status(201).send(createIngredient(db, emp, parsed));
  });

  app.post('/api/inventory/adjust', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'inventory:view');
    const parsed = stockAdjustmentSchema.parse(req.body);
    return adjustIngredientStock(db, emp, parsed);
  });

  app.post('/api/inventory/recipes', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'inventory:adjust');
    const parsed = upsertRecipeSchema.parse(req.body);
    return upsertRecipe(db, emp, parsed);
  });

  // Purchasing
  app.get('/api/purchasing/state', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'purchasing:manage');
    return listPurchasingState(db, emp.branchId);
  });

  app.post('/api/purchasing/suppliers', async (req, reply) => {
    const emp = requireAuth(req.headers.authorization, 'purchasing:manage');
    const parsed = createSupplierSchema.parse(req.body);
    return reply.status(201).send(createSupplier(db, emp, parsed));
  });

  app.post('/api/purchasing/invoices', async (req, reply) => {
    const emp = requireAuth(req.headers.authorization, 'purchasing:manage');
    const parsed = createPurchaseInvoiceSchema.parse(req.body);
    return reply.status(201).send(createPurchaseInvoice(db, emp, parsed));
  });

  app.post('/api/purchasing/invoices/:id/receive', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'purchasing:manage');
    const { id } = req.params as { id: string };
    return receivePurchaseInvoiceStock(db, emp, id);
  });

  app.post('/api/purchasing/payments', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'purchasing:manage');
    const parsed = supplierPaymentSchema.parse(req.body);
    return recordSupplierPayment(db, emp, parsed);
  });

  // Staff & Customers
  app.get('/api/staff-customers/state', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'customers:manage');
    return listStaffAndCustomers(db, emp.organizationId, emp.branchId);
  });

  app.post('/api/staff/employees', async (req, reply) => {
    const emp = requireAuth(req.headers.authorization, 'staff:manage');
    const parsed = createEmployeeSchema.parse(req.body);
    return reply.status(201).send(createEmployee(db, emp, parsed));
  });

  app.post('/api/staff/employees/:id/toggle', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'staff:manage');
    const { id } = req.params as { id: string };
    const body = req.body as { isActive: boolean };
    return toggleEmployeeActive(db, emp, id, Boolean(body.isActive));
  });

  app.post('/api/staff/attendance', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'pos:order');
    const body = req.body as { action: 'in' | 'out'; overtimeMinutes?: number };
    return clockAttendance(db, emp, body.action, Number(body.overtimeMinutes || 0));
  });

  app.post('/api/customers', async (req, reply) => {
    const emp = requireAuth(req.headers.authorization, 'customers:manage');
    const parsed = createCustomerSchema.parse(req.body);
    return reply.status(201).send(createCustomer(db, emp, parsed));
  });

  // Owner Reporting
  app.get('/api/reports/owner', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'reports:owner_financial');
    const q = req.query as { from?: string; to?: string; format?: string };
    const fromIso = q.from || new Date(Date.now() - 30 * 86400_000).toISOString();
    const toIso = q.to || new Date(Date.now() + 86400_000).toISOString();
    const report = generateOwnerFinancialReport(db, emp.branchId, fromIso, toIso);
    if (q.format === 'csv') {
      return exportOwnerReportCsv(report);
    }
    return report;
  });

  // Admin, Printer, Sync & Backups
  app.get('/api/admin/state', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'admin:settings');
    const settings = getBranchSettings(db, emp.branchId);
    const adapter = createPrinterAdapter(settings.printerMode, settings.printerTarget);
    const printerStatus = await adapter.detectConnection();
    const backups = db
      .prepare('SELECT * FROM backup_records WHERE branch_id = ? ORDER BY created_at DESC LIMIT 20')
      .all(emp.branchId);
    const auditLogs = db
      .prepare(
        `SELECT a.*, e.full_name as actor_name
         FROM audit_events a
         LEFT JOIN employees e ON e.id = a.employee_id
         WHERE a.branch_id = ?
         ORDER BY a.created_at DESC LIMIT 40`
      )
      .all(emp.branchId);

    return {
      settings,
      printerStatus,
      sync: getSyncSummary(db, emp.branchId),
      backups,
      auditLogs,
    };
  });

  app.post('/api/admin/settings', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'admin:settings');
    const parsed = updateSettingsSchema.parse(req.body);
    return { settings: updateBranchSettings(db, emp, parsed) };
  });

  app.post('/api/admin/sync/run', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'admin:sync');
    const transport = new SupabaseCloudSyncTransport();
    const result = await processOutboxBatch(db, transport, { branchId: emp.branchId });
    broadcast('sync:updated', result);
    return { result, sync: getSyncSummary(db, emp.branchId) };
  });

  app.post('/api/admin/sync/dead-letter/:id/retry', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'admin:sync');
    const { id } = req.params as { id: string };
    const retried = retryDeadLetterEvent(db, emp.branchId, id);
    return { retried, sync: getSyncSummary(db, emp.branchId) };
  });

  app.post('/api/admin/backups/create', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'admin:backups');
    const meta = await createDatabaseBackup({
      db,
      organizationId: emp.organizationId,
      branchId: emp.branchId,
      backupType: 'manual',
    });
    return { backup: meta };
  });

  app.post('/api/admin/backups/:id/verify-restore', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'admin:backups');
    const { id } = req.params as { id: string };
    const rec = db
      .prepare('SELECT * FROM backup_records WHERE id = ? AND branch_id = ?')
      .get(id, emp.branchId) as { file_path: string; sha256_checksum: string } | undefined;
    if (!rec) throw new Error('Backup record not found');
    const res = verifyAndRestoreBackup({
      backupFilePath: rec.file_path,
      expectedSha256: rec.sha256_checksum,
      targetDbPath: `${rec.file_path}.verified-restore.sqlite`,
    });
    return { verified: res.integrityOk, testedPath: res.restoredTo };
  });

  app.post('/api/admin/dev-seed', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'admin:settings');
    return seedOptionalDevCafeData(db, emp.organizationId, emp.branchId);
  });

  app.addHook('onReady', async () => {
    const wss = new WebSocketServer({ server: app.server, path: '/ws' });
    wss.on('connection', (socket) => {
      wsClients.add(socket);
      socket.send(JSON.stringify({ event: 'ws:connected', timestamp: new Date().toISOString() }));
      socket.on('close', () => wsClients.delete(socket));
    });
  });

  return { app, db, broadcast };
}
