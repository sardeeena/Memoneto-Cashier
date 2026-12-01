'use client';

import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, Pencil, X } from 'lucide-react';
import {
  formatCairoDateTime,
  formatPiastres,
  parseEgpToPiastres,
  type CategoryRecord,
  type Locale,
  type ProductRecord,
} from '@momento/domain';
import { apiClient } from './api-client';

export function InventoryWorkspace({
  locale,
  onRefreshGlobal,
}: {
  locale: Locale;
  onRefreshGlobal: () => Promise<void>;
}) {
  const [menu, setMenu] = useState<{ categories: CategoryRecord[]; products: ProductRecord[] }>({
    categories: [],
    products: [],
  });
  const [inventory, setInventory] = useState<{
    ingredients: Array<Record<string, unknown>>;
    movements: Array<Record<string, unknown>>;
    batches: Array<Record<string, unknown>>;
    recipes: Array<Record<string, unknown>>;
  }>({ ingredients: [], movements: [], batches: [], recipes: [] });
  const [msg, setMsg] = useState<string | null>(null);

  // Category & Product forms
  const [catEn, setCatEn] = useState('');
  const [catAr, setCatAr] = useState('');
  const [pCatId, setPCatId] = useState('');
  const [pSku, setPSku] = useState('');
  const [pEn, setPEn] = useState('');
  const [pAr, setPAr] = useState('');
  const [pPriceEgp, setPPriceEgp] = useState('');
  const [pStation, setPStation] = useState<'barista' | 'kitchen'>('barista');

  // Ingredient form
  const [ingEn, setIngEn] = useState('');
  const [ingAr, setIngAr] = useState('');
  const [ingUnit, setIngUnit] = useState<'g' | 'kg' | 'ml' | 'l' | 'pcs'>('g');
  const [ingMin, setIngMin] = useState('500');
  const [ingCostEgp, setIngCostEgp] = useState('1.50');
  const [ingInitQty, setIngInitQty] = useState('1000');

  // Adjustment form
  const [adjIngId, setAdjIngId] = useState('');
  const [adjType, setAdjType] = useState<'adjustment' | 'wastage' | 'damage' | 'stock_count_variance'>('wastage');
  const [adjDelta, setAdjDelta] = useState('-100');
  const [adjReason, setAdjReason] = useState('');
  const [adjPin, setAdjPin] = useState('');

  // Recipe form
  const [recProdId, setRecProdId] = useState('');
  const [recIngId, setRecIngId] = useState('');
  const [recQty, setRecQty] = useState('18');

  // Inline Ingredient edit
  const [editIngId, setEditIngId] = useState<string | null>(null);
  const [editIngMin, setEditIngMin] = useState('0');
  const [editIngCostEgp, setEditIngCostEgp] = useState('0');

  // Inline Product edit
  const [editProdId, setEditProdId] = useState<string | null>(null);
  const [editProdEn, setEditProdEn] = useState('');
  const [editProdAr, setEditProdAr] = useState('');
  const [editProdPriceEgp, setEditProdPriceEgp] = useState('0');
  const [editProdStation, setEditProdStation] = useState<'barista' | 'kitchen'>('barista');
  const [editProdActive, setEditProdActive] = useState(true);

  const load = async () => {
    const res = await apiClient.request<{
      menu: { categories: CategoryRecord[]; products: ProductRecord[] };
      inventory: {
        ingredients: Array<Record<string, unknown>>;
        movements: Array<Record<string, unknown>>;
        batches: Array<Record<string, unknown>>;
        recipes: Array<Record<string, unknown>>;
      };
    }>('/api/inventory');
    setMenu(res.menu);
    setInventory(res.inventory);
    if (!pCatId && res.menu.categories[0]) setPCatId(res.menu.categories[0].id);
    if (!adjIngId && res.inventory.ingredients[0]) setAdjIngId(String(res.inventory.ingredients[0].id));
    if (!recProdId && res.menu.products[0]) setRecProdId(res.menu.products[0].id);
    if (!recIngId && res.inventory.ingredients[0]) setRecIngId(String(res.inventory.ingredients[0].id));
  };

  useEffect(() => {
    const id = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiClient.request('/api/inventory', {
        method: 'POST',
        body: JSON.stringify({ action: 'create_category', nameEn: catEn, nameAr: catAr, sortOrder: menu.categories.length + 1 }),
      });
      setCatEn('');
      setCatAr('');
      await load();
      await onRefreshGlobal();
      setMsg('Category added.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed');
    }
  };

  const handleCreateProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiClient.request('/api/inventory', {
        method: 'POST',
        body: JSON.stringify({
          action: 'create_product',
          categoryId: pCatId,
          sku: pSku,
          nameEn: pEn,
          nameAr: pAr,
          basePricePiastres: parseEgpToPiastres(pPriceEgp),
          station: pStation,
        }),
      });
      setPSku('');
      setPEn('');
      setPAr('');
      setPPriceEgp('');
      await load();
      await onRefreshGlobal();
      setMsg('Product created.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed');
    }
  };

  const handleCreateIngredient = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiClient.request('/api/inventory', {
        method: 'POST',
        body: JSON.stringify({
          action: 'create_ingredient',
          nameEn: ingEn,
          nameAr: ingAr,
          unit: ingUnit,
          minimumLevelQty: Number(ingMin),
          costPerUnitPiastres: parseEgpToPiastres(ingCostEgp),
          initialQty: Number(ingInitQty),
        }),
      });
      setIngEn('');
      setIngAr('');
      await load();
      setMsg('Ingredient added to inventory.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed');
    }
  };

  const handleAdjustStock = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiClient.request('/api/inventory', {
        method: 'POST',
        body: JSON.stringify({
          action: 'adjust',
          ingredientId: adjIngId,
          movementType: adjType,
          quantityDelta: Number(adjDelta),
          reason: adjReason,
          overridePin: adjPin,
        }),
      });
      setAdjReason('');
      setAdjPin('');
      await load();
      setMsg('Stock adjustment recorded with audit trail.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Adjustment failed');
    }
  };

  const handleSaveRecipe = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiClient.request('/api/inventory', {
        method: 'POST',
        body: JSON.stringify({
          action: 'upsert_recipe',
          productId: recProdId,
          lines: [{ ingredientId: recIngId, quantity: Number(recQty) }],
        }),
      });
      await load();
      setMsg('Product recipe saved.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed');
    }
  };

  const handleSaveIngredientEdit = async (id: string) => {
    try {
      await apiClient.request('/api/inventory', {
        method: 'POST',
        body: JSON.stringify({
          action: 'update_ingredient',
          id,
          minimumLevelQty: Number(editIngMin),
          costPerUnitPiastres: parseEgpToPiastres(editIngCostEgp),
        }),
      });
      setEditIngId(null);
      await load();
      setMsg('Ingredient unit cost and minimum level updated.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed to update ingredient');
    }
  };

  const handleSaveProductEdit = async (id: string) => {
    try {
      await apiClient.request('/api/inventory', {
        method: 'POST',
        body: JSON.stringify({
          action: 'update_product',
          id,
          nameEn: editProdEn,
          nameAr: editProdAr,
          basePricePiastres: parseEgpToPiastres(editProdPriceEgp),
          station: editProdStation,
          isActive: editProdActive,
        }),
      });
      setEditProdId(null);
      await load();
      await onRefreshGlobal();
      setMsg('Product updated.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed to update product');
    }
  };

  const lowStock = inventory.ingredients.filter(
    (ing) => Number(ing.physical_qty) <= Number(ing.minimum_level_qty)
  );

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

      {lowStock.length > 0 && (
        <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 flex items-center gap-2 text-xs text-amber-900 dark:text-amber-200">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>
            Low stock alert ({lowStock.length}):{' '}
            {lowStock.map((i) => `${String(i.name_en)} (${String(i.physical_qty)} ${String(i.unit)})`).join(', ')}
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Create Category */}
        <form
          onSubmit={handleCreateCategory}
          className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-4 space-y-3"
        >
          <h3 className="text-sm font-bold">New Menu Category</h3>
          <input
            required
            value={catEn}
            onChange={(e) => setCatEn(e.target.value)}
            placeholder="Category Name (EN)"
            className="w-full min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
          />
          <input
            required
            value={catAr}
            onChange={(e) => setCatAr(e.target.value)}
            placeholder="اسم التصنيف (عربي)"
            className="w-full min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
          />
          <button type="submit" className="w-full min-h-[40px] rounded-xl bg-amber-800 text-white text-xs font-semibold">
            Add Category
          </button>
        </form>

        {/* Create Product */}
        <form
          onSubmit={handleCreateProduct}
          className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-4 space-y-2.5"
        >
          <h3 className="text-sm font-bold">New Menu Product</h3>
          <div className="grid grid-cols-2 gap-2">
            <select
              required
              value={pCatId}
              onChange={(e) => setPCatId(e.target.value)}
              className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            >
              <option value="">Category</option>
              {menu.categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nameEn}
                </option>
              ))}
            </select>
            <input
              required
              value={pSku}
              onChange={(e) => setPSku(e.target.value)}
              placeholder="SKU (e.g. ESP-01)"
              className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs font-mono"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <input
              required
              value={pEn}
              onChange={(e) => setPEn(e.target.value)}
              placeholder="Product EN"
              className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            />
            <input
              required
              value={pAr}
              onChange={(e) => setPAr(e.target.value)}
              placeholder="المنتج عربي"
              className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <input
              required
              value={pPriceEgp}
              onChange={(e) => setPPriceEgp(e.target.value)}
              placeholder="Price EGP (e.g. 65.00)"
              className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono text-xs"
            />
            <select
              value={pStation}
              onChange={(e) => setPStation(e.target.value as 'barista' | 'kitchen')}
              className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            >
              <option value="barista">Barista</option>
              <option value="kitchen">Kitchen</option>
            </select>
          </div>
          <button type="submit" className="w-full min-h-[40px] rounded-xl bg-amber-800 text-white text-xs font-semibold">
            Add Product
          </button>
        </form>

        {/* Create Ingredient */}
        <form
          onSubmit={handleCreateIngredient}
          className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-4 space-y-2.5"
        >
          <h3 className="text-sm font-bold">New Ingredient</h3>
          <div className="grid grid-cols-2 gap-2">
            <input
              required
              value={ingEn}
              onChange={(e) => setIngEn(e.target.value)}
              placeholder="Ingredient EN"
              className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            />
            <input
              required
              value={ingAr}
              onChange={(e) => setIngAr(e.target.value)}
              placeholder="المكون عربي"
              className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            />
          </div>
          <div className="grid grid-cols-3 gap-2">
            <select
              value={ingUnit}
              onChange={(e) => setIngUnit(e.target.value as 'g' | 'kg' | 'ml' | 'l' | 'pcs')}
              className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            >
              <option value="g">g</option>
              <option value="kg">kg</option>
              <option value="ml">ml</option>
              <option value="l">l</option>
              <option value="pcs">pcs</option>
            </select>
            <input
              required
              value={ingInitQty}
              onChange={(e) => setIngInitQty(e.target.value)}
              placeholder="Init Qty"
              className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono text-xs"
            />
            <input
              required
              value={ingMin}
              onChange={(e) => setIngMin(e.target.value)}
              placeholder="Min Qty"
              className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono text-xs"
            />
          </div>
          <input
            required
            value={ingCostEgp}
            onChange={(e) => setIngCostEgp(e.target.value)}
            placeholder="Unit Cost EGP"
            className="w-full min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono text-xs"
          />
          <button type="submit" className="w-full min-h-[40px] rounded-xl bg-amber-800 text-white text-xs font-semibold">
            Add Ingredient
          </button>
        </form>
      </div>

      {/* Stock Adjustment & Recipe Mapping */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <form
          onSubmit={handleAdjustStock}
          className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-4 space-y-3"
        >
          <h3 className="text-sm font-bold">Stock Adjustment / Wastage / Physical Count</h3>
          <div className="grid grid-cols-3 gap-2">
            <select
              required
              value={adjIngId}
              onChange={(e) => setAdjIngId(e.target.value)}
              className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            >
              <option value="">Ingredient</option>
              {inventory.ingredients.map((i) => (
                <option key={String(i.id)} value={String(i.id)}>
                  {String(i.name_en)} ({String(i.unit)})
                </option>
              ))}
            </select>
            <select
              value={adjType}
              onChange={(e) =>
                setAdjType(e.target.value as 'adjustment' | 'wastage' | 'damage' | 'stock_count_variance')
              }
              className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            >
              <option value="wastage">Wastage</option>
              <option value="damage">Damage</option>
              <option value="adjustment">Manual Adjustment</option>
              <option value="stock_count_variance">Physical Count Variance</option>
            </select>
            <input
              required
              type="number"
              step="any"
              value={adjDelta}
              onChange={(e) => setAdjDelta(e.target.value)}
              placeholder="Delta (+/-)"
              className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono text-xs"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <input
              required
              minLength={3}
              value={adjReason}
              onChange={(e) => setAdjReason(e.target.value)}
              placeholder="Reason (required)"
              className="min-h-[38px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            />
            <input
              required
              type="password"
              value={adjPin}
              onChange={(e) => setAdjPin(e.target.value)}
              placeholder="Authorization PIN"
              className="min-h-[38px] px-3 rounded-xl border border-amber-400 bg-amber-50 dark:bg-amber-950/30 font-mono text-xs"
            />
          </div>
          <button type="submit" className="w-full min-h-[40px] rounded-xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 text-xs font-semibold">
            Record Stock Movement
          </button>
        </form>

        <form
          onSubmit={handleSaveRecipe}
          className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-4 space-y-3"
        >
          <h3 className="text-sm font-bold">Product Recipe Link</h3>
          <div className="grid grid-cols-3 gap-2">
            <select
              required
              value={recProdId}
              onChange={(e) => setRecProdId(e.target.value)}
              className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            >
              <option value="">Product</option>
              {menu.products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.nameEn}
                </option>
              ))}
            </select>
            <select
              required
              value={recIngId}
              onChange={(e) => setRecIngId(e.target.value)}
              className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            >
              <option value="">Ingredient</option>
              {inventory.ingredients.map((i) => (
                <option key={String(i.id)} value={String(i.id)}>
                  {String(i.name_en)} ({String(i.unit)})
                </option>
              ))}
            </select>
            <input
              required
              type="number"
              step="any"
              value={recQty}
              onChange={(e) => setRecQty(e.target.value)}
              placeholder="Qty per unit"
              className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono text-xs"
            />
          </div>
          <button type="submit" className="w-full min-h-[40px] rounded-xl border border-stone-300 dark:border-stone-700 text-xs font-semibold hover:bg-stone-100 dark:hover:bg-stone-800">
            Save Recipe Consumption Rule
          </button>
          <div className="text-[11px] text-stone-500">
            Active recipes: {inventory.recipes.length} configured (auto-deducted upon completed sales).
          </div>
        </form>
      </div>

      {/* Theoretical vs Physical Stock Table */}
      <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5 overflow-x-auto">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h3 className="text-sm font-bold">Ingredients Stock (Actual On-Hand vs Suggested Min Level)</h3>
          <span className="text-[11px] text-stone-500">
            Actual stock defaults to 0 until physical stock count or purchase receiving.
          </span>
        </div>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-stone-200 dark:border-stone-800 text-stone-500">
              <th className="py-2 text-start">Ingredient</th>
              <th className="py-2 text-start">Unit</th>
              <th className="py-2 text-end">Theoretical Stock</th>
              <th className="py-2 text-end">Actual Physical Stock</th>
              <th className="py-2 text-end">Discrepancy</th>
              <th className="py-2 text-end">Suggested Min Level</th>
              <th className="py-2 text-end">Suggested Unit Cost</th>
              <th className="py-2 text-end">Edit</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100 dark:divide-stone-800">
            {inventory.ingredients.map((i) => {
              const id = String(i.id);
              const theo = Number(i.theoretical_qty);
              const phys = Number(i.physical_qty);
              const diff = phys - theo;
              const low = phys <= Number(i.minimum_level_qty);
              const isEditing = editIngId === id;
              return (
                <tr key={id}>
                  <td className="py-2">
                    <div className="font-medium">{String(i.name_en)}</div>
                    <div className="text-[11px] text-stone-500">{String(i.name_ar)}</div>
                  </td>
                  <td className="py-2">{String(i.unit)}</td>
                  <td className="py-2 text-end font-mono tabular-nums">{theo}</td>
                  <td className={`py-2 text-end font-mono tabular-nums ${low ? 'text-red-600 font-bold' : ''}`}>
                    {phys}
                  </td>
                  <td className="py-2 text-end font-mono tabular-nums">{diff}</td>
                  <td className="py-2 text-end font-mono tabular-nums">
                    {isEditing ? (
                      <input
                        type="number"
                        step="any"
                        value={editIngMin}
                        onChange={(e) => setEditIngMin(e.target.value)}
                        className="w-20 px-2 py-1 rounded border border-stone-300 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-end font-mono"
                      />
                    ) : (
                      String(i.minimum_level_qty)
                    )}
                  </td>
                  <td className="py-2 text-end font-mono tabular-nums">
                    {isEditing ? (
                      <input
                        type="text"
                        value={editIngCostEgp}
                        onChange={(e) => setEditIngCostEgp(e.target.value)}
                        className="w-20 px-2 py-1 rounded border border-stone-300 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-end font-mono"
                      />
                    ) : (
                      formatPiastres(Number(i.cost_per_unit_piastres), locale)
                    )}
                  </td>
                  <td className="py-2 text-end">
                    {isEditing ? (
                      <div className="inline-flex gap-1">
                        <button
                          type="button"
                          onClick={() => handleSaveIngredientEdit(id)}
                          className="p-1 rounded bg-emerald-700 text-white"
                          title="Save"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditIngId(null)}
                          className="p-1 rounded border border-stone-300 dark:border-stone-700"
                          title="Cancel"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setEditIngId(id);
                          setEditIngMin(String(i.minimum_level_qty));
                          setEditIngCostEgp((Number(i.cost_per_unit_piastres) / 100).toFixed(2));
                        }}
                        className="p-1 rounded border border-stone-300 dark:border-stone-700"
                        title="Edit ingredient baseline"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Editable Menu Catalogue Table */}
      <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5 overflow-x-auto">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h3 className="text-sm font-bold">Menu Catalogue ({menu.products.length} products)</h3>
          <span className="text-[11px] text-stone-500">Edit product names, EGP prices, preparation stations, or availability.</span>
        </div>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-stone-200 dark:border-stone-800 text-stone-500">
              <th className="py-2 text-start">SKU</th>
              <th className="py-2 text-start">Name (EN)</th>
              <th className="py-2 text-start">Name (AR)</th>
              <th className="py-2 text-start">Station</th>
              <th className="py-2 text-end">Base Price (EGP)</th>
              <th className="py-2 text-center">Active</th>
              <th className="py-2 text-end">Edit</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100 dark:divide-stone-800">
            {menu.products.map((p) => {
              const isEditing = editProdId === p.id;
              return (
                <tr key={p.id}>
                  <td className="py-2 font-mono text-stone-500">{p.sku}</td>
                  <td className="py-2">
                    {isEditing ? (
                      <input
                        value={editProdEn}
                        onChange={(e) => setEditProdEn(e.target.value)}
                        className="w-full px-2 py-1 rounded border border-stone-300 dark:border-stone-700 bg-stone-50 dark:bg-stone-950"
                      />
                    ) : (
                      <span className="font-medium">{p.nameEn}</span>
                    )}
                  </td>
                  <td className="py-2">
                    {isEditing ? (
                      <input
                        value={editProdAr}
                        onChange={(e) => setEditProdAr(e.target.value)}
                        className="w-full px-2 py-1 rounded border border-stone-300 dark:border-stone-700 bg-stone-50 dark:bg-stone-950"
                      />
                    ) : (
                      p.nameAr
                    )}
                  </td>
                  <td className="py-2 capitalize">
                    {isEditing ? (
                      <select
                        value={editProdStation}
                        onChange={(e) => setEditProdStation(e.target.value as 'barista' | 'kitchen')}
                        className="px-2 py-1 rounded border border-stone-300 dark:border-stone-700 bg-stone-50 dark:bg-stone-950"
                      >
                        <option value="barista">Barista</option>
                        <option value="kitchen">Kitchen</option>
                      </select>
                    ) : (
                      p.station
                    )}
                  </td>
                  <td className="py-2 text-end font-mono tabular-nums">
                    {isEditing ? (
                      <input
                        value={editProdPriceEgp}
                        onChange={(e) => setEditProdPriceEgp(e.target.value)}
                        className="w-20 px-2 py-1 rounded border border-stone-300 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-end font-mono"
                      />
                    ) : (
                      formatPiastres(p.basePricePiastres, locale)
                    )}
                  </td>
                  <td className="py-2 text-center">
                    {isEditing ? (
                      <input
                        type="checkbox"
                        checked={editProdActive}
                        onChange={(e) => setEditProdActive(e.target.checked)}
                      />
                    ) : p.isActive ? (
                      'Yes'
                    ) : (
                      'Hidden'
                    )}
                  </td>
                  <td className="py-2 text-end">
                    {isEditing ? (
                      <div className="inline-flex gap-1">
                        <button
                          type="button"
                          onClick={() => handleSaveProductEdit(p.id)}
                          className="p-1 rounded bg-emerald-700 text-white"
                          title="Save"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditProdId(null)}
                          className="p-1 rounded border border-stone-300 dark:border-stone-700"
                          title="Cancel"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setEditProdId(p.id);
                          setEditProdEn(p.nameEn);
                          setEditProdAr(p.nameAr);
                          setEditProdPriceEgp((p.basePricePiastres / 100).toFixed(2));
                          setEditProdStation(p.station);
                          setEditProdActive(p.isActive);
                        }}
                        className="p-1 rounded border border-stone-300 dark:border-stone-700"
                        title="Edit product"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Recent Stock Movements */}
      <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5 overflow-x-auto">
        <h3 className="text-sm font-bold mb-3">Stock Movement Audit Ledger</h3>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-stone-200 dark:border-stone-800 text-stone-500">
              <th className="py-2 text-start">Time</th>
              <th className="py-2 text-start">Ingredient</th>
              <th className="py-2 text-start">Type</th>
              <th className="py-2 text-end">Delta</th>
              <th className="py-2 text-start ps-4">Source / Reason</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100 dark:divide-stone-800">
            {inventory.movements.slice(0, 20).map((m) => (
              <tr key={String(m.id)}>
                <td className="py-2 font-mono">{formatCairoDateTime(String(m.created_at), locale)}</td>
                <td className="py-2">{String(m.ingredient_name_en)}</td>
                <td className="py-2">{String(m.movement_type)}</td>
                <td className="py-2 text-end font-mono tabular-nums">
                  {Number(m.quantity_delta) > 0 ? `+${String(m.quantity_delta)}` : String(m.quantity_delta)}{' '}
                  {String(m.unit)}
                </td>
                <td className="py-2 ps-4 text-stone-500">{String(m.reason)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function PurchasingWorkspace({ locale }: { locale: Locale }) {
  const [data, setData] = useState<{
    suppliers: Array<Record<string, unknown>>;
    invoices: Array<Record<string, unknown>>;
    priceHistory: Array<Record<string, unknown>>;
    returns?: Array<Record<string, unknown>>;
  }>({ suppliers: [], invoices: [], priceHistory: [], returns: [] });
  const [ingredients, setIngredients] = useState<Array<Record<string, unknown>>>([]);
  const [msg, setMsg] = useState<string | null>(null);

  const [supName, setSupName] = useState('');
  const [supPhone, setSupPhone] = useState('');
  const [invSupId, setInvSupId] = useState('');
  const [invNum, setInvNum] = useState('');
  const [invIngId, setInvIngId] = useState('');
  const [invQty, setInvQty] = useState('1000');
  const [invCostEgp, setInvCostEgp] = useState('1.40');
  const [invPaidEgp, setInvPaidEgp] = useState('0.00');
  const [receiveNow, setReceiveNow] = useState(true);

  const [retReason, setRetReason] = useState('');
  const [retPin, setRetPin] = useState('');
  const [retQty, setRetQty] = useState('100');
  const [retCostEgp, setRetCostEgp] = useState('1.40');

  const load = async () => {
    const [pRes, iRes] = await Promise.all([
      apiClient.request<typeof data>('/api/purchasing'),
      apiClient.request<{ inventory: { ingredients: Array<Record<string, unknown>> } }>('/api/inventory'),
    ]);
    setData(pRes);
    setIngredients(iRes.inventory.ingredients);
    if (!invSupId && pRes.suppliers[0]) setInvSupId(String(pRes.suppliers[0].id));
    if (!invIngId && iRes.inventory.ingredients[0]) setInvIngId(String(iRes.inventory.ingredients[0].id));
  };

  useEffect(() => {
    const id = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleCreateSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiClient.request('/api/purchasing', {
      method: 'POST',
      body: JSON.stringify({ action: 'create_supplier', name: supName, phone: supPhone }),
    });
    setSupName('');
    setSupPhone('');
    await load();
    setMsg('Supplier profile saved.');
  };

  const handleCreateInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiClient.request('/api/purchasing', {
        method: 'POST',
        body: JSON.stringify({
          action: 'create_invoice',
          idempotencyKey: crypto.randomUUID(),
          supplierId: invSupId,
          invoiceNumber: invNum,
          paidPiastres: parseEgpToPiastres(invPaidEgp || '0'),
          receiveStockNow: receiveNow,
          items: [
            {
              ingredientId: invIngId,
              quantity: Number(invQty),
              unitCostPiastres: parseEgpToPiastres(invCostEgp),
            },
          ],
        }),
      });
      setInvNum('');
      await load();
      setMsg('Purchase invoice recorded.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Failed');
    }
  };

  const handleReceiveOnce = async (invoiceId: string) => {
    const res = await apiClient.request<{ alreadyReceived: boolean }>('/api/purchasing', {
      method: 'POST',
      body: JSON.stringify({ action: 'receive_invoice', invoiceId }),
    });
    await load();
    setMsg(res.alreadyReceived ? 'Stock was already received for this invoice (prevented duplicate).' : 'Stock received.');
  };

  const handlePayRemaining = async (invoiceId: string, remainingPiastres: number) => {
    await apiClient.request('/api/purchasing', {
      method: 'POST',
      body: JSON.stringify({
        action: 'pay_supplier',
        invoiceId,
        amountPiastres: remainingPiastres,
        method: 'cash',
      }),
    });
    await load();
    setMsg('Supplier payment recorded.');
  };

  const handleSupplierReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiClient.request('/api/purchasing', {
        method: 'POST',
        body: JSON.stringify({
          action: 'supplier_return',
          supplierId: invSupId,
          reason: retReason,
          overridePin: retPin,
          items: [
            {
              ingredientId: invIngId,
              quantity: Number(retQty),
              unitCostPiastres: parseEgpToPiastres(retCostEgp),
            },
          ],
        }),
      });
      setRetReason('');
      setRetPin('');
      await load();
      setMsg('Supplier return recorded and stock/balance adjusted.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Return failed');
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

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <form
          onSubmit={handleCreateSupplier}
          className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-4 space-y-3"
        >
          <h3 className="text-sm font-bold">New Supplier</h3>
          <div className="grid grid-cols-2 gap-2">
            <input
              required
              value={supName}
              onChange={(e) => setSupName(e.target.value)}
              placeholder="Supplier Name"
              className="min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            />
            <input
              value={supPhone}
              onChange={(e) => setSupPhone(e.target.value)}
              placeholder="Phone"
              className="min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            />
          </div>
          <button type="submit" className="w-full min-h-[40px] rounded-xl bg-amber-800 text-white text-xs font-semibold">
            Save Supplier
          </button>
        </form>

        <form
          onSubmit={handleCreateInvoice}
          className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-4 space-y-3"
        >
          <h3 className="text-sm font-bold">Record Purchase Invoice</h3>
          <div className="grid grid-cols-2 gap-2">
            <select
              required
              value={invSupId}
              onChange={(e) => setInvSupId(e.target.value)}
              className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            >
              <option value="">Supplier</option>
              {data.suppliers.map((s) => (
                <option key={String(s.id)} value={String(s.id)}>
                  {String(s.name)}
                </option>
              ))}
            </select>
            <input
              required
              value={invNum}
              onChange={(e) => setInvNum(e.target.value)}
              placeholder="Invoice # (e.g. SUP-104)"
              className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs font-mono"
            />
          </div>
          <div className="grid grid-cols-3 gap-2">
            <select
              required
              value={invIngId}
              onChange={(e) => setInvIngId(e.target.value)}
              className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-xs"
            >
              <option value="">Ingredient</option>
              {ingredients.map((i) => (
                <option key={String(i.id)} value={String(i.id)}>
                  {String(i.name_en)}
                </option>
              ))}
            </select>
            <input
              required
              type="number"
              step="any"
              value={invQty}
              onChange={(e) => setInvQty(e.target.value)}
              placeholder="Qty"
              className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono text-xs"
            />
            <input
              required
              value={invCostEgp}
              onChange={(e) => setInvCostEgp(e.target.value)}
              placeholder="Unit Cost EGP"
              className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono text-xs"
            />
          </div>
          <div className="flex items-center justify-between gap-2 text-xs">
            <input
              value={invPaidEgp}
              onChange={(e) => setInvPaidEgp(e.target.value)}
              placeholder="Paid Now EGP"
              className="w-36 min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono text-xs"
            />
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={receiveNow} onChange={(e) => setReceiveNow(e.target.checked)} />
              <span>Receive Stock Now</span>
            </label>
            <button type="submit" className="min-h-[38px] px-4 rounded-xl bg-amber-800 text-white font-semibold">
              Save Invoice
            </button>
          </div>
        </form>
      </div>

      {/* Suppliers & Balances */}
      <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5 overflow-x-auto">
        <h3 className="text-sm font-bold mb-3">Suppliers & Debts</h3>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-stone-200 dark:border-stone-800 text-stone-500">
              <th className="py-2 text-start">Supplier</th>
              <th className="py-2 text-start">Phone</th>
              <th className="py-2 text-end">Balance Due</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100 dark:divide-stone-800">
            {data.suppliers.map((s) => (
              <tr key={String(s.id)}>
                <td className="py-2 font-medium">{String(s.name)}</td>
                <td className="py-2">{String(s.phone || '—')}</td>
                <td className="py-2 text-end font-mono tabular-nums font-semibold">
                  {formatPiastres(Number(s.balance_due_piastres), locale)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Invoices */}
      <div className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-5 overflow-x-auto">
        <h3 className="text-sm font-bold mb-3">Purchase Invoices</h3>
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-stone-200 dark:border-stone-800 text-stone-500">
              <th className="py-2 text-start">Invoice #</th>
              <th className="py-2 text-start">Supplier</th>
              <th className="py-2 text-end">Total</th>
              <th className="py-2 text-end">Paid</th>
              <th className="py-2 text-center">Stock</th>
              <th className="py-2 text-end">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100 dark:divide-stone-800">
            {data.invoices.map((inv) => {
              const rem = Number(inv.total_piastres) - Number(inv.paid_piastres);
              return (
                <tr key={String(inv.id)}>
                  <td className="py-2 font-mono">{String(inv.invoice_number)}</td>
                  <td className="py-2">{String(inv.supplier_name)}</td>
                  <td className="py-2 text-end font-mono tabular-nums">
                    {formatPiastres(Number(inv.total_piastres), locale)}
                  </td>
                  <td className="py-2 text-end font-mono tabular-nums">
                    {formatPiastres(Number(inv.paid_piastres), locale)}
                  </td>
                  <td className="py-2 text-center">{inv.stock_received === 1 ? 'Received' : 'Pending'}</td>
                  <td className="py-2 text-end space-x-2">
                    {inv.stock_received === 0 && (
                      <button
                        type="button"
                        onClick={() => handleReceiveOnce(String(inv.id))}
                        className="px-2.5 py-1 rounded-lg bg-amber-800 text-white"
                      >
                        Receive Stock
                      </button>
                    )}
                    {rem > 0 && (
                      <button
                        type="button"
                        onClick={() => handlePayRemaining(String(inv.id), rem)}
                        className="px-2.5 py-1 rounded-lg border border-stone-300 dark:border-stone-700"
                      >
                        Pay Balance
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Purchase Returns */}
      <form
        onSubmit={handleSupplierReturn}
        className="bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-2xl p-4 space-y-3"
      >
        <h3 className="text-sm font-bold">Record Supplier Purchase Return</h3>
        <div className="grid grid-cols-1 md:grid-cols-5 gap-2 text-xs">
          <select
            required
            value={invSupId}
            onChange={(e) => setInvSupId(e.target.value)}
            className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950"
          >
            <option value="">Supplier</option>
            {data.suppliers.map((s) => (
              <option key={String(s.id)} value={String(s.id)}>
                {String(s.name)}
              </option>
            ))}
          </select>
          <select
            required
            value={invIngId}
            onChange={(e) => setInvIngId(e.target.value)}
            className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950"
          >
            <option value="">Ingredient</option>
            {ingredients.map((i) => (
              <option key={String(i.id)} value={String(i.id)}>
                {String(i.name_en)}
              </option>
            ))}
          </select>
          <input
            required
            type="number"
            step="any"
            value={retQty}
            onChange={(e) => setRetQty(e.target.value)}
            placeholder="Return Qty"
            className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono"
          />
          <input
            required
            value={retCostEgp}
            onChange={(e) => setRetCostEgp(e.target.value)}
            placeholder="Unit Credit EGP"
            className="min-h-[38px] px-2 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 font-mono"
          />
          <input
            required
            type="password"
            value={retPin}
            onChange={(e) => setRetPin(e.target.value)}
            placeholder="Auth PIN"
            className="min-h-[38px] px-2 rounded-xl border border-amber-400 bg-amber-50 dark:bg-amber-950/30 font-mono"
          />
        </div>
        <div className="flex gap-2 text-xs">
          <input
            required
            minLength={3}
            value={retReason}
            onChange={(e) => setRetReason(e.target.value)}
            placeholder="Return reason (damaged / expired / wrong delivery)"
            className="flex-1 min-h-[38px] px-3 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-950"
          />
          <button type="submit" className="min-h-[38px] px-4 rounded-xl bg-stone-900 dark:bg-stone-100 text-white dark:text-stone-900 font-semibold">
            Submit Return
          </button>
        </div>
      </form>
    </div>
  );
}
