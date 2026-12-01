'use client';

import React, { useEffect, useState } from 'react';
import { formatCairoDateTime, formatPiastres, getDict, parseEgpToPiastres, type Locale } from '@momento/domain';
import { apiClient } from './api-client';

export function CashWorkspace({
  locale,
  onRefreshGlobal,
}: {
  locale: Locale;
  onRefreshGlobal: () => Promise<void>;
}) {
  const t = getDict(locale);
  const [activeShift, setActiveShift] = useState<{
    shift: Record<string, unknown>;
    movements: Array<Record<string, unknown>>;
  } | null>(null);
  const [history, setHistory] = useState<Array<Record<string, unknown>>>([]);
  const [openingEgp, setOpeningEgp] = useState('500.00');
  const [openNotes, setOpenNotes] = useState('');

  const [mvType, setMvType] = useState<'addition' | 'withdrawal' | 'expense'>('expense');
  const [mvAmountEgp, setMvAmountEgp] = useState('');
  const [mvCategory, setMvCategory] = useState('Supplies');
  const [mvReason, setMvReason] = useState('');
  const [mvPin, setMvPin] = useState('');

  const [actualCountEgp, setActualCountEgp] = useState('');
  const [varianceReason, setVarianceReason] = useState('');
  const [closePin, setClosePin] = useState('');
  const [msg, setMsg] = useState<string | null>(null);

  const load = async () => {
    const res = await apiClient.request<{
      activeShift: { shift: Record<string, unknown>; movements: Array<Record<string, unknown>> } | null;
      history: Array<Record<string, unknown>>;
    }>('/api/cash');
    setActiveShift(res.activeShift);
    setHistory(res.history);
  };

  useEffect(() => {
    let active = true;
    apiClient
      .request<{
        activeShift: { shift: Record<string, unknown>; movements: Array<Record<string, unknown>> } | null;
        history: Array<Record<string, unknown>>;
      }>('/api/cash')
      .then((res) => {
        if (active) {
          setActiveShift(res.activeShift);
          setHistory(res.history);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const handleOpen = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiClient.request('/api/cash', {
        method: 'POST',
        body: JSON.stringify({
          action: 'open',
          openingBalancePiastres: parseEgpToPiastres(openingEgp),
          notes: openNotes,
        }),
      });
      await load();
      await onRefreshGlobal();
      setMsg('Cash shift opened.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed to open shift');
    }
  };

  const handleMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiClient.request('/api/cash', {
        method: 'POST',
        body: JSON.stringify({
          action: 'movement',
          type: mvType,
          amountPiastres: parseEgpToPiastres(mvAmountEgp),
          category: mvCategory,
          reason: mvReason,
          overridePin: mvPin || undefined,
        }),
      });
      setMvAmountEgp('');
      setMvReason('');
      setMvPin('');
      await load();
      setMsg('Cash movement recorded.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Cash movement failed');
    }
  };

  const handleClose = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiClient.request<{ variancePiastres: number }>('/api/cash', {
        method: 'POST',
        body: JSON.stringify({
          action: 'close',
          actualBalancePiastres: parseEgpToPiastres(actualCountEgp),
          varianceReason,
          overridePin: closePin || undefined,
        }),
      });
      setActualCountEgp('');
      setVarianceReason('');
      setClosePin('');
      await load();
      await onRefreshGlobal();
      setMsg(`Shift closed. Variance: ${formatPiastres(res.variancePiastres, locale)}`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Shift closure failed');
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

      {!activeShift ? (
        <form
          onSubmit={handleOpen}
          className="max-w-lg bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-6 space-y-4"
        >
          <h3 className="text-base font-bold">{t.openShift}</h3>
          <div>
            <label className="block text-xs text-stone-500 mb-1">{t.openingFloat}</label>
            <input
              required
              value={openingEgp}
              onChange={(e) => setOpeningEgp(e.target.value)}
              className="w-full min-h-[44px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono text-sm"
            />
          </div>
          <div>
            <label className="block text-xs text-stone-500 mb-1">Notes</label>
            <input
              value={openNotes}
              onChange={(e) => setOpenNotes(e.target.value)}
              placeholder="Morning cashier float"
              className="w-full min-h-[44px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            />
          </div>
          <button type="submit" className="w-full min-h-[46px] rounded-xl bg-amber-800 text-white text-sm font-semibold">
            {t.openShift}
          </button>
        </form>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Active Shift Summary & Close */}
          <form
            onSubmit={handleClose}
            className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5 space-y-4"
          >
            <div>
              <h3 className="text-sm font-bold">{t.shiftActive}</h3>
              <p className="text-xs text-stone-500">
                Opened {formatCairoDateTime(String(activeShift.shift.opened_at), locale)} ·{' '}
                {String(activeShift.shift.opened_by_name)}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 space-y-1.5 text-xs">
              <div className="flex justify-between">
                <span>Opening Float</span>
                <span className="font-mono tabular-nums">
                  {formatPiastres(Number(activeShift.shift.opening_balance_piastres), locale)}
                </span>
              </div>
              <div className="flex justify-between font-bold text-sm">
                <span>{t.expectedBalance}</span>
                <span className="font-mono tabular-nums text-amber-800 dark:text-amber-400">
                  {formatPiastres(Number(activeShift.shift.expected_balance_piastres), locale)}
                </span>
              </div>
            </div>

            <div>
              <label className="block text-xs text-stone-500 mb-1">{t.actualCount}</label>
              <input
                required
                value={actualCountEgp}
                onChange={(e) => setActualCountEgp(e.target.value)}
                placeholder="0.00"
                className="w-full min-h-[42px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-stone-500 mb-1">{t.varianceReason}</label>
              <input
                value={varianceReason}
                onChange={(e) => setVarianceReason(e.target.value)}
                placeholder="Required if actual != expected"
                className="w-full min-h-[42px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs text-stone-500 mb-1">Override PIN (if variance & non-manager)</label>
              <input
                type="password"
                value={closePin}
                onChange={(e) => setClosePin(e.target.value)}
                className="w-full min-h-[42px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono text-xs"
              />
            </div>
            <button type="submit" className="w-full min-h-[44px] rounded-xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 text-xs font-semibold">
              {t.closeShift}
            </button>
          </form>

          {/* Cash Additions, Withdrawals & Expenses */}
          <form
            onSubmit={handleMovement}
            className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5 space-y-3"
          >
            <h3 className="text-sm font-bold">Cash Movements & Expenses</h3>
            <select
              value={mvType}
              onChange={(e) => setMvType(e.target.value as 'addition' | 'withdrawal' | 'expense')}
              className="w-full min-h-[42px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            >
              <option value="expense">Petty Cash Expense (-)</option>
              <option value="withdrawal">Cash Drop / Withdrawal (-)</option>
              <option value="addition">Cash Float Addition (+)</option>
            </select>
            <div className="grid grid-cols-2 gap-2">
              <input
                required
                value={mvAmountEgp}
                onChange={(e) => setMvAmountEgp(e.target.value)}
                placeholder="Amount EGP"
                className="min-h-[42px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono text-xs"
              />
              <input
                required
                value={mvCategory}
                onChange={(e) => setMvCategory(e.target.value)}
                placeholder="Category"
                className="min-h-[42px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
              />
            </div>
            <input
              required
              minLength={3}
              value={mvReason}
              onChange={(e) => setMvReason(e.target.value)}
              placeholder="Reason (e.g. Ice delivery / Safe drop)"
              className="w-full min-h-[42px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            />
            <input
              type="password"
              value={mvPin}
              onChange={(e) => setMvPin(e.target.value)}
              placeholder="Manager Override PIN (if required)"
              className="w-full min-h-[42px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono text-xs"
            />
            <button type="submit" className="w-full min-h-[42px] rounded-xl bg-amber-800 text-white text-xs font-semibold">
              Record Movement
            </button>
          </form>

          {/* Shift Movements Log */}
          <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5 space-y-3">
            <h3 className="text-sm font-bold">Current Shift Ledger</h3>
            <div className="divide-y divide-stone-100 dark:divide-stone-800 max-h-72 overflow-y-auto">
              {activeShift.movements.length === 0 ? (
                <p className="text-xs text-stone-500 py-6 text-center">No cash movements recorded yet.</p>
              ) : (
                activeShift.movements.map((m) => (
                  <div key={String(m.id)} className="py-2 text-xs flex justify-between gap-2">
                    <div>
                      <div className="font-medium capitalize">
                        {String(m.type)} · {String(m.category)}
                      </div>
                      <div className="text-[11px] text-stone-500">{String(m.reason)}</div>
                    </div>
                    <div className="font-mono tabular-nums font-semibold">
                      {m.type === 'addition' ? '+' : '-'}
                      {formatPiastres(Number(m.amount_piastres), locale)}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Closed Shifts History */}
      <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5 overflow-x-auto">
        <h3 className="text-sm font-bold mb-3">Shift Reconciliation History</h3>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-stone-200 dark:border-stone-800 text-stone-500 text-start">
              <th className="py-2 text-start">Opened</th>
              <th className="py-2 text-start">Staff</th>
              <th className="py-2 text-start">Status</th>
              <th className="py-2 text-end">Expected</th>
              <th className="py-2 text-end">Actual</th>
              <th className="py-2 text-end">Variance</th>
              <th className="py-2 text-start ps-4">Reason</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100 dark:divide-stone-800">
            {history.map((h) => (
              <tr key={String(h.id)}>
                <td className="py-2 font-mono">{formatCairoDateTime(String(h.opened_at), locale)}</td>
                <td className="py-2">{String(h.opened_by_name)}</td>
                <td className="py-2 capitalize">{String(h.status)}</td>
                <td className="py-2 text-end font-mono tabular-nums">
                  {formatPiastres(Number(h.expected_balance_piastres), locale)}
                </td>
                <td className="py-2 text-end font-mono tabular-nums">
                  {h.actual_balance_piastres != null
                    ? formatPiastres(Number(h.actual_balance_piastres), locale)
                    : '—'}
                </td>
                <td className="py-2 text-end font-mono tabular-nums">
                  {h.variance_piastres != null ? formatPiastres(Number(h.variance_piastres), locale) : '—'}
                </td>
                <td className="py-2 ps-4 text-stone-500">{String(h.variance_reason || '—')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
