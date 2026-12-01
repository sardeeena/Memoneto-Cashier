'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Coffee, LogOut, Moon, Sun } from 'lucide-react';
import {
  getDict,
  hasPermission,
  type AuthEmployee,
  type CategoryRecord,
  type Locale,
  type OrganizationBranchSettings,
  type ProductRecord,
} from '@momento/domain';
import { apiClient } from './api-client';
import { AuthScreen } from './AuthScreen';
import { PosWorkspace } from './PosWorkspace';
import { KdsWorkspace, TablesWorkspace } from './TablesKdsWorkspace';
import { CashWorkspace } from './CashWorkspace';
import { InventoryWorkspace, PurchasingWorkspace } from './InventoryPurchasingWorkspace';
import { OwnerReportsWorkspace, StaffCustomersWorkspace } from './StaffCustomersReportsWorkspace';
import { AdminWorkspace } from './AdminWorkspace';

export function MomentoShell() {
  const [booting, setBooting] = useState(true);
  const [initialized, setInitialized] = useState(true);
  const [employee, setEmployee] = useState<AuthEmployee | null>(null);
  const [locale, setLocale] = useState<Locale>('en');
  const [dark, setDark] = useState(false);
  const [activeTab, setActiveTab] = useState<string>('pos');

  // Shared operational state
  const [settings, setSettings] = useState<OrganizationBranchSettings | null>(null);
  const [categories, setCategories] = useState<CategoryRecord[]>([]);
  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [tables, setTables] = useState<Array<Record<string, unknown>>>([]);
  const [customers, setCustomers] = useState<Array<Record<string, unknown>>>([]);
  const [orders, setOrders] = useState<Array<Record<string, unknown>>>([]);
  const [activeShift, setActiveShift] = useState<{ shift: Record<string, unknown> } | null>(null);
  const [syncPendingCount, setSyncPendingCount] = useState(0);
  const [syncIsStale, setSyncIsStale] = useState(false);

  const t = getDict(locale);

  useEffect(() => {
    document.documentElement.dir = locale === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.lang = locale;
  }, [locale]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  const checkHealth = useCallback(async () => {
    try {
      const h = await apiClient.request<{ initialized: boolean }>('/api/health');
      setInitialized(h.initialized);
    } finally {
      setBooting(false);
    }
  }, []);

  useEffect(() => {
    checkHealth();
  }, [checkHealth]);

  const refreshOperationalState = useCallback(async () => {
    if (!employee) return;
    if (hasPermission(employee.permissions, 'pos:order')) {
      const boot = await apiClient.request<{
        settings: OrganizationBranchSettings;
        menu: { categories: CategoryRecord[]; products: ProductRecord[] };
        orders: Array<Record<string, unknown>>;
        tables: Array<Record<string, unknown>>;
        customers: Array<Record<string, unknown>>;
        activeShift: { shift: Record<string, unknown> } | null;
        sync: { counts: Record<string, number>; isStale?: boolean };
      }>('/api/pos/bootstrap');
      setSettings(boot.settings);
      setCategories(boot.menu.categories);
      setProducts(boot.menu.products);
      setOrders(boot.orders);
      setTables(boot.tables);
      setCustomers(boot.customers);
      setActiveShift(boot.activeShift);
      setSyncPendingCount((boot.sync.counts.pending || 0) + (boot.sync.counts.failed || 0));
      setSyncIsStale(Boolean(boot.sync.isStale));
    } else {
      const me = await apiClient.request<{ settings: OrganizationBranchSettings }>('/api/auth/me');
      setSettings(me.settings);
      if (hasPermission(employee.permissions, 'kds:operate')) {
        setActiveTab('kds');
      }
    }
  }, [employee]);

  useEffect(() => {
    const id = setTimeout(() => {
      void refreshOperationalState();
    }, 0);
    return () => clearTimeout(id);
  }, [refreshOperationalState]);

  const handleSignOut = async () => {
    try {
      await apiClient.request('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore network failure on logout
    }
    apiClient.setToken(null);
    setEmployee(null);
    setSettings(null);
    await checkHealth();
  };

  if (booting) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-stone-50 dark:bg-stone-950 text-xs text-stone-500">
        Loading MOMENTO...
      </div>
    );
  }

  if (!employee) {
    return (
      <AuthScreen
        initialized={initialized}
        locale={locale}
        onToggleLocale={() => setLocale((l) => (l === 'en' ? 'ar' : 'en'))}
        onAuthenticated={({ employee: emp }) => {
          setInitialized(true);
          setEmployee(emp);
          setActiveTab(hasPermission(emp.permissions, 'pos:order') ? 'pos' : 'kds');
        }}
      />
    );
  }

  const navItems = [
    { id: 'pos', label: t.pos, perm: 'pos:order' as const },
    { id: 'tables', label: t.tables, perm: 'tables:manage' as const },
    { id: 'kds', label: t.kds, perm: 'kds:operate' as const },
    { id: 'cash', label: t.cash, perm: 'cash:shift' as const },
    { id: 'inventory', label: t.inventory, perm: 'inventory:view' as const },
    { id: 'purchasing', label: t.purchasing, perm: 'purchasing:manage' as const },
    { id: 'staff', label: t.staffCustomers, perm: 'customers:manage' as const },
    { id: 'reports', label: t.reports, perm: 'reports:owner_financial' as const },
    { id: 'admin', label: t.admin, perm: 'admin:settings' as const },
  ].filter((item) => hasPermission(employee.permissions, item.perm));

  return (
    <div className="min-h-screen flex flex-col bg-stone-50 dark:bg-stone-950 text-stone-900 dark:text-stone-100">
      {/* Top Bar */}
      <header className="no-print sticky top-0 z-30 bg-white/95 dark:bg-stone-900/95 backdrop-blur border-b border-stone-200 dark:border-stone-800 px-4 lg:px-6 h-16 flex items-center justify-between gap-6">
        <div className="flex items-center gap-3 shrink-0">
          <div className="w-9 h-9 rounded-xl bg-amber-800 dark:bg-amber-600 text-white flex items-center justify-center">
            <Coffee className="w-4 h-4" />
          </div>
          <span className="text-base font-bold tracking-tight whitespace-nowrap">
            {settings ? settings.organizationName : t.brand}
          </span>
        </div>

        <nav className="flex items-center gap-1 overflow-x-auto">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`min-h-[38px] px-3 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                activeTab === item.id
                  ? 'bg-amber-800 dark:bg-amber-600 text-white'
                  : 'text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          <span className="hidden xl:inline text-xs text-stone-500 dark:text-stone-400 whitespace-nowrap">
            {employee.fullName} · {employee.role} · Sync Q: {syncPendingCount}
            {syncIsStale ? ' (Stale)' : ''}
          </span>
          <button
            type="button"
            onClick={() => setLocale((l) => (l === 'en' ? 'ar' : 'en'))}
            className="min-h-[36px] px-2.5 rounded-lg border border-stone-200 dark:border-stone-700 text-xs font-medium whitespace-nowrap"
          >
            {t.languageToggle}
          </button>
          <button
            type="button"
            onClick={() => setDark((d) => !d)}
            className="min-h-[36px] w-9 rounded-lg border border-stone-200 dark:border-stone-700 flex items-center justify-center"
            aria-label={t.darkMode}
          >
            {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={handleSignOut}
            className="min-h-[36px] px-3 rounded-lg border border-stone-200 dark:border-stone-700 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{t.signOut}</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto p-4 lg:p-6">
        {activeTab === 'pos' && settings && (
          <PosWorkspace
            employee={employee}
            locale={locale}
            settings={settings}
            categories={categories}
            products={products}
            tables={tables}
            customers={customers}
            orders={orders}
            activeShift={activeShift}
            onRefresh={refreshOperationalState}
            onNavigateTab={setActiveTab}
          />
        )}

        {activeTab === 'tables' && (
          <TablesWorkspace locale={locale} tables={tables} onRefresh={refreshOperationalState} />
        )}

        {activeTab === 'kds' && <KdsWorkspace locale={locale} />}

        {activeTab === 'cash' && (
          <CashWorkspace locale={locale} onRefreshGlobal={refreshOperationalState} />
        )}

        {activeTab === 'inventory' && (
          <InventoryWorkspace locale={locale} onRefreshGlobal={refreshOperationalState} />
        )}

        {activeTab === 'purchasing' && <PurchasingWorkspace locale={locale} />}

        {activeTab === 'staff' && <StaffCustomersWorkspace employee={employee} locale={locale} />}

        {activeTab === 'reports' && <OwnerReportsWorkspace locale={locale} />}

        {activeTab === 'admin' && (
          <AdminWorkspace locale={locale} onRefreshGlobal={refreshOperationalState} />
        )}
      </main>
    </div>
  );
}
