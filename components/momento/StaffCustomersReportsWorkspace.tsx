'use client';

import React, { useEffect, useState } from 'react';
import { Download, Printer, Trash2 } from 'lucide-react';
import {
  formatCairoDateTime,
  formatPiastres,
  hasPermission,
  parseEgpToPiastres,
  type AuthEmployee,
  type Locale,
  type RoleCode,
} from '@momento/domain';
import type { OwnerFinancialReport } from '@momento/reporting';
import { apiClient } from './api-client';

export function StaffCustomersWorkspace({
  employee,
  locale,
}: {
  employee: AuthEmployee;
  locale: Locale;
}) {
  const [data, setData] = useState<{
    employees: Array<Record<string, unknown>>;
    attendance: Array<Record<string, unknown>>;
    customers: Array<Record<string, unknown>>;
  }>({ employees: [], attendance: [], customers: [] });
  const [msg, setMsg] = useState<string | null>(null);

  const [empName, setEmpName] = useState('');
  const [empUser, setEmpUser] = useState('');
  const [empPass, setEmpPass] = useState('');
  const [empPin, setEmpPin] = useState('');
  const [empRole, setEmpRole] = useState<RoleCode>('cashier');
  const [empSalaryEgp, setEmpSalaryEgp] = useState('0');

  const [custName, setCustName] = useState('');
  const [custPhone, setCustPhone] = useState('');
  const [custPrefs, setCustPrefs] = useState('');

  const canManageStaff = hasPermission(employee.permissions, 'staff:manage');

  const load = async () => {
    const res = await apiClient.request<typeof data>('/api/staff-customers');
    setData(res);
  };

  useEffect(() => {
    const id = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(id);
  }, []);

  const handleClock = async (clockAction: 'in' | 'out') => {
    try {
      await apiClient.request('/api/staff-customers', {
        method: 'POST',
        body: JSON.stringify({ action: 'attendance', clockAction }),
      });
      await load();
      setMsg(clockAction === 'in' ? 'Clocked in.' : 'Clocked out.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Attendance update failed');
    }
  };

  const handleCreateEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiClient.request('/api/staff-customers', {
        method: 'POST',
        body: JSON.stringify({
          action: 'create_employee',
          fullName: empName,
          username: empUser,
          password: empPass,
          pin: empPin,
          role: empRole,
          baseSalaryPiastres: parseEgpToPiastres(empSalaryEgp || '0'),
        }),
      });
      setEmpName('');
      setEmpUser('');
      setEmpPass('');
      setEmpPin('');
      await load();
      setMsg('Staff account created.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed');
    }
  };

  const handleToggleEmployee = async (employeeId: string, isActive: boolean) => {
    try {
      await apiClient.request('/api/staff-customers', {
        method: 'POST',
        body: JSON.stringify({ action: 'toggle_employee', employeeId, isActive }),
      });
      await load();
      setMsg(isActive ? 'Employee enabled.' : 'Employee disabled and sessions revoked.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed');
    }
  };

  const handleCreateCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiClient.request('/api/staff-customers', {
        method: 'POST',
        body: JSON.stringify({
          action: 'create_customer',
          fullName: custName,
          phone: custPhone,
          preferences: custPrefs,
        }),
      });
      setCustName('');
      setCustPhone('');
      setCustPrefs('');
      await load();
      setMsg('Customer profile saved.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed');
    }
  };

  const handleDeleteSampleCustomer = async (customerId: string, fullName: string) => {
    try {
      await apiClient.request('/api/staff-customers', {
        method: 'POST',
        body: JSON.stringify({ action: 'delete_sample_customer', customerId }),
      });
      await load();
      setMsg(`Removed customer record: ${fullName}`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Cannot remove customer with order history');
    }
  };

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

      {/* Attendance Quick Bar */}
      <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-bold">My Shift Attendance ({employee.fullName})</h3>
          <p className="text-xs text-stone-500">Record clock-in and clock-out timestamps in Africa/Cairo.</p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => handleClock('in')}
            className="min-h-[40px] px-4 rounded-xl bg-emerald-700 text-white text-xs font-semibold"
          >
            Clock In
          </button>
          <button
            type="button"
            onClick={() => handleClock('out')}
            className="min-h-[40px] px-4 rounded-xl border border-stone-300 dark:border-stone-700 text-xs font-semibold"
          >
            Clock Out
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {canManageStaff && (
          <form
            onSubmit={handleCreateEmployee}
            className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5 space-y-3"
          >
            <h3 className="text-sm font-bold">Add Staff Account</h3>
            <div className="grid grid-cols-2 gap-2">
              <input
                required
                value={empName}
                onChange={(e) => setEmpName(e.target.value)}
                placeholder="Full Name"
                className="min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
              />
              <input
                required
                value={empUser}
                onChange={(e) => setEmpUser(e.target.value)}
                placeholder="Username"
                className="min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                required
                type="password"
                minLength={8}
                value={empPass}
                onChange={(e) => setEmpPass(e.target.value)}
                placeholder="Password (min 8 chars)"
                className="min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
              />
              <input
                required
                type="password"
                pattern="\d{4,6}"
                value={empPin}
                onChange={(e) => setEmpPin(e.target.value.replace(/\D/g, ''))}
                placeholder="4-6 digit PIN"
                className="min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono text-xs"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={empRole}
                onChange={(e) => setEmpRole(e.target.value as RoleCode)}
                className="min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
              >
                <option value="cashier">Cashier</option>
                <option value="barista">Barista</option>
                <option value="waiter">Waiter</option>
                <option value="kitchen">Kitchen Staff</option>
                <option value="storekeeper">Storekeeper</option>
                <option value="manager">Manager</option>
                <option value="administrator">Administrator</option>
              </select>
              <input
                value={empSalaryEgp}
                onChange={(e) => setEmpSalaryEgp(e.target.value)}
                placeholder="Base Salary EGP"
                className="min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono text-xs"
              />
            </div>
            <button type="submit" className="w-full min-h-[40px] rounded-xl bg-amber-800 text-white text-xs font-semibold">
              Create Employee
            </button>
          </form>
        )}

        <form
          onSubmit={handleCreateCustomer}
          className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5 space-y-3"
        >
          <h3 className="text-sm font-bold">Add Customer & Loyalty Profile</h3>
          <div className="grid grid-cols-2 gap-2">
            <input
              required
              value={custName}
              onChange={(e) => setCustName(e.target.value)}
              placeholder="Customer Name"
              className="min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            />
            <input
              required
              value={custPhone}
              onChange={(e) => setCustPhone(e.target.value)}
              placeholder="Phone (+20...)"
              className="min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs font-mono"
            />
          </div>
          <input
            value={custPrefs}
            onChange={(e) => setCustPrefs(e.target.value)}
            placeholder="Drink preferences (e.g. Oat milk, no sugar)"
            className="w-full min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
          />
          <button type="submit" className="w-full min-h-[40px] rounded-xl bg-amber-800 text-white text-xs font-semibold">
            Save Customer
          </button>
        </form>
      </div>

      {/* Staff Directory */}
      <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5 overflow-x-auto">
        <h3 className="text-sm font-bold mb-3">Staff Directory</h3>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-stone-200 dark:border-stone-800 text-stone-500">
              <th className="py-2 text-start">Name</th>
              <th className="py-2 text-start">Username</th>
              <th className="py-2 text-start">Role</th>
              <th className="py-2 text-end">Base Salary</th>
              <th className="py-2 text-center">Status</th>
              {canManageStaff && <th className="py-2 text-end">Action</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100 dark:divide-stone-800">
            {data.employees.map((e) => (
              <tr key={String(e.id)}>
                <td className="py-2 font-medium">{String(e.full_name)}</td>
                <td className="py-2 font-mono">{String(e.username)}</td>
                <td className="py-2 capitalize">{String(e.role_code)}</td>
                <td className="py-2 text-end font-mono tabular-nums">
                  {formatPiastres(Number(e.base_salary_piastres), locale)}
                </td>
                <td className="py-2 text-center">{e.is_active === 1 ? 'Active' : 'Disabled'}</td>
                {canManageStaff && (
                  <td className="py-2 text-end">
                    <button
                      type="button"
                      onClick={() => handleToggleEmployee(String(e.id), e.is_active !== 1)}
                      className="px-2.5 py-1 rounded-lg border border-stone-300 dark:border-stone-700"
                    >
                      {e.is_active === 1 ? 'Disable' : 'Enable'}
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Customers & Attendance */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5 overflow-x-auto">
          <h3 className="text-sm font-bold mb-3">Customers & Loyalty</h3>
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-stone-200 dark:border-stone-800 text-stone-500">
                <th className="py-2 text-start">Customer</th>
                <th className="py-2 text-start">Phone</th>
                <th className="py-2 text-end">Points</th>
                <th className="py-2 text-end">Total Spent</th>
                <th className="py-2 text-end">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 dark:divide-stone-800">
              {data.customers.map((c) => {
                const isSample =
                  String(c.full_name).includes('[Sample]') || String(c.preferences || '').includes('[Sample');
                const canDelete = Number(c.total_spent_piastres) === 0;
                return (
                  <tr key={String(c.id)}>
                    <td className="py-2">
                      <div className="font-medium">{String(c.full_name)}</div>
                      {Boolean(c.preferences) && (
                        <div className="text-[11px] text-stone-500 truncate max-w-[200px]">{String(c.preferences)}</div>
                      )}
                    </td>
                    <td className="py-2 font-mono">{String(c.phone)}</td>
                    <td className="py-2 text-end font-mono tabular-nums">{String(c.loyalty_points)}</td>
                    <td className="py-2 text-end font-mono tabular-nums">
                      {formatPiastres(Number(c.total_spent_piastres), locale)}
                    </td>
                    <td className="py-2 text-end">
                      {canDelete && (
                        <button
                          type="button"
                          onClick={() => handleDeleteSampleCustomer(String(c.id), String(c.full_name))}
                          title={isSample ? 'Remove sample customer' : 'Remove unused customer'}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-red-300 text-red-700 dark:border-red-900 dark:text-red-400 text-[11px]"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Remove</span>
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5 overflow-x-auto">
          <h3 className="text-sm font-bold mb-3">Recent Attendance Log</h3>
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-stone-200 dark:border-stone-800 text-stone-500">
                <th className="py-2 text-start">Staff</th>
                <th className="py-2 text-start">Clock In</th>
                <th className="py-2 text-start">Clock Out</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 dark:divide-stone-800">
              {data.attendance.map((a) => (
                <tr key={String(a.id)}>
                  <td className="py-2">{String(a.employee_name)}</td>
                  <td className="py-2 font-mono">{formatCairoDateTime(String(a.clock_in_at), locale)}</td>
                  <td className="py-2 font-mono">
                    {a.clock_out_at ? formatCairoDateTime(String(a.clock_out_at), locale) : 'Active'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function OwnerReportsWorkspace({ locale }: { locale: Locale }) {
  const [report, setReport] = useState<OwnerFinancialReport | null>(null);
  const [fromDate, setFromDate] = useState(() => new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10));
  const [toDate, setToDate] = useState(() => new Date(Date.now() + 86400_000).toISOString().slice(0, 10));

  const load = async () => {
    const res = await apiClient.request<OwnerFinancialReport>(
      `/api/reports/owner?from=${encodeURIComponent(fromDate + 'T00:00:00.000Z')}&to=${encodeURIComponent(toDate + 'T23:59:59.999Z')}`
    );
    setReport(res);
  };

  useEffect(() => {
    const id = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const exportCsv = async () => {
    const csv = await apiClient.request<string>(
      `/api/reports/owner?from=${encodeURIComponent(fromDate + 'T00:00:00.000Z')}&to=${encodeURIComponent(toDate + 'T23:59:59.999Z')}&format=csv`
    );
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `momento-owner-report-${fromDate}-to-${toDate}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!report) {
    return <div className="p-8 text-xs text-stone-500">Loading financial report...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="no-print bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs">
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="min-h-[38px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono"
          />
          <span>to</span>
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="min-h-[38px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono"
          />
          <button type="button" onClick={load} className="min-h-[38px] px-4 rounded-xl bg-amber-800 text-white font-semibold">
            Apply
          </button>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={exportCsv}
            className="min-h-[38px] px-4 rounded-xl border border-stone-300 dark:border-stone-700 text-xs font-medium flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export Excel CSV</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="min-h-[38px] px-4 rounded-xl border border-stone-300 dark:border-stone-700 text-xs font-medium flex items-center gap-1.5"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Print / PDF</span>
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-4">
          <div className="text-xs text-stone-500">Net Collected Sales</div>
          <div className="text-xl font-bold font-mono tabular-nums mt-1">
            {formatPiastres(report.sales.netCollectedPiastres, locale)}
          </div>
          <div className="text-[11px] text-stone-500 mt-1">
            {report.sales.completedOrders} orders · {report.sales.voidedOrders} voids
          </div>
        </div>

        <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-4">
          <div className="text-xs text-stone-500">Estimated Gross Profit</div>
          <div className="text-xl font-bold font-mono tabular-nums mt-1 text-emerald-700 dark:text-emerald-400">
            {formatPiastres(report.profitAndCost.estimatedGrossProfitPiastres, locale)}
          </div>
          <div className="text-[11px] text-stone-500 mt-1">
            COGS {formatPiastres(report.profitAndCost.estimatedCogsPiastres, locale)} · Exp{' '}
            {formatPiastres(report.profitAndCost.expensesPiastres, locale)}
          </div>
        </div>

        <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-4">
          <div className="text-xs text-stone-500">Inventory Valuation</div>
          <div className="text-xl font-bold font-mono tabular-nums mt-1">
            {formatPiastres(report.inventory.totalValuationPiastres, locale)}
          </div>
          <div className="text-[11px] text-stone-500 mt-1">
            {report.inventory.lowStockCount} low stock · Waste{' '}
            {formatPiastres(report.inventory.wasteAndDamageCostPiastres, locale)}
          </div>
        </div>

        <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-4">
          <div className="text-xs text-stone-500">Outstanding Supplier Debt</div>
          <div className="text-xl font-bold font-mono tabular-nums mt-1 text-amber-800 dark:text-amber-400">
            {formatPiastres(report.purchasing.outstandingSupplierDebtPiastres, locale)}
          </div>
          <div className="text-[11px] text-stone-500 mt-1">
            Purchased {formatPiastres(report.purchasing.totalPurchasedPiastres, locale)}
          </div>
        </div>
      </div>

      {/* Payment Breakdown & Ingredient Consumption */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5">
          <h3 className="text-sm font-bold mb-3">Payment Method Breakdown</h3>
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-stone-200 dark:border-stone-800 text-stone-500">
                <th className="py-2 text-start">Method</th>
                <th className="py-2 text-end">Transactions</th>
                <th className="py-2 text-end">Collected</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 dark:divide-stone-800">
              {report.paymentMethods.map((pm) => (
                <tr key={pm.method}>
                  <td className="py-2 uppercase font-medium">{pm.method}</td>
                  <td className="py-2 text-end font-mono tabular-nums">{pm.txCount}</td>
                  <td className="py-2 text-end font-mono tabular-nums">
                    {formatPiastres(pm.collectedPiastres, locale)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5">
          <h3 className="text-sm font-bold mb-3">Ingredient Consumption & Cost</h3>
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-stone-200 dark:border-stone-800 text-stone-500">
                <th className="py-2 text-start">Ingredient</th>
                <th className="py-2 text-end">Consumed</th>
                <th className="py-2 text-end">Est. Cost</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 dark:divide-stone-800">
              {report.inventory.consumptionByIngredient.map((c) => (
                <tr key={c.ingredientId}>
                  <td className="py-2">{c.nameEn}</td>
                  <td className="py-2 text-end font-mono tabular-nums">
                    {c.consumedQty} {c.unit}
                  </td>
                  <td className="py-2 text-end font-mono tabular-nums">
                    {formatPiastres(c.estimatedCostPiastres, locale)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
