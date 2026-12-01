import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  openDatabase,
  runMigrations,
  createDatabaseBackup,
  verifyAndRestoreBackup,
  pruneExpiredBackups,
  rotateBackupEncryptionKey,
  seedOptionalDevCafeData,
  type SqliteDatabase,
} from '@momento/database';
import {
  approveLanDevice,
  authenticateEmployee,
  bootstrapOwnerAccount,
  checkRateLimit,
  isSystemInitialized,
  listBranchDevices,
  registerLanDevice,
  revokeLanDevice,
  revokeSessionToken,
  verifySessionToken,
} from '@momento/auth';
import { hasPermission, type AuthEmployee, type Permission, type TicketStatus } from '@momento/domain';
import {
  addOrderItemsSchema,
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
  registerDeviceSchema,
  stockAdjustmentSchema,
  stockCountSchema,
  supplierPaymentSchema,
  supplierReturnSchema,
  updateCategorySchema,
  updateIngredientSchema,
  updateProductSchema,
  updateSettingsSchema,
  upsertRecipeSchema,
  voidOrderSchema,
} from '@momento/validation';
import {
  addItemsToOrder,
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
  deleteSampleCustomer,
  getActiveCashShift,
  getBranchSettings,
  getEgyptianCafeStarterCatalogue,
  getMenuCatalog,
  getOrderDetails,
  importCatalogueBundle,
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
  recordStockCount,
  recordSupplierPayment,
  recordSupplierReturn,
  refundOrder,
  reprintOrderReceipt,
  splitOrderItemsToNewBill,
  toggleEmployeeActive,
  transferTableOrder,
  updateBranchSettings,
  updateCategory,
  updateIngredient,
  updateProduct,
  updateTableAssignment,
  upsertRecipe,
  voidOrder,
  type CatalogueBundleInput,
} from '@momento/core';
import { confirmManualPrint, createPrinterAdapter } from '@momento/printing';
import { getSyncSummary, processOutboxBatch, retryDeadLetterEvent, SupabaseCloudSyncTransport } from '@momento/sync';
import { exportOwnerReportCsv, generateOwnerFinancialReport } from '@momento/reporting';
import {
  isAllowedLanOrigin,
  isClientIpAllowed,
  isLoopbackIp,
  normalizeIp,
  resolveServerNetworkConfig,
  type ServerNetworkConfig,
} from './network';

export interface LocalServerContext {
  app: FastifyInstance;
  db: SqliteDatabase;
  networkConfig: ServerNetworkConfig;
  broadcast: (event: string, payload: unknown, branchId: string) => void;
}

interface AuthenticatedWsClient {
  socket: WebSocket;
  employee: AuthEmployee;
  token: string;
}

export function buildLocalServer(options?: {
  dbPath?: string;
  networkConfig?: ServerNetworkConfig;
}): LocalServerContext {
  const db = openDatabase(options?.dbPath);
  runMigrations(db);
  const networkConfig = options?.networkConfig ?? resolveServerNetworkConfig();

  const app = Fastify({ logger: false, trustProxy: false });
  const wsClients = new Set<AuthenticatedWsClient>();

  app.register(cors, {
    origin: (origin, cb) => {
      cb(null, isAllowedLanOrigin(origin));
    },
    credentials: false,
  });

  // Security headers + LAN subnet enforcement + global rate limiting
  app.addHook('onRequest', async (req, reply) => {
    const clientIp = normalizeIp(req.ip);
    if (!isClientIpAllowed(clientIp, networkConfig.mode, networkConfig.allowedSubnets)) {
      return reply.status(403).send({
        error: 'UNTRUSTED_NETWORK_SUBNET: Access restricted to authorized café LAN devices.',
      });
    }
    const rl = checkRateLimit(`api:${clientIp}`, 300, 60_000);
    if (!rl.allowed) {
      return reply.status(429).send({ error: `Rate limit exceeded. Retry in ${rl.retryAfterSec}s.` });
    }
  });

  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'SAMEORIGIN');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    reply.header('Cache-Control', 'no-store');
    return payload;
  });

  const disconnectRevokedWsClients = () => {
    for (const client of wsClients) {
      if (client.socket.readyState !== 1) {
        wsClients.delete(client);
        continue;
      }
      const verified = verifySessionToken(db, client.token, networkConfig.requireDeviceApproval);
      if (!verified) {
        wsClients.delete(client);
        client.socket.close(4001, 'SESSION_EXPIRED_OR_REVOKED');
      }
    }
  };

  const broadcast = (event: string, payload: unknown, branchId: string) => {
    if (!branchId) return;
    disconnectRevokedWsClients();
    const msg = JSON.stringify({ event, payload, timestamp: new Date().toISOString() });
    for (const client of wsClients) {
      if (client.socket.readyState === 1 && client.employee.branchId === branchId) {
        client.socket.send(msg);
      }
    }
  };

  function requireAuth(
    authHeader: string | undefined,
    permission?: Permission
  ): AuthEmployee {
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    const emp = verifySessionToken(db, token, networkConfig.requireDeviceApproval);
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
    const msg = err instanceof Error ? err.message : 'Request failed';
    const explicit = (err as Error & { statusCode?: number }).statusCode;
    const statusCode =
      explicit ||
      (msg === 'UNAUTHORIZED' || msg === 'INVALID_CREDENTIALS'
        ? 401
        : msg === 'FORBIDDEN' ||
          msg === 'DEVICE_NOT_APPROVED' ||
          msg === 'DEVICE_REVOKED' ||
          msg === 'FORBIDDEN_CROSS_BRANCH' ||
          msg === 'CANNOT_MODIFY_OWNER_ACCOUNT'
        ? 403
        : msg === 'SYSTEM_ALREADY_INITIALIZED'
        ? 409
        : msg === 'PIN_LOGIN_LOCKED' || msg === 'ACCOUNT_LOCKED'
        ? 429
        : 400);
    reply.status(statusCode).send({ error: msg });
  });

  // Health & Readiness
  app.get('/api/health', async () => {
    const initialized = isSystemInitialized(db);
    return {
      status: 'ok',
      service: 'momento-local-server',
      initialized,
      networkMode: networkConfig.mode,
      requireDeviceApproval: networkConfig.requireDeviceApproval,
      timezone: 'Africa/Cairo',
      currency: 'EGP',
      timestamp: new Date().toISOString(),
    };
  });

  // Device Registration for LAN Terminals
  app.post('/api/devices/register', async (req, reply) => {
    const clientIp = normalizeIp(req.ip);
    const parsed = registerDeviceSchema.parse(req.body);
    const loopback = isLoopbackIp(clientIp);
    const res = registerLanDevice(db, {
      ...parsed,
      ipAddress: clientIp,
      autoApprove: loopback,
    });
    return reply.status(201).send(res);
  });

  // Auth & Setup
  app.post('/api/auth/setup', async (req, reply) => {
    const parsed = initialSetupSchema.parse(req.body);
    const result = bootstrapOwnerAccount(db, parsed);
    return reply.status(201).send(result);
  });

  app.post('/api/auth/login', async (req, reply) => {
    const ip = normalizeIp(req.ip) || '127.0.0.1';
    const rl = checkRateLimit(`login:${ip}`, 30, 60_000);
    if (!rl.allowed) {
      return reply.status(429).send({ error: `Too many login attempts. Retry in ${rl.retryAfterSec}s.` });
    }
    const parsed = loginSchema.parse(req.body);
    const deviceTokenHeader = req.headers['x-momento-device-token'];
    const deviceToken = typeof deviceTokenHeader === 'string' ? deviceTokenHeader : undefined;
    try {
      const res = authenticateEmployee(db, {
        ...parsed,
        requireApproval: networkConfig.requireDeviceApproval,
        deviceToken,
        ipAddress: ip,
        isLoopback: isLoopbackIp(ip),
      });
      return reply.send(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Authentication failed';
      const status =
        msg === 'DEVICE_NOT_APPROVED' || msg === 'DEVICE_REVOKED' || msg === 'INVALID_DEVICE_TOKEN'
          ? 403
          : msg === 'PIN_LOGIN_LOCKED' || msg === 'ACCOUNT_LOCKED'
          ? 429
          : 401;
      return reply.status(status).send({ error: msg });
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
    if (token) {
      revokeSessionToken(db, token);
      disconnectRevokedWsClients();
    }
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
    broadcast('order:created', details, emp.branchId);
    return reply.status(201).send(details);
  });

  app.get('/api/pos/orders/:id', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'pos:order');
    const { id } = req.params as { id: string };
    const details = getOrderDetails(db, emp.branchId, id);
    if (!details) throw new Error('Order not found');
    return details;
  });

  app.post('/api/pos/orders/:id/items', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'pos:order');
    const { id } = req.params as { id: string };
    const parsed = addOrderItemsSchema.parse(req.body);
    const details = addItemsToOrder(db, emp, id, parsed);
    broadcast('order:updated', details, emp.branchId);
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
    broadcast('order:paid', res.orderDetails, emp.branchId);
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
    broadcast('order:voided', res, emp.branchId);
    return res;
  });

  app.post('/api/pos/orders/:id/refund', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'pos:order');
    const { id } = req.params as { id: string };
    const parsed = refundOrderSchema.parse(req.body);
    const res = refundOrder(db, emp, id, parsed);
    broadcast('order:refunded', res, emp.branchId);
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
    broadcast('table:updated', tbl, emp.branchId);
    return reply.status(201).send(tbl);
  });

  app.post('/api/tables/:id/assign', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'tables:manage');
    const { id } = req.params as { id: string };
    const body = req.body as { status?: string; assignedWaiterId?: string | null };
    const tables = updateTableAssignment(db, emp, id, body);
    broadcast('table:updated', tables, emp.branchId);
    return { tables };
  });

  app.post('/api/tables/transfer', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'tables:manage');
    const body = req.body as { fromTableId: string; toTableId: string };
    const tables = transferTableOrder(db, emp, body.fromTableId, body.toTableId);
    broadcast('table:updated', tables, emp.branchId);
    return { tables };
  });

  app.post('/api/tables/merge', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'tables:manage');
    const body = req.body as { sourceTableId: string; targetTableId: string };
    const tables = mergeTableOrders(db, emp, body.sourceTableId, body.targetTableId);
    broadcast('table:updated', tables, emp.branchId);
    return { tables };
  });

  app.post('/api/pos/orders/:id/split', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'tables:manage');
    const { id } = req.params as { id: string };
    const body = req.body as { itemIds: string[] };
    const res = splitOrderItemsToNewBill(db, emp, id, body.itemIds || []);
    broadcast('order:split', res, emp.branchId);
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
    broadcast('ticket:updated', tickets, emp.branchId);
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

  app.post('/api/menu/categories/:id/update', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'inventory:adjust');
    const { id } = req.params as { id: string };
    const parsed = updateCategorySchema.parse({ ...((req.body || {}) as Record<string, unknown>), id });
    return updateCategory(db, emp, parsed);
  });

  app.post('/api/menu/products', async (req, reply) => {
    const emp = requireAuth(req.headers.authorization, 'inventory:adjust');
    const parsed = createProductSchema.parse(req.body);
    return reply.status(201).send(createProduct(db, emp, parsed));
  });

  app.post('/api/menu/products/:id/update', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'inventory:adjust');
    const { id } = req.params as { id: string };
    const parsed = updateProductSchema.parse({ ...((req.body || {}) as Record<string, unknown>), id });
    return updateProduct(db, emp, parsed);
  });

  app.post('/api/inventory/ingredients', async (req, reply) => {
    const emp = requireAuth(req.headers.authorization, 'inventory:adjust');
    const parsed = createIngredientSchema.parse(req.body);
    return reply.status(201).send(createIngredient(db, emp, parsed));
  });

  app.post('/api/inventory/ingredients/:id/update', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'inventory:adjust');
    const { id } = req.params as { id: string };
    const parsed = updateIngredientSchema.parse({ ...((req.body || {}) as Record<string, unknown>), id });
    return updateIngredient(db, emp, parsed);
  });

  app.post('/api/inventory/adjust', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'inventory:view');
    const parsed = stockAdjustmentSchema.parse(req.body);
    return adjustIngredientStock(db, emp, parsed);
  });

  app.post('/api/inventory/stock-count', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'inventory:view');
    const parsed = stockCountSchema.parse(req.body);
    return recordStockCount(db, emp, parsed);
  });

  app.post('/api/inventory/recipes', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'inventory:adjust');
    const parsed = upsertRecipeSchema.parse(req.body);
    return upsertRecipe(db, emp, parsed);
  });

  app.post('/api/catalogue/import', async (req, reply) => {
    const emp = requireAuth(req.headers.authorization);
    const body = (req.body || {}) as {
      useStarter?: boolean;
      options?: Partial<CatalogueBundleInput['options']>;
      bundle?: CatalogueBundleInput;
    };
    const payload: CatalogueBundleInput =
      body.bundle && body.useStarter === false
        ? {
            ...body.bundle,
            options: {
              includeTables: body.options?.includeTables ?? body.bundle.options?.includeTables ?? true,
              populateSuggestedOpeningStock:
                body.options?.populateSuggestedOpeningStock ??
                body.bundle.options?.populateSuggestedOpeningStock ??
                false,
              includeSampleCustomers:
                body.options?.includeSampleCustomers ??
                body.bundle.options?.includeSampleCustomers ??
                false,
            },
          }
        : getEgyptianCafeStarterCatalogue(body.options);
    const result = importCatalogueBundle(db, emp, payload);
    const totalImported =
      result.imported.categories +
      result.imported.ingredients +
      result.imported.products +
      result.imported.recipes +
      result.imported.suppliers +
      result.imported.tables +
      result.imported.sampleCustomers;
    return reply.status(totalImported > 0 ? 201 : 200).send(result);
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

  app.post('/api/purchasing/returns', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'purchasing:manage');
    const parsed = supplierReturnSchema.parse(req.body);
    return recordSupplierReturn(db, emp, parsed);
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
    const res = toggleEmployeeActive(db, emp, id, Boolean(body.isActive));
    if (!body.isActive) disconnectRevokedWsClients();
    return res;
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

  app.post('/api/customers/:id/delete-sample', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'customers:manage');
    const { id } = req.params as { id: string };
    return deleteSampleCustomer(db, emp, id);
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

  // Admin, LAN Devices, Printer, Sync & Backups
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
      network: {
        mode: networkConfig.mode,
        bindHost: networkConfig.bindHost,
        port: networkConfig.port,
        allowedSubnets: networkConfig.allowedSubnets,
        requireDeviceApproval: networkConfig.requireDeviceApproval,
        lanUrls: networkConfig.lanUrls,
      },
      devices: listBranchDevices(db, emp.branchId),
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

  app.post('/api/admin/devices/:id/approve', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'admin:settings');
    const { id } = req.params as { id: string };
    return { devices: approveLanDevice(db, emp, id) };
  });

  app.post('/api/admin/devices/:id/revoke', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'admin:settings');
    const { id } = req.params as { id: string };
    const devices = revokeLanDevice(db, emp, id);
    disconnectRevokedWsClients();
    return { devices };
  });

  app.post('/api/admin/sync/run', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'admin:sync');
    const transport = new SupabaseCloudSyncTransport();
    const result = await processOutboxBatch(db, transport, { branchId: emp.branchId });
    broadcast('sync:updated', result, emp.branchId);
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
    const settings = getBranchSettings(db, emp.branchId);
    const meta = await createDatabaseBackup({
      db,
      organizationId: emp.organizationId,
      branchId: emp.branchId,
      backupType: 'manual',
    });
    const pruned = pruneExpiredBackups(db, emp.branchId, settings.backupRetentionDays);
    return { backup: meta, pruned };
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

  app.post('/api/admin/backups/:id/rotate-key', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'admin:backups');
    const { id } = req.params as { id: string };
    const body = req.body as { oldSecret: string; newSecret: string };
    const rec = db
      .prepare('SELECT id FROM backup_records WHERE id = ? AND branch_id = ?')
      .get(id, emp.branchId) as { id: string } | undefined;
    if (!rec) throw new Error('Backup record not found');
    return rotateBackupEncryptionKey({
      db,
      backupId: id,
      oldSecret: body.oldSecret,
      newSecret: body.newSecret,
    });
  });

  app.post('/api/admin/dev-seed', async (req) => {
    const emp = requireAuth(req.headers.authorization, 'admin:settings');
    return seedOptionalDevCafeData(db, emp.organizationId, emp.branchId);
  });

  let wsSweepTimer: ReturnType<typeof setInterval> | null = null;

  app.addHook('onReady', async () => {
    const wss = new WebSocketServer({
      server: app.server,
      path: '/ws',
      handleProtocols: (protocols) => (protocols.has('momento-auth') ? 'momento-auth' : false),
    });
    wsSweepTimer = setInterval(disconnectRevokedWsClients, 30_000);
    wsSweepTimer.unref?.();

    wss.on('connection', (socket, req) => {
      const remoteIp = normalizeIp(req.socket.remoteAddress);
      if (!isClientIpAllowed(remoteIp, networkConfig.mode, networkConfig.allowedSubnets)) {
        socket.close(4003, 'UNTRUSTED_NETWORK_SUBNET');
        return;
      }

      // Reject URL query-parameter tokens to prevent token leakage in HTTP/proxy logs
      if (req.url) {
        try {
          const url = new URL(req.url, 'http://localhost');
          if (url.searchParams.has('token') || url.searchParams.has('access_token')) {
            socket.close(4001, 'TOKEN_IN_QUERY_FORBIDDEN');
            return;
          }
        } catch {
          socket.close(4001, 'INVALID_URL');
          return;
        }
      }

      const completeWsAuth = (token: string | null) => {
        const employee = verifySessionToken(db, token, networkConfig.requireDeviceApproval);
        if (!employee || !token) {
          socket.close(4001, 'UNAUTHORIZED');
          return false;
        }
        const clientEntry: AuthenticatedWsClient = { socket, employee, token };
        wsClients.add(clientEntry);
        socket.send(
          JSON.stringify({
            event: 'ws:connected',
            branchId: employee.branchId,
            timestamp: new Date().toISOString(),
          })
        );
        socket.on('close', () => wsClients.delete(clientEntry));
        return true;
      };

      // Authenticate via Authorization header or Sec-WebSocket-Protocol: momento-auth, <token>
      const authHeader = req.headers.authorization;
      let headerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
      if (!headerToken && typeof req.headers['sec-websocket-protocol'] === 'string') {
        const parts = req.headers['sec-websocket-protocol'].split(',').map((s) => s.trim());
        if (parts.length >= 2 && parts[0] === 'momento-auth') {
          headerToken = parts[1];
        }
      }

      if (headerToken) {
        completeWsAuth(headerToken);
        return;
      }

      // Otherwise require a first-frame JSON auth handshake within 5 seconds
      const authTimer = setTimeout(() => {
        socket.close(4001, 'AUTH_TIMEOUT');
      }, 5000);
      authTimer.unref?.();

      socket.once('message', (raw) => {
        clearTimeout(authTimer);
        try {
          const msg = JSON.parse(raw.toString('utf8')) as { type?: string; token?: string };
          if (msg.type === 'auth' && typeof msg.token === 'string') {
            completeWsAuth(msg.token);
          } else {
            socket.close(4001, 'UNAUTHORIZED');
          }
        } catch {
          socket.close(4001, 'UNAUTHORIZED');
        }
      });
    });
  });

  app.addHook('onClose', async () => {
    if (wsSweepTimer) {
      clearInterval(wsSweepTimer);
      wsSweepTimer = null;
    }
    for (const client of wsClients) {
      client.socket.close(1001, 'SERVER_SHUTDOWN');
    }
    wsClients.clear();
  });

  return { app, db, networkConfig, broadcast };
}
