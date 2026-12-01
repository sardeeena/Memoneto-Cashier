'use client';

import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  PauseCircle,
  Printer,
  RotateCcw,
  Search,
  Send,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  calculateLineTotalPiastres,
  calculateOrderTotals,
  formatCairoDateTime,
  formatPiastres,
  getDict,
  hasPermission,
  parseEgpToPiastres,
  type AuthEmployee,
  type CategoryRecord,
  type Locale,
  type OrderType,
  type OrganizationBranchSettings,
  type ProductRecord,
} from '@momento/domain';
import { apiClient } from './api-client';

interface CartLine {
  uid: string;
  product: ProductRecord;
  variantId: string | null;
  variantName: string;
  variantDeltaPiastres: number;
  modifierIds: string[];
  modifierNames: string[];
  modifiersTotalPiastres: number;
  quantity: number;
  notes: string;
}

interface PosWorkspaceProps {
  employee: AuthEmployee;
  locale: Locale;
  settings: OrganizationBranchSettings;
  categories: CategoryRecord[];
  products: ProductRecord[];
  tables: Array<Record<string, unknown>>;
  customers: Array<Record<string, unknown>>;
  orders: Array<Record<string, unknown>>;
  activeShift: { shift: Record<string, unknown> } | null;
  onRefresh: () => Promise<void>;
  onNavigateTab: (tab: string) => void;
}

export function PosWorkspace({
  employee,
  locale,
  settings,
  categories,
  products,
  tables,
  customers,
  orders,
  activeShift,
  onRefresh,
  onNavigateTab,
}: PosWorkspaceProps) {
  const t = getDict(locale);
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [orderType, setOrderType] = useState<OrderType>('dine_in');
  const [selectedTableId, setSelectedTableId] = useState<string>('');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [orderNotes, setOrderNotes] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);

  // Discount
  const [discountType, setDiscountType] = useState<'none' | 'fixed' | 'percent'>('none');
  const [discountInput, setDiscountInput] = useState('');
  const [overridePin, setOverridePin] = useState('');

  // Customization modal for product with variants/modifiers
  const [customizingProduct, setCustomizingProduct] = useState<ProductRecord | null>(null);
  const [customVariantId, setCustomVariantId] = useState<string>('');
  const [customModIds, setCustomModIds] = useState<string[]>([]);
  const [customNote, setCustomNote] = useState('');

  // Payment & Receipt modal
  const [activeOrderDetails, setActiveOrderDetails] = useState<{
    order: Record<string, unknown>;
    items: Array<Record<string, unknown>>;
    payments: Array<Record<string, unknown>>;
    printJobs?: Array<Record<string, unknown>>;
  } | null>(null);
  const [showPayModal, setShowPayModal] = useState(false);
  const [payMethod, setPayMethod] = useState<'cash' | 'card' | 'meeza' | 'wallet' | 'bank_transfer' | 'loyalty'>('cash');
  const [payAmountEgp, setPayAmountEgp] = useState('');
  const [tenderedEgp, setTenderedEgp] = useState('');
  const [payReference, setPayReference] = useState('');
  const [splitLines, setSplitLines] = useState<
    Array<{ method: 'cash' | 'card' | 'meeza' | 'wallet' | 'bank_transfer' | 'loyalty'; amountPiastres: number; tenderedPiastres?: number; reference?: string }>
  >([]);
  const [simulatePrinterFailure, setSimulatePrinterFailure] = useState(false);
  const [lastPrintJob, setLastPrintJob] = useState<Record<string, unknown> | null>(null);

  // Order history & void/refund modal
  const [ordersDrawerTab, setOrdersDrawerTab] = useState<'cart' | 'held' | 'recent'>('cart');
  const [voidRefundModal, setVoidRefundModal] = useState<{
    mode: 'void' | 'refund';
    orderId: string;
    orderNumber: string;
    maxRefundPiastres: number;
  } | null>(null);
  const [vrReason, setVrReason] = useState('');
  const [vrPin, setVrPin] = useState('');
  const [vrAmountEgp, setVrAmountEgp] = useState('');
  const [vrMethod, setVrMethod] = useState<'cash' | 'card' | 'meeza' | 'wallet' | 'bank_transfer'>('cash');
  const [vrRestoreStock, setVrRestoreStock] = useState(false);

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (selectedCategory !== 'all' && p.categoryId !== selectedCategory) return false;
      if (!q) return true;
      return (
        p.nameEn.toLowerCase().includes(q) ||
        p.nameAr.includes(q) ||
        p.sku.toLowerCase().includes(q)
      );
    });
  }, [products, selectedCategory, search]);

  const parsedDiscountValue = useMemo(() => {
    if (discountType === 'none' || !discountInput.trim()) return 0;
    try {
      if (discountType === 'fixed') return parseEgpToPiastres(discountInput);
      const pct = Number(discountInput);
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) return 0;
      return Math.round(pct * 100); // basis points
    } catch {
      return 0;
    }
  }, [discountType, discountInput]);

  const cartTotals = useMemo(() => {
    return calculateOrderTotals(
      cart.map((c) => ({
        unitPricePiastres: c.product.basePricePiastres,
        variantDeltaPiastres: c.variantDeltaPiastres,
        modifiersTotalPiastres: c.modifiersTotalPiastres,
        quantity: c.quantity,
      })),
      {
        discountType,
        discountValue: parsedDiscountValue,
        serviceChargeBps: orderType === 'dine_in' ? settings.serviceChargeBps : 0,
        taxBps: settings.taxBps,
        taxInclusive: settings.taxInclusive,
      }
    );
  }, [cart, discountType, parsedDiscountValue, orderType, settings]);

  const addProductToCart = (product: ProductRecord) => {
    if (product.variants.length > 0 || product.modifiers.length > 0) {
      const defVar = product.variants.find((v) => v.isDefault) || product.variants[0];
      setCustomVariantId(defVar?.id || '');
      setCustomModIds([]);
      setCustomNote('');
      setCustomizingProduct(product);
      return;
    }

    setCart((prev) => {
      const idx = prev.findIndex((c) => c.product.id === product.id && !c.variantId && c.modifierIds.length === 0 && !c.notes);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = { ...copy[idx], quantity: copy[idx].quantity + 1 };
        return copy;
      }
      return [
        ...prev,
        {
          uid: crypto.randomUUID(),
          product,
          variantId: null,
          variantName: '',
          variantDeltaPiastres: 0,
          modifierIds: [],
          modifierNames: [],
          modifiersTotalPiastres: 0,
          quantity: 1,
          notes: '',
        },
      ];
    });
  };

  const confirmCustomProduct = () => {
    if (!customizingProduct) return;
    const variant = customizingProduct.variants.find((v) => v.id === customVariantId) || null;
    const mods = customizingProduct.modifiers.filter((m) => customModIds.includes(m.id));
    setCart((prev) => [
      ...prev,
      {
        uid: crypto.randomUUID(),
        product: customizingProduct,
        variantId: variant?.id || null,
        variantName: variant ? (locale === 'ar' ? variant.nameAr : variant.nameEn) : '',
        variantDeltaPiastres: variant?.priceDeltaPiastres || 0,
        modifierIds: mods.map((m) => m.id),
        modifierNames: mods.map((m) => (locale === 'ar' ? m.nameAr : m.nameEn)),
        modifiersTotalPiastres: mods.reduce((a, m) => a + m.pricePiastres, 0),
        quantity: 1,
        notes: customNote,
      },
    ]);
    setCustomizingProduct(null);
  };

  const submitOrder = async (opts: { hold: boolean; openPayAfter: boolean }) => {
    if (cart.length === 0) return;
    setBusy(true);
    setFeedback(null);
    try {
      const details = await apiClient.request<{
        order: Record<string, unknown>;
        items: Array<Record<string, unknown>>;
        payments: Array<Record<string, unknown>>;
      }>('/api/pos/orders', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          orderType,
          tableId: orderType === 'dine_in' && selectedTableId ? selectedTableId : null,
          customerId: selectedCustomerId || null,
          notes: orderNotes,
          discountType,
          discountValue: parsedDiscountValue,
          overridePin: overridePin || undefined,
          hold: opts.hold,
          sendToKitchen: !opts.hold,
          items: cart.map((c) => ({
            productId: c.product.id,
            variantId: c.variantId,
            modifierIds: c.modifierIds,
            quantity: c.quantity,
            notes: c.notes,
          })),
        }),
      });

      setCart([]);
      setOrderNotes('');
      setDiscountType('none');
      setDiscountInput('');
      setOverridePin('');
      await onRefresh();

      if (opts.openPayAfter) {
        const totalP = Number(details.order.total_piastres);
        setActiveOrderDetails(details);
        setSplitLines([]);
        setPayMethod('cash');
        setPayAmountEgp((totalP / 100).toFixed(2));
        setTenderedEgp((totalP / 100).toFixed(2));
        setLastPrintJob(null);
        setShowPayModal(true);
      } else {
        setFeedback({
          type: 'ok',
          text: opts.hold
            ? `Order ${String(details.order.order_number)} held locally.`
            : `Ticket ${String(details.order.order_number)} sent to kitchen/barista.`,
        });
      }
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to create order' });
    } finally {
      setBusy(false);
    }
  };

  const openOrderForPayment = async (orderId: string) => {
    setBusy(true);
    try {
      const details = await apiClient.request<{
        order: Record<string, unknown>;
        items: Array<Record<string, unknown>>;
        payments: Array<Record<string, unknown>>;
        printJobs: Array<Record<string, unknown>>;
      }>(`/api/pos/orders/${orderId}`);
      const due = Number(details.order.total_piastres) - Number(details.order.paid_piastres);
      setActiveOrderDetails(details);
      setSplitLines([]);
      setPayAmountEgp((Math.max(0, due) / 100).toFixed(2));
      setTenderedEgp((Math.max(0, due) / 100).toFixed(2));
      setLastPrintJob(details.printJobs?.[0] || null);
      setShowPayModal(true);
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Could not load order' });
    } finally {
      setBusy(false);
    }
  };

  const addPaymentSplitLine = () => {
    try {
      const amt = parseEgpToPiastres(payAmountEgp);
      if (amt <= 0) return;
      const tendered = payMethod === 'cash' && tenderedEgp ? parseEgpToPiastres(tenderedEgp) : amt;
      setSplitLines((prev) => [
        ...prev,
        { method: payMethod, amountPiastres: amt, tenderedPiastres: tendered, reference: payReference || undefined },
      ]);
      setPayAmountEgp('');
      setPayReference('');
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Invalid payment amount' });
    }
  };

  const handleConfirmPayment = async () => {
    if (!activeOrderDetails) return;
    setBusy(true);
    setFeedback(null);
    try {
      const linesToSend =
        splitLines.length > 0
          ? splitLines
          : [
              {
                method: payMethod,
                amountPiastres: parseEgpToPiastres(payAmountEgp),
                tenderedPiastres: payMethod === 'cash' && tenderedEgp ? parseEgpToPiastres(tenderedEgp) : undefined,
                reference: payReference || undefined,
              },
            ];

      const res = await apiClient.request<{
        orderDetails: {
          order: Record<string, unknown>;
          items: Array<Record<string, unknown>>;
          payments: Array<Record<string, unknown>>;
          printJobs: Array<Record<string, unknown>>;
        };
        printJob: Record<string, unknown> | null;
      }>(`/api/pos/orders/${String(activeOrderDetails.order.id)}`, {
        method: 'POST',
        body: JSON.stringify({
          action: 'pay',
          idempotencyKey: crypto.randomUUID(),
          payments: linesToSend,
          allowPartial: settings.allowPartialPayments,
          overridePin: overridePin || undefined,
          simulatePrinterFailure,
        }),
      });

      setActiveOrderDetails(res.orderDetails);
      setLastPrintJob(res.printJob);
      setSplitLines([]);
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Payment failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleReprint = async () => {
    if (!activeOrderDetails) return;
    setBusy(true);
    try {
      const res = await apiClient.request<{ printJob: Record<string, unknown> }>(
        `/api/pos/orders/${String(activeOrderDetails.order.id)}`,
        {
          method: 'POST',
          body: JSON.stringify({ action: 'reprint', simulatePrinterFailure }),
        }
      );
      setLastPrintJob(res.printJob);
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Reprint failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmPaperPrinted = async () => {
    if (!activeOrderDetails || !lastPrintJob) return;
    await apiClient.request(`/api/pos/orders/${String(activeOrderDetails.order.id)}`, {
      method: 'POST',
      body: JSON.stringify({ action: 'confirm_print', printJobId: lastPrintJob.id }),
    });
    setLastPrintJob((prev) => (prev ? { ...prev, manual_confirmed: 1, manualConfirmed: true } : prev));
  };

  const handleLoadDevSample = async () => {
    setBusy(true);
    try {
      await apiClient.request('/api/admin', {
        method: 'POST',
        body: JSON.stringify({ action: 'dev_seed' }),
      });
      await onRefresh();
      setFeedback({ type: 'ok', text: 'Optional sample café menu loaded for testing.' });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to load sample data' });
    } finally {
      setBusy(false);
    }
  };

  const handleVoidOrRefundSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidRefundModal) return;
    setBusy(true);
    try {
      if (voidRefundModal.mode === 'void') {
        await apiClient.request(`/api/pos/orders/${voidRefundModal.orderId}`, {
          method: 'POST',
          body: JSON.stringify({ action: 'void', reason: vrReason, overridePin: vrPin }),
        });
      } else {
        await apiClient.request(`/api/pos/orders/${voidRefundModal.orderId}`, {
          method: 'POST',
          body: JSON.stringify({
            action: 'refund',
            idempotencyKey: crypto.randomUUID(),
            amountPiastres: parseEgpToPiastres(vrAmountEgp),
            method: vrMethod,
            reason: vrReason,
            restoreStock: vrRestoreStock,
            overridePin: vrPin,
          }),
        });
      }
      setVoidRefundModal(null);
      setVrReason('');
      setVrPin('');
      await onRefresh();
      setFeedback({ type: 'ok', text: `${voidRefundModal.mode === 'void' ? 'Order voided' : 'Refund recorded'} with audit trail.` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Authorization or operation failed' });
    } finally {
      setBusy(false);
    }
  };

  const heldOrders = orders.filter((o) => o.status === 'held');
  const recentOrders = orders.slice(0, 20);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
      {/* Left: Categories, Search & Product Tiles */}
      <div className="lg:col-span-7 xl:col-span-8 space-y-4">
        {!activeShift && (
          <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 flex items-center justify-between gap-3">
            <span className="text-xs font-medium text-amber-900 dark:text-amber-200">
              {t.shiftClosed} — Open a cash shift before accepting cash register sales.
            </span>
            <button
              type="button"
              onClick={() => onNavigateTab('cash')}
              className="min-h-[36px] px-3 rounded-lg bg-amber-800 text-white text-xs font-medium whitespace-nowrap"
            >
              {t.openShift}
            </button>
          </div>
        )}

        {feedback && (
          <div
            className={`p-3 rounded-xl border text-xs flex items-center justify-between ${
              feedback.type === 'ok'
                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-200'
                : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
            }`}
          >
            <span>{feedback.text}</span>
            <button type="button" onClick={() => setFeedback(null)} className="text-xs underline">
              Dismiss
            </button>
          </div>
        )}

        {/* Search & Category Tabs */}
        <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-4 space-y-3">
          <div className="relative">
            <Search className="w-4 h-4 text-stone-400 absolute top-1/2 -translate-y-1/2 start-3.5" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t.searchMenu}
              className="w-full min-h-[44px] ps-10 pe-4 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-sm text-stone-900 dark:text-stone-100"
            />
          </div>

          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            <button
              type="button"
              onClick={() => setSelectedCategory('all')}
              className={`min-h-[40px] px-4 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                selectedCategory === 'all'
                  ? 'bg-amber-800 dark:bg-amber-600 text-white'
                  : 'bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700'
              }`}
            >
              {t.allCategories}
            </button>
            {categories.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setSelectedCategory(cat.id)}
                className={`min-h-[40px] px-4 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  selectedCategory === cat.id
                    ? 'bg-amber-800 dark:bg-amber-600 text-white'
                    : 'bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700'
                }`}
              >
                {locale === 'ar' ? cat.nameAr : cat.nameEn}
              </button>
            ))}
          </div>
        </div>

        {/* Product Grid */}
        {products.length === 0 ? (
          <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-10 text-center space-y-4">
            <p className="text-sm font-medium text-stone-700 dark:text-stone-300">{t.noProductsYet}</p>
            <p className="text-xs text-stone-500 dark:text-stone-400 max-w-md mx-auto">
              Add real categories and menu items in Menu & Inventory, or load optional sample café data for development testing.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3">
              {hasPermission(employee.permissions, 'inventory:adjust') && (
                <button
                  type="button"
                  onClick={() => onNavigateTab('inventory')}
                  className="min-h-[44px] px-5 rounded-xl bg-amber-800 text-white text-xs font-semibold"
                >
                  Configure Menu & Inventory
                </button>
              )}
              {hasPermission(employee.permissions, 'admin:settings') && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleLoadDevSample}
                  className="min-h-[44px] px-5 rounded-xl border border-stone-300 dark:border-stone-700 text-xs font-medium text-stone-700 dark:text-stone-200 hover:bg-stone-100 dark:hover:bg-stone-800"
                >
                  {t.loadDevSample}
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-3">
            {filteredProducts.map((product) => (
              <button
                key={product.id}
                type="button"
                onClick={() => addProductToCart(product)}
                className="min-h-[112px] p-4 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 hover:border-amber-700 dark:hover:border-amber-500 text-start flex flex-col justify-between transition-colors active:scale-[0.99]"
              >
                <div>
                  <div className="text-xs text-stone-500 dark:text-stone-400 font-mono">
                    {product.sku} · {product.station}
                  </div>
                  <div className="text-sm font-semibold text-stone-900 dark:text-stone-100 mt-1 line-clamp-2">
                    {locale === 'ar' ? product.nameAr : product.nameEn}
                  </div>
                </div>
                <div className="mt-3 flex items-center justify-between">
                  <span className="text-sm font-mono font-semibold text-amber-800 dark:text-amber-400 tabular-nums">
                    {formatPiastres(product.basePricePiastres, locale)}
                  </span>
                  {(product.variants.length > 0 || product.modifiers.length > 0) && (
                    <span className="text-[11px] text-stone-400">Options</span>
                  )}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Right: Current Order / Held / Recent Orders Panel */}
      <div className="lg:col-span-5 xl:col-span-4 bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-4 space-y-4">
        <div className="grid grid-cols-3 gap-1 p-1 bg-stone-100 dark:bg-stone-800 rounded-xl">
          <button
            type="button"
            onClick={() => setOrdersDrawerTab('cart')}
            className={`min-h-[40px] rounded-lg text-xs font-medium ${
              ordersDrawerTab === 'cart'
                ? 'bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 shadow-sm'
                : 'text-stone-600 dark:text-stone-400'
            }`}
          >
            {t.currentOrder} ({cart.reduce((a, c) => a + c.quantity, 0)})
          </button>
          <button
            type="button"
            onClick={() => setOrdersDrawerTab('held')}
            className={`min-h-[40px] rounded-lg text-xs font-medium ${
              ordersDrawerTab === 'held'
                ? 'bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 shadow-sm'
                : 'text-stone-600 dark:text-stone-400'
            }`}
          >
            {t.heldOrders} ({heldOrders.length})
          </button>
          <button
            type="button"
            onClick={() => setOrdersDrawerTab('recent')}
            className={`min-h-[40px] rounded-lg text-xs font-medium ${
              ordersDrawerTab === 'recent'
                ? 'bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 shadow-sm'
                : 'text-stone-600 dark:text-stone-400'
            }`}
          >
            Orders ({recentOrders.length})
          </button>
        </div>

        {ordersDrawerTab === 'cart' && (
          <>
            {/* Order Type */}
            <div className="grid grid-cols-3 gap-1.5">
              {(['dine_in', 'takeaway', 'delivery'] as const).map((ot) => (
                <button
                  key={ot}
                  type="button"
                  onClick={() => setOrderType(ot)}
                  className={`min-h-[40px] rounded-xl text-xs font-medium border ${
                    orderType === ot
                      ? 'border-amber-800 bg-amber-800/10 text-amber-900 dark:border-amber-500 dark:bg-amber-500/15 dark:text-amber-300'
                      : 'border-stone-200 dark:border-stone-700 text-stone-600 dark:text-stone-400'
                  }`}
                >
                  {ot === 'dine_in' ? t.dineIn : ot === 'takeaway' ? t.takeaway : t.delivery}
                </button>
              ))}
            </div>

            {orderType === 'dine_in' && (
              <select
                value={selectedTableId}
                onChange={(e) => setSelectedTableId(e.target.value)}
                className="w-full min-h-[42px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs text-stone-900 dark:text-stone-100"
              >
                <option value="">{t.noTable}</option>
                {tables.map((tbl) => (
                  <option key={String(tbl.id)} value={String(tbl.id)}>
                    {String(tbl.name)} · {String(tbl.zone)} ({String(tbl.status)})
                  </option>
                ))}
              </select>
            )}

            <select
              value={selectedCustomerId}
              onChange={(e) => setSelectedCustomerId(e.target.value)}
              className="w-full min-h-[42px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs text-stone-900 dark:text-stone-100"
            >
              <option value="">{t.customerOptional}</option>
              {customers.map((c) => (
                <option key={String(c.id)} value={String(c.id)}>
                  {String(c.full_name)} · {String(c.phone)} ({String(c.loyalty_points)} pts)
                </option>
              ))}
            </select>

            {/* Cart Items */}
            <div className="divide-y divide-stone-100 dark:divide-stone-800 max-h-[280px] overflow-y-auto">
              {cart.length === 0 ? (
                <p className="py-8 text-center text-xs text-stone-500 dark:text-stone-400">{t.emptyCart}</p>
              ) : (
                cart.map((line) => {
                  const lineTotal = calculateLineTotalPiastres({
                    unitPricePiastres: line.product.basePricePiastres,
                    variantDeltaPiastres: line.variantDeltaPiastres,
                    modifiersTotalPiastres: line.modifiersTotalPiastres,
                    quantity: line.quantity,
                  });
                  return (
                    <div key={line.uid} className="py-2.5 flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold text-stone-900 dark:text-stone-100 truncate">
                          {locale === 'ar' ? line.product.nameAr : line.product.nameEn}
                          {line.variantName ? ` (${line.variantName})` : ''}
                        </div>
                        {line.modifierNames.length > 0 && (
                          <div className="text-[11px] text-stone-500 dark:text-stone-400">
                            + {line.modifierNames.join(', ')}
                          </div>
                        )}
                        {line.notes && (
                          <div className="text-[11px] text-amber-800 dark:text-amber-400">
                            Note: {line.notes}
                          </div>
                        )}
                        <div className="text-xs font-mono text-stone-700 dark:text-stone-300 tabular-nums mt-0.5">
                          {formatPiastres(lineTotal, locale)}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            setCart((prev) =>
                              prev
                                .map((c) => (c.uid === line.uid ? { ...c, quantity: c.quantity - 1 } : c))
                                .filter((c) => c.quantity > 0)
                            )
                          }
                          className="w-8 h-8 rounded-lg border border-stone-200 dark:border-stone-700 text-xs font-bold"
                        >
                          -
                        </button>
                        <span className="w-6 text-center text-xs font-mono tabular-nums">{line.quantity}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setCart((prev) =>
                              prev.map((c) => (c.uid === line.uid ? { ...c, quantity: c.quantity + 1 } : c))
                            )
                          }
                          className="w-8 h-8 rounded-lg border border-stone-200 dark:border-stone-700 text-xs font-bold"
                        >
                          +
                        </button>
                        <button
                          type="button"
                          onClick={() => setCart((prev) => prev.filter((c) => c.uid !== line.uid))}
                          className="w-8 h-8 rounded-lg text-stone-400 hover:text-red-600 flex items-center justify-center"
                          aria-label="Remove item"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Discount & Notes */}
            <div className="grid grid-cols-3 gap-2 pt-2 border-t border-stone-200 dark:border-stone-800">
              <select
                value={discountType}
                onChange={(e) => setDiscountType(e.target.value as 'none' | 'fixed' | 'percent')}
                className="min-h-[38px] px-2 rounded-lg border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
              >
                <option value="none">No Discount</option>
                <option value="fixed">EGP Off</option>
                <option value="percent">% Off</option>
              </select>
              <input
                disabled={discountType === 'none'}
                value={discountInput}
                onChange={(e) => setDiscountInput(e.target.value)}
                placeholder={discountType === 'percent' ? '10' : '15.00'}
                className="min-h-[38px] px-2 rounded-lg border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs font-mono disabled:opacity-40"
              />
              {!hasPermission(employee.permissions, 'pos:discount') && discountType !== 'none' ? (
                <input
                  type="password"
                  value={overridePin}
                  onChange={(e) => setOverridePin(e.target.value)}
                  placeholder="Mgr PIN"
                  className="min-h-[38px] px-2 rounded-lg border border-amber-400 bg-amber-50 dark:bg-amber-950/30 text-xs font-mono"
                />
              ) : (
                <input
                  value={orderNotes}
                  onChange={(e) => setOrderNotes(e.target.value)}
                  placeholder={t.orderNotes}
                  className="min-h-[38px] px-2 rounded-lg border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
                />
              )}
            </div>

            {/* Totals Breakdown */}
            <div className="space-y-1.5 pt-2 border-t border-stone-200 dark:border-stone-800 text-xs">
              <div className="flex justify-between text-stone-500 dark:text-stone-400">
                <span>{t.subtotal}</span>
                <span className="font-mono tabular-nums">{formatPiastres(cartTotals.subtotalPiastres, locale)}</span>
              </div>
              {cartTotals.discountPiastres > 0 && (
                <div className="flex justify-between text-emerald-700 dark:text-emerald-400">
                  <span>{t.discount}</span>
                  <span className="font-mono tabular-nums">-{formatPiastres(cartTotals.discountPiastres, locale)}</span>
                </div>
              )}
              {cartTotals.serviceChargePiastres > 0 && (
                <div className="flex justify-between text-stone-500 dark:text-stone-400">
                  <span>{t.serviceCharge}</span>
                  <span className="font-mono tabular-nums">{formatPiastres(cartTotals.serviceChargePiastres, locale)}</span>
                </div>
              )}
              {cartTotals.taxPiastres > 0 && (
                <div className="flex justify-between text-stone-500 dark:text-stone-400">
                  <span>{locale === 'ar' ? settings.taxLabelAr : settings.taxLabelEn}</span>
                  <span className="font-mono tabular-nums">{formatPiastres(cartTotals.taxPiastres, locale)}</span>
                </div>
              )}
              <div className="flex justify-between text-base font-bold text-stone-900 dark:text-stone-100 pt-1">
                <span>{t.total}</span>
                <span className="font-mono tabular-nums">{formatPiastres(cartTotals.totalPiastres, locale)}</span>
              </div>
            </div>

            {/* Primary Actions */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={busy || cart.length === 0}
                onClick={() => submitOrder({ hold: true, openPayAfter: false })}
                className="min-h-[44px] rounded-xl border border-stone-200 dark:border-stone-700 text-xs font-medium flex items-center justify-center gap-1.5 hover:bg-stone-100 dark:hover:bg-stone-800 disabled:opacity-40"
              >
                <PauseCircle className="w-4 h-4" />
                <span>{t.holdOrder}</span>
              </button>
              <button
                type="button"
                disabled={busy || cart.length === 0}
                onClick={() => submitOrder({ hold: false, openPayAfter: false })}
                className="min-h-[44px] rounded-xl border border-stone-200 dark:border-stone-700 text-xs font-medium flex items-center justify-center gap-1.5 hover:bg-stone-100 dark:hover:bg-stone-800 disabled:opacity-40"
              >
                <Send className="w-4 h-4" />
                <span>{t.sendToKitchen}</span>
              </button>
            </div>
            <button
              type="button"
              disabled={busy || cart.length === 0}
              onClick={() => submitOrder({ hold: false, openPayAfter: true })}
              className="w-full min-h-[48px] rounded-xl bg-amber-800 hover:bg-amber-900 dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-sm font-semibold transition-colors disabled:opacity-40"
            >
              {t.payNow} · {formatPiastres(cartTotals.totalPiastres, locale)}
            </button>
          </>
        )}

        {ordersDrawerTab === 'held' && (
          <div className="divide-y divide-stone-100 dark:divide-stone-800 max-h-[480px] overflow-y-auto">
            {heldOrders.length === 0 ? (
              <p className="py-10 text-center text-xs text-stone-500">No held orders.</p>
            ) : (
              heldOrders.map((ord) => (
                <div key={String(ord.id)} className="py-3 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold font-mono">{String(ord.order_number)}</div>
                    <div className="text-[11px] text-stone-500">
                      {String(ord.order_type)} · {formatPiastres(Number(ord.total_piastres), locale)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => openOrderForPayment(String(ord.id))}
                    className="min-h-[36px] px-3 rounded-lg bg-amber-800 text-white text-xs font-medium"
                  >
                    Recall / Pay
                  </button>
                </div>
              ))
            )}
          </div>
        )}

        {ordersDrawerTab === 'recent' && (
          <div className="divide-y divide-stone-100 dark:divide-stone-800 max-h-[480px] overflow-y-auto">
            {recentOrders.map((ord) => {
              const total = Number(ord.total_piastres);
              const paid = Number(ord.paid_piastres);
              const refunded = Number(ord.refunded_piastres);
              const status = String(ord.status);
              return (
                <div key={String(ord.id)} className="py-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold font-mono">
                        {String(ord.order_number)} · {status}
                      </div>
                      <div className="text-[11px] text-stone-500 font-mono tabular-nums">
                        {formatPiastres(total, locale)} · Paid {formatPiastres(paid, locale)}
                        {refunded > 0 ? ` · Refunded ${formatPiastres(refunded, locale)}` : ''}
                      </div>
                      <div className="text-[11px] text-stone-400">
                        {formatCairoDateTime(String(ord.created_at), locale)}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openOrderForPayment(String(ord.id))}
                        className="min-h-[34px] px-2.5 rounded-lg border border-stone-200 dark:border-stone-700 text-xs"
                      >
                        {paid < total && status !== 'cancelled' ? 'Pay' : 'Receipt'}
                      </button>
                      {paid === 0 && status !== 'cancelled' && (
                        <button
                          type="button"
                          onClick={() =>
                            setVoidRefundModal({
                              mode: 'void',
                              orderId: String(ord.id),
                              orderNumber: String(ord.order_number),
                              maxRefundPiastres: 0,
                            })
                          }
                          className="min-h-[34px] px-2.5 rounded-lg border border-red-200 text-red-700 dark:border-red-900 dark:text-red-400 text-xs"
                        >
                          Void
                        </button>
                      )}
                      {paid > refunded && (
                        <button
                          type="button"
                          onClick={() => {
                            const maxR = paid - refunded;
                            setVrAmountEgp((maxR / 100).toFixed(2));
                            setVoidRefundModal({
                              mode: 'refund',
                              orderId: String(ord.id),
                              orderNumber: String(ord.order_number),
                              maxRefundPiastres: maxR,
                            });
                          }}
                          className="min-h-[34px] px-2.5 rounded-lg border border-amber-300 text-amber-800 dark:border-amber-800 dark:text-amber-300 text-xs"
                        >
                          Refund
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Product Variant & Modifier Modal */}
      {customizingProduct && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-6 space-y-4">
            <h3 className="text-base font-bold">
              {locale === 'ar' ? customizingProduct.nameAr : customizingProduct.nameEn}
            </h3>

            {customizingProduct.variants.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-medium text-stone-500">Size / Variant</div>
                <div className="grid grid-cols-2 gap-2">
                  {customizingProduct.variants.map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => setCustomVariantId(v.id)}
                      className={`min-h-[44px] p-2.5 rounded-xl border text-xs text-start ${
                        customVariantId === v.id
                          ? 'border-amber-800 bg-amber-800/10 text-amber-900 dark:border-amber-500 dark:text-amber-300'
                          : 'border-stone-200 dark:border-stone-700'
                      }`}
                    >
                      <div className="font-semibold">{locale === 'ar' ? v.nameAr : v.nameEn}</div>
                      <div className="font-mono text-[11px] text-stone-500">
                        +{formatPiastres(v.priceDeltaPiastres, locale)}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {customizingProduct.modifiers.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-medium text-stone-500">Add-ons / Modifiers</div>
                <div className="space-y-1.5">
                  {customizingProduct.modifiers.map((m) => {
                    const checked = customModIds.includes(m.id);
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() =>
                          setCustomModIds((prev) =>
                            checked ? prev.filter((id) => id !== m.id) : [...prev, m.id]
                          )
                        }
                        className={`w-full min-h-[42px] px-3 rounded-xl border flex items-center justify-between text-xs ${
                          checked
                            ? 'border-amber-800 bg-amber-800/10'
                            : 'border-stone-200 dark:border-stone-700'
                        }`}
                      >
                        <span>{locale === 'ar' ? m.nameAr : m.nameEn}</span>
                        <span className="font-mono">+{formatPiastres(m.pricePiastres, locale)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <input
              value={customNote}
              onChange={(e) => setCustomNote(e.target.value)}
              placeholder="Preparation note (e.g. extra hot, less ice)"
              className="w-full min-h-[42px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            />

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setCustomizingProduct(null)}
                className="flex-1 min-h-[44px] rounded-xl border border-stone-200 dark:border-stone-700 text-xs font-medium"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                onClick={confirmCustomProduct}
                className="flex-1 min-h-[44px] rounded-xl bg-amber-800 text-white text-xs font-semibold"
              >
                Add to Order
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Payment & Receipt Modal */}
      {showPayModal && activeOrderDetails && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="w-full max-w-3xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-6 grid grid-cols-1 md:grid-cols-2 gap-6 max-h-[90vh] overflow-y-auto">
            {/* Left: Payment Collection */}
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-base font-bold font-mono">
                    {String(activeOrderDetails.order.order_number)}
                  </h3>
                  <p className="text-xs text-stone-500">
                    Status: {String(activeOrderDetails.order.status)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowPayModal(false)}
                  className="text-xs text-stone-500 hover:text-stone-900 dark:hover:text-stone-100"
                >
                  Close
                </button>
              </div>

              <div className="p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 space-y-1 text-xs">
                <div className="flex justify-between">
                  <span>{t.total}</span>
                  <span className="font-mono font-bold tabular-nums">
                    {formatPiastres(Number(activeOrderDetails.order.total_piastres), locale)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>{t.paid}</span>
                  <span className="font-mono tabular-nums">
                    {formatPiastres(Number(activeOrderDetails.order.paid_piastres), locale)}
                  </span>
                </div>
                <div className="flex justify-between font-semibold text-amber-800 dark:text-amber-400">
                  <span>{t.balanceDue}</span>
                  <span className="font-mono tabular-nums">
                    {formatPiastres(
                      Math.max(
                        0,
                        Number(activeOrderDetails.order.total_piastres) -
                          Number(activeOrderDetails.order.paid_piastres)
                      ),
                      locale
                    )}
                  </span>
                </div>
              </div>

              {Number(activeOrderDetails.order.paid_piastres) <
                Number(activeOrderDetails.order.total_piastres) && (
                <div className="space-y-3">
                  <div className="grid grid-cols-3 gap-1.5">
                    {(['cash', 'card', 'meeza', 'wallet', 'bank_transfer', 'loyalty'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setPayMethod(m)}
                        className={`min-h-[40px] px-2 rounded-xl border text-xs font-medium ${
                          payMethod === m
                            ? 'border-amber-800 bg-amber-800 text-white dark:bg-amber-600'
                            : 'border-stone-200 dark:border-stone-700'
                        }`}
                      >
                        {m === 'cash'
                          ? t.cashMethod
                          : m === 'card'
                          ? t.cardMethod
                          : m === 'meeza'
                          ? t.meezaMethod
                          : m === 'wallet'
                          ? t.walletMethod
                          : m === 'bank_transfer'
                          ? t.bankMethod
                          : t.loyaltyMethod}
                      </button>
                    ))}
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] text-stone-500 mb-1">Amount (EGP)</label>
                      <input
                        value={payAmountEgp}
                        onChange={(e) => setPayAmountEgp(e.target.value)}
                        className="w-full min-h-[42px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono text-sm"
                      />
                    </div>
                    {payMethod === 'cash' ? (
                      <div>
                        <label className="block text-[11px] text-stone-500 mb-1">{t.amountTendered}</label>
                        <input
                          value={tenderedEgp}
                          onChange={(e) => setTenderedEgp(e.target.value)}
                          className="w-full min-h-[42px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono text-sm"
                        />
                      </div>
                    ) : (
                      <div>
                        <label className="block text-[11px] text-stone-500 mb-1">Reference</label>
                        <input
                          value={payReference}
                          onChange={(e) => setPayReference(e.target.value)}
                          placeholder="Auth / Ref #"
                          className="w-full min-h-[42px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
                        />
                      </div>
                    )}
                  </div>

                  {splitLines.length > 0 && (
                    <div className="p-2.5 rounded-xl border border-stone-200 dark:border-stone-700 space-y-1 text-xs">
                      <div className="font-medium text-stone-500">Split Payment Queue</div>
                      {splitLines.map((sl, idx) => (
                        <div key={idx} className="flex justify-between font-mono">
                          <span>{sl.method}</span>
                          <span>{formatPiastres(sl.amountPiastres, locale)}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex items-center justify-between text-xs">
                    <button
                      type="button"
                      onClick={addPaymentSplitLine}
                      className="underline text-amber-800 dark:text-amber-400"
                    >
                      + Add as Split Payment Line
                    </button>
                    <label className="flex items-center gap-1.5 text-stone-500 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={simulatePrinterFailure}
                        onChange={(e) => setSimulatePrinterFailure(e.target.checked)}
                      />
                      <span>Simulate Print Failure</span>
                    </label>
                  </div>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleConfirmPayment}
                    className="w-full min-h-[48px] rounded-xl bg-amber-800 hover:bg-amber-900 dark:bg-amber-600 text-white text-sm font-semibold disabled:opacity-50"
                  >
                    {busy ? 'Processing...' : t.confirmPayment}
                  </button>
                </div>
              )}
            </div>

            {/* Right: Receipt Preview & Thermal Printer Status */}
            <div className="space-y-3 border-t md:border-t-0 md:border-s border-stone-200 dark:border-stone-800 pt-4 md:pt-0 md:ps-6">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold text-stone-700 dark:text-stone-300">
                  {t.receiptPreview} ({settings.receiptWidthMm}mm)
                </h4>
                <span className="text-[11px] font-mono text-stone-500">
                  {settings.printerMode} · {settings.printerTarget}
                </span>
              </div>

              {lastPrintJob ? (
                <>
                  <div
                    className={`p-2.5 rounded-xl border text-xs flex items-center gap-2 ${
                      lastPrintJob.status === 'printed'
                        ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
                        : 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                    }`}
                  >
                    {lastPrintJob.status === 'printed' ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                    ) : (
                      <XCircle className="w-4 h-4 shrink-0" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="font-medium">
                        {lastPrintJob.status === 'printed'
                          ? `Dispatched via ${String(lastPrintJob.adapter_used || lastPrintJob.adapterUsed)} (Hardware verified: ${lastPrintJob.hardware_verified ? 'Yes' : 'Simulated/Unverified'})`
                          : `Print failed (${String(lastPrintJob.error_message || lastPrintJob.errorMessage)}) — Sale was safely saved!`}
                      </div>
                    </div>
                  </div>

                  <pre className="p-3 rounded-xl bg-stone-50 dark:bg-stone-950 border border-stone-200 dark:border-stone-800 font-mono text-[11px] leading-relaxed overflow-x-auto whitespace-pre">
                    {String(lastPrintJob.payload_text || lastPrintJob.payloadText)}
                  </pre>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={handleReprint}
                      className="min-h-[40px] rounded-xl border border-stone-200 dark:border-stone-700 text-xs font-medium flex items-center justify-center gap-1.5"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>{t.reprintReceipt}</span>
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(lastPrintJob.manual_confirmed || lastPrintJob.manualConfirmed)}
                      onClick={handleConfirmPaperPrinted}
                      className="min-h-[40px] rounded-xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 text-xs font-medium flex items-center justify-center gap-1.5 disabled:opacity-50"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>
                        {lastPrintJob.manual_confirmed || lastPrintJob.manualConfirmed
                          ? 'Paper Confirmed'
                          : t.confirmPrinted}
                      </span>
                    </button>
                  </div>
                </>
              ) : (
                <div className="p-6 rounded-xl border border-dashed border-stone-300 dark:border-stone-700 text-center text-xs text-stone-500">
                  Complete payment to generate ESC/POS receipt & queue printing, or click Reprint for existing bills.
                  <div className="mt-3">
                    <button
                      type="button"
                      onClick={handleReprint}
                      className="min-h-[38px] px-4 rounded-lg border border-stone-300 dark:border-stone-700 text-xs font-medium"
                    >
                      Generate Receipt Preview / Reprint
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Void / Refund Authorization Modal */}
      {voidRefundModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleVoidOrRefundSubmit}
            className="w-full max-w-md bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-6 space-y-4"
          >
            <h3 className="text-base font-bold">
              {voidRefundModal.mode === 'void' ? 'Void Order' : 'Refund Order'} · {voidRefundModal.orderNumber}
            </h3>

            {voidRefundModal.mode === 'refund' && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-stone-500 mb-1">Refund Amount (EGP)</label>
                    <input
                      required
                      value={vrAmountEgp}
                      onChange={(e) => setVrAmountEgp(e.target.value)}
                      className="w-full min-h-[42px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-stone-500 mb-1">Method</label>
                    <select
                      value={vrMethod}
                      onChange={(e) => setVrMethod(e.target.value as 'cash' | 'card' | 'meeza' | 'wallet' | 'bank_transfer')}
                      className="w-full min-h-[42px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
                    >
                      <option value="cash">Cash</option>
                      <option value="card">Card</option>
                      <option value="meeza">Meeza</option>
                      <option value="wallet">Wallet</option>
                      <option value="bank_transfer">Bank Transfer</option>
                    </select>
                  </div>
                </div>
                <label className="flex items-center gap-2 text-xs text-stone-700 dark:text-stone-300">
                  <input
                    type="checkbox"
                    checked={vrRestoreStock}
                    onChange={(e) => setVrRestoreStock(e.target.checked)}
                  />
                  <span>Restore recipe ingredients back to stock</span>
                </label>
              </>
            )}

            <div>
              <label className="block text-xs text-stone-500 mb-1">Reason (Audit Trail)</label>
              <input
                required
                minLength={3}
                value={vrReason}
                onChange={(e) => setVrReason(e.target.value)}
                placeholder="Customer changed order / wrong item"
                className="w-full min-h-[42px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
              />
            </div>

            <div>
              <label className="block text-xs text-stone-500 mb-1">{t.managerPinRequired}</label>
              <input
                required
                type="password"
                inputMode="numeric"
                value={vrPin}
                onChange={(e) => setVrPin(e.target.value)}
                placeholder="4-6 digit PIN"
                className="w-full min-h-[42px] px-3 rounded-xl border border-amber-400 bg-amber-50 dark:bg-amber-950/30 font-mono text-sm"
              />
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setVoidRefundModal(null)}
                className="flex-1 min-h-[44px] rounded-xl border border-stone-200 dark:border-stone-700 text-xs font-medium"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={busy}
                className="flex-1 min-h-[44px] rounded-xl bg-red-700 text-white text-xs font-semibold"
              >
                {t.authorize}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
