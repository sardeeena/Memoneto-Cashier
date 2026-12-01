'use client';

import React, { useEffect, useState } from 'react';
import { Coffee, Database, Printer, RefreshCw, ShieldCheck, Upload } from 'lucide-react';
import { formatCairoDateTime, type Locale, type OrganizationBranchSettings } from '@momento/domain';
import { apiClient } from './api-client';

export function AdminWorkspace({
  locale,
  onRefreshGlobal,
}: {
  locale: Locale;
  onRefreshGlobal: () => Promise<void>;
}) {
  const [state, setState] = useState<{
    settings: OrganizationBranchSettings;
    printerStatus: { mode: string; target: string; connected: boolean; hardwareVerified: boolean; details: string };
    network?: {
      mode: string;
      bindHost: string;
      port: number;
      allowedSubnets: string[];
      requireDeviceApproval: boolean;
      lanUrls: Array<{ interfaceName: string; address: string; url: string }>;
    };
    devices?: Array<Record<string, unknown>>;
    sync: {
      cloudConfigured: boolean;
      counts: Record<string, number>;
      deadLetterCount: number;
      lastSuccessfulSyncAt?: string | null;
      isStale?: boolean;
      recentEvents: Array<Record<string, unknown>>;
      deadLetters: Array<Record<string, unknown>>;
    };
    backups: Array<Record<string, unknown>>;
    auditLogs: Array<Record<string, unknown>>;
  } | null>(null);

  const [form, setForm] = useState<Partial<OrganizationBranchSettings>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [importIncludeTables, setImportIncludeTables] = useState(true);
  const [importOpeningStock, setImportOpeningStock] = useState(false);
  const [importSampleCustomers, setImportSampleCustomers] = useState(false);
  const [importingCatalogue, setImportingCatalogue] = useState(false);
  const [lastImportSummary, setLastImportSummary] = useState<{
    imported: Record<string, number>;
    skippedDuplicates: Record<string, number>;
    actualStockInitialized: boolean;
  } | null>(null);

  const load = async () => {
    const res = await apiClient.request<NonNullable<typeof state>>('/api/admin');
    setState(res);
    setForm(res.settings);
  };

  useEffect(() => {
    let active = true;
    apiClient.request<NonNullable<typeof state>>('/api/admin').then((res) => {
      if (active) {
        setState(res);
        setForm(res.settings);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiClient.request('/api/admin', {
        method: 'POST',
        body: JSON.stringify({ action: 'update_settings', settings: form }),
      });
      await load();
      await onRefreshGlobal();
      setMsg('Branch, tax, and printer settings updated.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed to save settings');
    }
  };

  const handleTestPrint = async () => {
    const res = await apiClient.request<{ printJob: { status: string; errorMessage?: string } }>('/api/admin', {
      method: 'POST',
      body: JSON.stringify({ action: 'test_print' }),
    });
    setMsg(`Test print status: ${res.printJob.status}${res.printJob.errorMessage ? ` (${res.printJob.errorMessage})` : ''}`);
  };

  const handleRunSync = async () => {
    const res = await apiClient.request<{ result: { offline: boolean; synced: number; retried: number } }>('/api/admin', {
      method: 'POST',
      body: JSON.stringify({ action: 'sync_run' }),
    });
    await load();
    setMsg(
      res.result.offline
        ? 'Cloud sync not configured (Supabase keys unset). Local operations remain queued safely.'
        : `Sync batch processed: ${res.result.synced} synced, ${res.result.retried} retried.`
    );
  };

  const handleCreateBackup = async () => {
    const res = await apiClient.request<{ backup: { filePath: string; sha256Checksum: string } }>('/api/admin', {
      method: 'POST',
      body: JSON.stringify({ action: 'create_backup' }),
    });
    await load();
    setMsg(`Hot SQLite backup created & verified: ${res.backup.sha256Checksum.slice(0, 12)}...`);
  };

  const handleVerifyRestore = async (backupId: string) => {
    try {
      const res = await apiClient.request<{ verified: boolean; testedPath: string }>('/api/admin', {
        method: 'POST',
        body: JSON.stringify({ action: 'verify_restore', backupId }),
      });
      setMsg(`Backup restoration test ${res.verified ? 'PASSED' : 'FAILED'} (${res.testedPath})`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Restore verification failed');
    }
  };

  const handleDeviceAction = async (action: 'approve_device' | 'revoke_device', deviceId: string) => {
    try {
      await apiClient.request('/api/admin', {
        method: 'POST',
        body: JSON.stringify({ action, deviceId }),
      });
      await load();
      setMsg(action === 'approve_device' ? `Device ${deviceId} approved for LAN access.` : `Device ${deviceId} revoked and disconnected.`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Device update failed');
    }
  };

  const handleImportStarterCatalogue = async () => {
    setImportingCatalogue(true);
    try {
      const res = await apiClient.request<{
        imported: Record<string, number>;
        skippedDuplicates: Record<string, number>;
        actualStockInitialized: boolean;
      }>('/api/catalogue/import', {
        method: 'POST',
        body: JSON.stringify({
          useStarter: true,
          options: {
            includeTables: importIncludeTables,
            populateSuggestedOpeningStock: importOpeningStock,
            includeSampleCustomers: importSampleCustomers,
          },
        }),
      });
      setLastImportSummary(res);
      await load();
      await onRefreshGlobal();
      setMsg(
        `Starter Egyptian Café catalogue processed: ${res.imported.categories} categories, ${res.imported.products} products, ${res.imported.ingredients} ingredients, ${res.imported.recipes} recipes imported (${res.skippedDuplicates.products} duplicate SKUs preserved).`
      );
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Catalogue import failed');
    } finally {
      setImportingCatalogue(false);
    }
  };

  if (!state) return <div className="p-8 text-xs text-stone-500">Loading administration panel...</div>;

  return (
    <div className="space-y-6">
      {msg && (
        <div className="p-3 rounded-xl bg-stone-100 dark:bg-stone-800 text-xs flex justify-between">
          <span>{msg}</span>
          <button type="button" onClick={() => setMsg(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Branch, Tax & Printer Settings */}
      <form
        onSubmit={handleSaveSettings}
        className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold">Branch, Tax & Receipt Configuration</h3>
          <span className="text-xs text-stone-500">
            Currency: EGP · Timezone: Africa/Cairo · Thermal receipts are NOT official ETA e-Receipts
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div>
            <label className="block text-stone-500 mb-1">Organization Name</label>
            <input
              value={form.organizationName || ''}
              onChange={(e) => setForm({ ...form, organizationName: e.target.value })}
              className="w-full min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950"
            />
          </div>
          <div>
            <label className="block text-stone-500 mb-1">Branch Name</label>
            <input
              value={form.branchName || ''}
              onChange={(e) => setForm({ ...form, branchName: e.target.value })}
              className="w-full min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950"
            />
          </div>
          <div>
            <label className="block text-stone-500 mb-1">Receipt Width</label>
            <select
              value={form.receiptWidthMm || 80}
              onChange={(e) => setForm({ ...form, receiptWidthMm: Number(e.target.value) as 58 | 80 })}
              className="w-full min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950"
            >
              <option value={80}>80mm Thermal</option>
              <option value={58}>58mm Thermal</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
          <div>
            <label className="block text-stone-500 mb-1">Tax Rate (bps, 1400 = 14%)</label>
            <input
              type="number"
              min={0}
              max={5000}
              value={form.taxBps ?? 0}
              onChange={(e) => setForm({ ...form, taxBps: Number(e.target.value) })}
              className="w-full min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono"
            />
          </div>
          <div>
            <label className="block text-stone-500 mb-1">Service Charge (bps)</label>
            <input
              type="number"
              min={0}
              max={5000}
              value={form.serviceChargeBps ?? 0}
              onChange={(e) => setForm({ ...form, serviceChargeBps: Number(e.target.value) })}
              className="w-full min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono"
            />
          </div>
          <div>
            <label className="block text-stone-500 mb-1">Printer Mode</label>
            <select
              value={form.printerMode || 'simulator'}
              onChange={(e) => setForm({ ...form, printerMode: e.target.value as 'simulator' | 'windows_usb' })}
              className="w-full min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950"
            >
              <option value="simulator">ESC/POS Simulator (Testing)</option>
              <option value="windows_usb">Windows USB / Spooler Share</option>
            </select>
          </div>
          <div>
            <label className="block text-stone-500 mb-1">Printer Target / Share Name</label>
            <input
              value={form.printerTarget || ''}
              onChange={(e) => setForm({ ...form, printerTarget: e.target.value })}
              className="w-full min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 pt-2 text-xs">
          <div className="flex flex-wrap gap-4">
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={Boolean(form.taxInclusive)}
                onChange={(e) => setForm({ ...form, taxInclusive: e.target.checked })}
              />
              <span>Prices Tax-Inclusive</span>
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={Boolean(form.allowPartialPayments)}
                onChange={(e) => setForm({ ...form, allowPartialPayments: e.target.checked })}
              />
              <span>Allow Partial Payments</span>
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={Boolean(form.egyptEReceiptEnabled)}
                onChange={(e) => setForm({ ...form, egyptEReceiptEnabled: e.target.checked })}
              />
              <span>Egyptian e-Receipt Integration Boundary Enabled</span>
            </label>
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleTestPrint}
              className="min-h-[40px] px-4 rounded-xl border border-stone-300 dark:border-stone-700 font-medium flex items-center gap-1.5"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Test Print</span>
            </button>
            <button type="submit" className="min-h-[40px] px-5 rounded-xl bg-amber-800 text-white font-semibold">
              Save Configuration
            </button>
          </div>
        </div>
        <div className="text-[11px] text-stone-500 border-t border-stone-100 dark:border-stone-800 pt-2">
          Printer Hardware Status: {state.printerStatus.details}
        </div>
      </form>

      {/* Starter Egyptian Café Catalogue Importer */}
      <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold flex items-center gap-2">
            <Coffee className="w-4 h-4" />
            <span>Egyptian Café Starter Catalogue & Inventory Import</span>
          </h3>
          <span className="text-[11px] text-stone-500">
            Idempotent & branch-scoped · Preserves existing edits & tax rates · Editable in Inventory & Menu
          </span>
        </div>
        <p className="text-xs text-stone-600 dark:text-stone-400">
          Populate this branch with 6 bilingual café categories, 42 EGP menu items with sizes and modifiers, barista/kitchen recipes, 29 ingredients with suggested unit costs, 5 Egyptian suppliers, and seating zones. Existing items and tax settings are never overwritten.
        </p>
        <div className="flex flex-wrap gap-4 text-xs">
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={importIncludeTables}
              onChange={(e) => setImportIncludeTables(e.target.checked)}
            />
            <span>Include Tables & Seating Areas (12 tables)</span>
          </label>
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={importOpeningStock}
              onChange={(e) => setImportOpeningStock(e.target.checked)}
            />
            <span>Initialize Suggested Opening Stock (leave unchecked to keep actual stock at 0)</span>
          </label>
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={importSampleCustomers}
              onChange={(e) => setImportSampleCustomers(e.target.checked)}
            />
            <span>Include Removable [Sample] Customers (3)</span>
          </label>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            disabled={importingCatalogue}
            onClick={handleImportStarterCatalogue}
            className="min-h-[40px] px-4 rounded-xl bg-amber-800 text-white text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-60"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{importingCatalogue ? 'Importing Starter Catalogue...' : 'Import Egyptian Café Starter Catalogue'}</span>
          </button>
          {lastImportSummary && (
            <div className="text-[11px] font-mono text-stone-600 dark:text-stone-400">
              Imported: {lastImportSummary.imported.categories} cat · {lastImportSummary.imported.products} prod ·{' '}
              {lastImportSummary.imported.ingredients} ing · {lastImportSummary.imported.recipes} rec ·{' '}
              {lastImportSummary.imported.suppliers} sup · {lastImportSummary.imported.tables} tbl ·{' '}
              Stock initialized: {lastImportSummary.actualStockInitialized ? 'Suggested Par' : '0 (Physical Count Pending)'}
            </div>
          )}
        </div>
      </div>

      {/* LAN Networking & Registered Devices */}
      {state.network && (
        <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold">Local Server LAN Connectivity & Device Access</h3>
            <span className="text-xs font-mono text-stone-500">
              Mode: {state.network.mode.toUpperCase()} · Bind: {state.network.bindHost}:{state.network.port} ·
              Approval Required: {state.network.requireDeviceApproval ? 'Yes' : 'No'}
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 space-y-1">
              <div className="font-semibold text-stone-700 dark:text-stone-300">Café LAN Server Addresses</div>
              {state.network.lanUrls.length === 0 ? (
                <div className="text-stone-500 font-mono">
                  Localhost-only mode (127.0.0.1:{state.network.port}). Set MOMENTO_NETWORK_MODE=lan to allow tablets/KDS.
                </div>
              ) : (
                state.network.lanUrls.map((u) => (
                  <div key={u.address} className="font-mono">
                    {u.url} ({u.interfaceName})
                  </div>
                ))
              )}
              <div className="text-[11px] text-stone-500 pt-1">
                Allowed Subnets: {state.network.allowedSubnets.join(', ')}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 space-y-1">
              <div className="font-semibold text-stone-700 dark:text-stone-300">Registered Café Terminals ({state.devices?.length || 0})</div>
              <div className="divide-y divide-stone-200 dark:divide-stone-800 max-h-36 overflow-y-auto">
                {(state.devices || []).map((dev) => (
                  <div key={String(dev.id)} className="py-1.5 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-mono font-medium truncate">
                        {String(dev.name)} ({String(dev.device_type)})
                      </div>
                      <div className="text-[11px] text-stone-500 font-mono">
                        {String(dev.ip_address || 'local')} · {dev.is_active === 0 ? 'Revoked' : dev.is_approved === 1 ? 'Approved' : 'Pending Approval'}
                      </div>
                    </div>
                    <div className="flex gap-1.5 shrink-0">
                      {dev.is_approved === 0 && (
                        <button
                          type="button"
                          onClick={() => handleDeviceAction('approve_device', String(dev.id))}
                          className="px-2 py-1 rounded-lg bg-amber-800 text-white text-[11px]"
                        >
                          Approve
                        </button>
                      )}
                      {dev.is_active === 1 && (
                        <button
                          type="button"
                          onClick={() => handleDeviceAction('revoke_device', String(dev.id))}
                          className="px-2 py-1 rounded-lg border border-red-300 text-red-700 dark:border-red-900 dark:text-red-400 text-[11px]"
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Offline Sync & Backups */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold flex items-center gap-2">
              <RefreshCw className="w-4 h-4" />
              <span>Offline Sync Outbox</span>
            </h3>
            <button
              type="button"
              onClick={handleRunSync}
              className="min-h-[36px] px-3 rounded-lg bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 text-xs font-medium"
            >
              Sync Now
            </button>
          </div>
          <div className="text-xs text-stone-500 space-y-1">
            <div>
              Cloud Transport: {state.sync.cloudConfigured ? 'Supabase Configured' : 'Offline-Only (Local SQLite Authoritative)'} · Pending:{' '}
              {state.sync.counts.pending || 0} · Synced: {state.sync.counts.synced || 0} · Dead Letters:{' '}
              {state.sync.deadLetterCount}
            </div>
            <div>
              Last Successful Sync: {state.sync.lastSuccessfulSyncAt ? formatCairoDateTime(state.sync.lastSuccessfulSyncAt, locale) : 'Never synced'}
              {state.sync.isStale ? ' · STALE (>15m pending)' : ''}
            </div>
          </div>
          <div className="divide-y divide-stone-100 dark:divide-stone-800 max-h-56 overflow-y-auto text-xs">
            {state.sync.recentEvents.map((ev) => (
              <div key={String(ev.id)} className="py-2 flex justify-between gap-2">
                <div>
                  <div className="font-mono font-medium">{String(ev.event_type)}</div>
                  <div className="text-[11px] text-stone-500 font-mono">{String(ev.idempotency_key)}</div>
                </div>
                <span className="font-mono">{String(ev.status)}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold flex items-center gap-2">
              <Database className="w-4 h-4" />
              <span>SQLite Hot Backups & Restoration Tests</span>
            </h3>
            <button
              type="button"
              onClick={handleCreateBackup}
              className="min-h-[36px] px-3 rounded-lg bg-amber-800 text-white text-xs font-medium"
            >
              Create Verified Backup
            </button>
          </div>
          <div className="divide-y divide-stone-100 dark:divide-stone-800 max-h-56 overflow-y-auto text-xs">
            {state.backups.length === 0 ? (
              <p className="py-6 text-center text-stone-500">No backups created yet.</p>
            ) : (
              state.backups.map((b) => (
                <div key={String(b.id)} className="py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-mono truncate">{String(b.file_path)}</div>
                    <div className="text-[11px] text-stone-500 font-mono">
                      SHA256: {String(b.sha256_checksum).slice(0, 14)}… · {String(b.size_bytes)} B
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleVerifyRestore(String(b.id))}
                    className="min-h-[32px] px-2.5 rounded-lg border border-stone-300 dark:border-stone-700 whitespace-nowrap"
                  >
                    Verify Restore
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Audit Trail */}
      <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5 overflow-x-auto">
        <h3 className="text-sm font-bold mb-3 flex items-center gap-2">
          <ShieldCheck className="w-4 h-4" />
          <span>Security & Financial Audit Trail</span>
        </h3>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-stone-200 dark:border-stone-800 text-stone-500">
              <th className="py-2 text-start">Time (Cairo)</th>
              <th className="py-2 text-start">Actor</th>
              <th className="py-2 text-start">Action</th>
              <th className="py-2 text-start">Entity</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100 dark:divide-stone-800">
            {state.auditLogs.map((a) => (
              <tr key={String(a.id)}>
                <td className="py-2 font-mono">{formatCairoDateTime(String(a.created_at), locale)}</td>
                <td className="py-2">{String(a.actor_name || 'System')}</td>
                <td className="py-2 font-mono">{String(a.action)}</td>
                <td className="py-2 font-mono text-stone-500">
                  {String(a.entity_type)}:{String(a.entity_id).slice(0, 8)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
