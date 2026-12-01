'use client';

import React, { useEffect, useState } from 'react';
import { ArrowRightLeft, GitMerge, Printer, Split, UtensilsCrossed } from 'lucide-react';
import { formatCairoDateTime, formatPiastres, getDict, type Locale, type TicketStatus } from '@momento/domain';
import { apiClient } from './api-client';

interface TablesProps {
  locale: Locale;
  tables: Array<Record<string, unknown>>;
  onRefresh: () => Promise<void>;
}

export function TablesWorkspace({ locale, tables, onRefresh }: TablesProps) {
  const [name, setName] = useState('');
  const [zone, setZone] = useState('Main Hall');
  const [capacity, setCapacity] = useState('4');
  const [transferFrom, setTransferFrom] = useState('');
  const [transferTo, setTransferTo] = useState('');
  const [mergeFrom, setMergeFrom] = useState('');
  const [mergeTo, setMergeTo] = useState('');
  const [splitTargetOrder, setSplitTargetOrder] = useState<{
    orderId: string;
    orderNumber: string;
    items: Array<Record<string, unknown>>;
  } | null>(null);
  const [splitSelectedIds, setSplitSelectedIds] = useState<string[]>([]);
  const [message, setMessage] = useState<string | null>(null);

  const handleCreateTable = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiClient.request('/api/tables', {
        method: 'POST',
        body: JSON.stringify({ action: 'create', name, zone, capacity: Number(capacity) }),
      });
      setName('');
      await onRefresh();
      setMessage('Table created.');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Failed to create table');
    }
  };

  const handleStatusChange = async (tableId: string, status: string) => {
    try {
      await apiClient.request('/api/tables', {
        method: 'POST',
        body: JSON.stringify({ action: 'assign', tableId, status }),
      });
      await onRefresh();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Failed to update status');
    }
  };

  const handleTransfer = async () => {
    if (!transferFrom || !transferTo) return;
    try {
      await apiClient.request('/api/tables', {
        method: 'POST',
        body: JSON.stringify({ action: 'transfer', fromTableId: transferFrom, toTableId: transferTo }),
      });
      await onRefresh();
      setMessage('Table order transferred.');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Transfer failed');
    }
  };

  const handleMerge = async () => {
    if (!mergeFrom || !mergeTo) return;
    try {
      await apiClient.request('/api/tables', {
        method: 'POST',
        body: JSON.stringify({ action: 'merge', sourceTableId: mergeFrom, targetTableId: mergeTo }),
      });
      await onRefresh();
      setMessage('Tables merged cleanly.');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Merge failed');
    }
  };

  const openSplitBill = async (orderId: string, orderNumber: string) => {
    const details = await apiClient.request<{ items: Array<Record<string, unknown>> }>(`/api/pos/orders/${orderId}`);
    setSplitTargetOrder({ orderId, orderNumber, items: details.items });
    setSplitSelectedIds([]);
  };

  const confirmSplitBill = async () => {
    if (!splitTargetOrder || splitSelectedIds.length === 0) return;
    try {
      const res = await apiClient.request<{ splitOrderNumber: string }>(`/api/pos/orders/${splitTargetOrder.orderId}`, {
        method: 'POST',
        body: JSON.stringify({ action: 'split', itemIds: splitSelectedIds }),
      });
      setSplitTargetOrder(null);
      await onRefresh();
      setMessage(`Created split bill ${res.splitOrderNumber}. Open POS Orders tab to settle.`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Split failed');
    }
  };

  return (
    <div className="space-y-6">
      {message && (
        <div className="p-3 rounded-xl bg-stone-100 dark:bg-stone-800 text-xs flex justify-between">
          <span>{message}</span>
          <button type="button" onClick={() => setMessage(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Add Table */}
        <form
          onSubmit={handleCreateTable}
          className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-4 space-y-3"
        >
          <h3 className="text-sm font-semibold">Add Floor Table</h3>
          <div className="grid grid-cols-3 gap-2">
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="T4"
              className="min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            />
            <input
              required
              value={zone}
              onChange={(e) => setZone(e.target.value)}
              placeholder="Patio"
              className="min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            />
            <input
              required
              type="number"
              min={1}
              max={30}
              value={capacity}
              onChange={(e) => setCapacity(e.target.value)}
              className="min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs font-mono"
            />
          </div>
          <button type="submit" className="w-full min-h-[40px] rounded-xl bg-amber-800 text-white text-xs font-medium">
            Add Table
          </button>
        </form>

        {/* Transfer Table */}
        <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-4 space-y-3">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <ArrowRightLeft className="w-4 h-4" />
            <span>Transfer Table Order</span>
          </h3>
          <div className="grid grid-cols-2 gap-2">
            <select
              value={transferFrom}
              onChange={(e) => setTransferFrom(e.target.value)}
              className="min-h-[40px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            >
              <option value="">From Occupied</option>
              {tables
                .filter((t) => Boolean(t.active_order_id))
                .map((t) => (
                  <option key={String(t.id)} value={String(t.id)}>
                    {String(t.name)} ({String(t.active_order_number)})
                  </option>
                ))}
            </select>
            <select
              value={transferTo}
              onChange={(e) => setTransferTo(e.target.value)}
              className="min-h-[40px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            >
              <option value="">To Available</option>
              {tables
                .filter((t) => !t.active_order_id)
                .map((t) => (
                  <option key={String(t.id)} value={String(t.id)}>
                    {String(t.name)} · {String(t.zone)}
                  </option>
                ))}
            </select>
          </div>
          <button
            type="button"
            onClick={handleTransfer}
            className="w-full min-h-[40px] rounded-xl border border-stone-300 dark:border-stone-700 text-xs font-medium hover:bg-stone-100 dark:hover:bg-stone-800"
          >
            Execute Transfer
          </button>
        </div>

        {/* Merge Tables */}
        <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-4 space-y-3">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <GitMerge className="w-4 h-4" />
            <span>Merge Open Tables</span>
          </h3>
          <div className="grid grid-cols-2 gap-2">
            <select
              value={mergeFrom}
              onChange={(e) => setMergeFrom(e.target.value)}
              className="min-h-[40px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            >
              <option value="">Source Table</option>
              {tables
                .filter((t) => Boolean(t.active_order_id))
                .map((t) => (
                  <option key={String(t.id)} value={String(t.id)}>
                    {String(t.name)} ({String(t.active_order_number)})
                  </option>
                ))}
            </select>
            <select
              value={mergeTo}
              onChange={(e) => setMergeTo(e.target.value)}
              className="min-h-[40px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            >
              <option value="">Target Table</option>
              {tables
                .filter((t) => Boolean(t.active_order_id) && String(t.id) !== mergeFrom)
                .map((t) => (
                  <option key={String(t.id)} value={String(t.id)}>
                    {String(t.name)} ({String(t.active_order_number)})
                  </option>
                ))}
            </select>
          </div>
          <button
            type="button"
            onClick={handleMerge}
            className="w-full min-h-[40px] rounded-xl border border-stone-300 dark:border-stone-700 text-xs font-medium hover:bg-stone-100 dark:hover:bg-stone-800"
          >
            Merge Bills
          </button>
        </div>
      </div>

      {/* Floor Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {tables.map((tbl) => {
          const occupied = Boolean(tbl.active_order_id);
          return (
            <div
              key={String(tbl.id)}
              className={`p-4 rounded-2xl border space-y-3 ${
                occupied
                  ? 'bg-amber-50/70 dark:bg-amber-950/25 border-amber-300 dark:border-amber-800'
                  : 'bg-white dark:bg-stone-900 border-stone-200 dark:border-stone-800'
              }`}
            >
              <div className="flex items-start justify-between">
                <div>
                  <div className="text-base font-bold">{String(tbl.name)}</div>
                  <div className="text-xs text-stone-500">
                    {String(tbl.zone)} · {String(tbl.capacity)} seats
                  </div>
                </div>
                <span className="text-xs font-medium text-stone-700 dark:text-stone-300">{String(tbl.status)}</span>
              </div>

              {occupied ? (
                <div className="text-xs space-y-1">
                  <div className="font-mono font-semibold">{String(tbl.active_order_number)}</div>
                  <div className="font-mono tabular-nums text-amber-800 dark:text-amber-400">
                    {formatPiastres(Number(tbl.active_order_total || 0), locale)}
                  </div>
                  <div className="flex gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() => handleStatusChange(String(tbl.id), 'bill_requested')}
                      className="flex-1 min-h-[34px] rounded-lg border border-stone-300 dark:border-stone-700 text-[11px]"
                    >
                      Bill Req
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        openSplitBill(String(tbl.active_order_id), String(tbl.active_order_number))
                      }
                      className="min-h-[34px] px-2 rounded-lg border border-stone-300 dark:border-stone-700 text-[11px] flex items-center gap-1"
                    >
                      <Split className="w-3 h-3" />
                      <span>Split</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      handleStatusChange(String(tbl.id), tbl.status === 'reserved' ? 'available' : 'reserved')
                    }
                    className="w-full min-h-[36px] rounded-lg border border-stone-200 dark:border-stone-700 text-xs"
                  >
                    {tbl.status === 'reserved' ? 'Release Reserve' : 'Mark Reserved'}
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Split Bill Modal */}
      {splitTargetOrder && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-6 space-y-4">
            <h3 className="text-base font-bold">Split Bill · {splitTargetOrder.orderNumber}</h3>
            <p className="text-xs text-stone-500">Select items to move onto a separate split bill:</p>
            <div className="space-y-2 max-h-60 overflow-y-auto">
              {splitTargetOrder.items.map((it) => {
                const id = String(it.id);
                const checked = splitSelectedIds.includes(id);
                return (
                  <label
                    key={id}
                    className="flex items-center justify-between p-2.5 rounded-xl border border-stone-200 dark:border-stone-700 text-xs cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setSplitSelectedIds((prev) =>
                            checked ? prev.filter((x) => x !== id) : [...prev, id]
                          )
                        }
                      />
                      <span>
                        {String(it.quantity)}x {String(it.product_name_en_snapshot)}
                      </span>
                    </span>
                    <span className="font-mono tabular-nums">
                      {formatPiastres(Number(it.line_total_piastres), locale)}
                    </span>
                  </label>
                );
              })}
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setSplitTargetOrder(null)}
                className="flex-1 min-h-[42px] rounded-xl border border-stone-200 dark:border-stone-700 text-xs"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmSplitBill}
                className="flex-1 min-h-[42px] rounded-xl bg-amber-800 text-white text-xs font-semibold"
              >
                Create Split Bill
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function KdsWorkspace({ locale }: { locale: Locale }) {
  const t = getDict(locale);
  const [station, setStation] = useState<'all' | 'barista' | 'kitchen'>('all');
  const [tickets, setTickets] = useState<Array<Record<string, unknown>>>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadTickets = async () => {
    const res = await apiClient.request<{ tickets: Array<Record<string, unknown>> }>(
      `/api/kds?station=${station}`
    );
    setTickets(res.tickets);
  };

  useEffect(() => {
    const init = setTimeout(() => {
      void loadTickets();
    }, 0);
    const poll = setInterval(loadTickets, 5000);
    const clock = setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      clearTimeout(init);
      clearInterval(poll);
      clearInterval(clock);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [station]);

  const advance = async (ticketId: string, status: TicketStatus) => {
    const res = await apiClient.request<{ tickets: Array<Record<string, unknown>> }>('/api/kds', {
      method: 'POST',
      body: JSON.stringify({ action: 'status', ticketId, status }),
    });
    setTickets(res.tickets);
  };

  const reprintTicket = async (ticketId: string) => {
    await apiClient.request('/api/kds', {
      method: 'POST',
      body: JSON.stringify({ action: 'print', ticketId, isReprint: true }),
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-stone-100 dark:bg-stone-800 rounded-xl">
          {(['all', 'barista', 'kitchen'] as const).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setStation(s)}
              className={`min-h-[38px] px-4 rounded-lg text-xs font-medium capitalize ${
                station === s
                  ? 'bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 shadow-sm'
                  : 'text-stone-600 dark:text-stone-400'
              }`}
            >
              {s}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={loadTickets}
          className="min-h-[38px] px-4 rounded-xl border border-stone-200 dark:border-stone-700 text-xs"
        >
          Refresh Tickets
        </button>
      </div>

      {tickets.length === 0 ? (
        <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-12 text-center text-xs text-stone-500">
          <UtensilsCrossed className="w-6 h-6 mx-auto mb-2 opacity-50" />
          No preparation tickets in queue.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {tickets.map((tk) => {
            const items = JSON.parse(String(tk.items_json || '[]')) as Array<{
              nameEn: string;
              nameAr: string;
              variantNameEn?: string;
              modifiersText?: string;
              notes?: string;
              quantity: number;
            }>;
            const elapsedSec = Math.max(
              0,
              Math.floor((nowMs - new Date(String(tk.created_at)).getTime()) / 1000)
            );
            const mins = Math.floor(elapsedSec / 60);
            const secs = elapsedSec % 60;
            const status = String(tk.status) as TicketStatus;

            return (
              <div
                key={String(tk.id)}
                className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-4 flex flex-col justify-between gap-4"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2 pb-2 border-b border-stone-100 dark:border-stone-800">
                    <div>
                      <div className="text-sm font-bold font-mono">
                        {String(tk.order_number)} · {String(tk.station).toUpperCase()}
                      </div>
                      <div className="text-xs text-stone-500">
                        {tk.table_name ? `Table ${String(tk.table_name)}` : 'Counter / Takeaway'} ·{' '}
                        {formatCairoDateTime(String(tk.created_at), locale)}
                      </div>
                    </div>
                    <div className="text-end">
                      <div className="text-xs font-semibold uppercase text-amber-800 dark:text-amber-400">
                        {status}
                      </div>
                      <div className="text-xs font-mono tabular-nums text-stone-500">
                        {mins}:{String(secs).padStart(2, '0')}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2">
                    {items.map((it, idx) => (
                      <div key={idx} className="text-xs">
                        <div className="font-semibold">
                          {it.quantity}x {locale === 'ar' ? it.nameAr : it.nameEn}
                          {it.variantNameEn ? ` (${it.variantNameEn})` : ''}
                        </div>
                        {it.modifiersText && (
                          <div className="text-[11px] text-stone-500">+ {it.modifiersText}</div>
                        )}
                        {it.notes && (
                          <div className="text-[11px] text-amber-800 dark:text-amber-400">
                            Note: {it.notes}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-2 border-t border-stone-100 dark:border-stone-800">
                  {status === 'new' && (
                    <button
                      type="button"
                      onClick={() => advance(String(tk.id), 'preparing')}
                      className="flex-1 min-h-[42px] rounded-xl bg-amber-800 text-white text-xs font-semibold"
                    >
                      Start {t.preparingTicket}
                    </button>
                  )}
                  {status === 'preparing' && (
                    <button
                      type="button"
                      onClick={() => advance(String(tk.id), 'ready')}
                      className="flex-1 min-h-[42px] rounded-xl bg-emerald-700 text-white text-xs font-semibold"
                    >
                      Mark {t.readyTicket}
                    </button>
                  )}
                  {status === 'ready' && (
                    <button
                      type="button"
                      onClick={() => advance(String(tk.id), 'delivered')}
                      className="flex-1 min-h-[42px] rounded-xl bg-stone-800 dark:bg-stone-200 text-white dark:text-stone-900 text-xs font-semibold"
                    >
                      Mark {t.deliveredTicket}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => reprintTicket(String(tk.id))}
                    className="min-h-[42px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 text-xs"
                    title="Print Ticket"
                  >
                    <Printer className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
