import crypto from 'node:crypto';
import type { SqliteDatabase } from '@momento/database';
import { withTransaction } from '@momento/database';
import { convertIngredientUnit, type AuthEmployee, type CategoryRecord, type IngredientUnit, type ProductRecord } from '@momento/domain';
import { recordAuditEvent, verifyOverridePin } from '@momento/auth';
import { enqueueOutboxEvent } from '@momento/sync';

export function getMenuCatalog(db: SqliteDatabase, branchId: string): {
  categories: CategoryRecord[];
  products: ProductRecord[];
} {
  const catRows = db
    .prepare('SELECT * FROM categories WHERE branch_id = ? AND is_active = 1 ORDER BY sort_order ASC, name_en ASC')
    .all(branchId) as Array<Record<string, unknown>>;

  const prodRows = db
    .prepare('SELECT * FROM products WHERE branch_id = ? AND is_active = 1 ORDER BY name_en ASC')
    .all(branchId) as Array<Record<string, unknown>>;

  const variantRows = db
    .prepare('SELECT * FROM product_variants WHERE branch_id = ?')
    .all(branchId) as Array<Record<string, unknown>>;

  const modRows = db
    .prepare('SELECT * FROM product_modifiers WHERE branch_id = ? AND is_active = 1')
    .all(branchId) as Array<Record<string, unknown>>;

  return {
    categories: catRows.map((c) => ({
      id: String(c.id),
      nameEn: String(c.name_en),
      nameAr: String(c.name_ar),
      sortOrder: Number(c.sort_order),
      isActive: c.is_active === 1,
    })),
    products: prodRows.map((p) => {
      const pid = String(p.id);
      return {
        id: pid,
        categoryId: String(p.category_id),
        sku: String(p.sku),
        nameEn: String(p.name_en),
        nameAr: String(p.name_ar),
        descriptionEn: String(p.description_en || ''),
        descriptionAr: String(p.description_ar || ''),
        basePricePiastres: Number(p.base_price_piastres),
        station: (p.station === 'kitchen' ? 'kitchen' : 'barista') as 'barista' | 'kitchen',
        isActive: p.is_active === 1,
        variants: variantRows
          .filter((v) => String(v.product_id) === pid)
          .map((v) => ({
            id: String(v.id),
            productId: pid,
            nameEn: String(v.name_en),
            nameAr: String(v.name_ar),
            priceDeltaPiastres: Number(v.price_delta_piastres),
            isDefault: v.is_default === 1,
          })),
        modifiers: modRows
          .filter((m) => String(m.product_id) === pid)
          .map((m) => ({
            id: String(m.id),
            productId: pid,
            nameEn: String(m.name_en),
            nameAr: String(m.name_ar),
            pricePiastres: Number(m.price_piastres),
            isActive: m.is_active === 1,
          })),
      };
    }),
  };
}

export function createCategory(
  db: SqliteDatabase,
  actor: AuthEmployee,
  input: { nameEn: string; nameAr: string; sortOrder: number }
) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO categories (id, organization_id, branch_id, name_en, name_ar, sort_order, is_active, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
  ).run(id, actor.organizationId, actor.branchId, input.nameEn, input.nameAr, input.sortOrder, new Date().toISOString());
  return getMenuCatalog(db, actor.branchId);
}

export function updateCategory(
  db: SqliteDatabase,
  actor: AuthEmployee,
  input: { id: string; nameEn: string; nameAr: string; sortOrder: number; isActive: boolean }
) {
  const res = db
    .prepare(
      `UPDATE categories SET name_en = ?, name_ar = ?, sort_order = ?, is_active = ?
       WHERE id = ? AND branch_id = ? AND organization_id = ?`
    )
    .run(input.nameEn, input.nameAr, input.sortOrder, input.isActive ? 1 : 0, input.id, actor.branchId, actor.organizationId);
  if (res.changes === 0) throw new Error('Category not found in branch');
  return getMenuCatalog(db, actor.branchId);
}

export function createProduct(
  db: SqliteDatabase,
  actor: AuthEmployee,
  input: {
    categoryId: string;
    sku: string;
    nameEn: string;
    nameAr: string;
    descriptionEn: string;
    descriptionAr: string;
    basePricePiastres: number;
    station: 'barista' | 'kitchen';
    variants: Array<{ nameEn: string; nameAr: string; priceDeltaPiastres: number; isDefault: boolean }>;
    modifiers: Array<{ nameEn: string; nameAr: string; pricePiastres: number }>;
  }
) {
  return withTransaction(db, () => {
    const cat = db
      .prepare('SELECT id FROM categories WHERE id = ? AND branch_id = ?')
      .get(input.categoryId, actor.branchId) as { id: string } | undefined;
    if (!cat) throw new Error('Category not found in branch');

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO products (id, organization_id, branch_id, category_id, sku, name_en, name_ar, description_en, description_ar, base_price_piastres, station, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(
      id,
      actor.organizationId,
      actor.branchId,
      input.categoryId,
      input.sku,
      input.nameEn,
      input.nameAr,
      input.descriptionEn,
      input.descriptionAr,
      input.basePricePiastres,
      input.station,
      now,
      now
    );

    for (const v of input.variants) {
      db.prepare(
        `INSERT INTO product_variants (id, organization_id, branch_id, product_id, name_en, name_ar, price_delta_piastres, is_default)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(crypto.randomUUID(), actor.organizationId, actor.branchId, id, v.nameEn, v.nameAr, v.priceDeltaPiastres, v.isDefault ? 1 : 0);
    }

    for (const m of input.modifiers) {
      db.prepare(
        `INSERT INTO product_modifiers (id, organization_id, branch_id, product_id, name_en, name_ar, price_piastres, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
      ).run(crypto.randomUUID(), actor.organizationId, actor.branchId, id, m.nameEn, m.nameAr, m.pricePiastres);
    }

    return getMenuCatalog(db, actor.branchId);
  });
}

export function updateProduct(
  db: SqliteDatabase,
  actor: AuthEmployee,
  input: {
    id: string;
    categoryId?: string;
    nameEn?: string;
    nameAr?: string;
    descriptionEn?: string;
    descriptionAr?: string;
    basePricePiastres?: number;
    station?: 'barista' | 'kitchen';
    isActive?: boolean;
  }
) {
  return withTransaction(db, () => {
    const existing = db
      .prepare('SELECT * FROM products WHERE id = ? AND branch_id = ? AND organization_id = ?')
      .get(input.id, actor.branchId, actor.organizationId) as Record<string, unknown> | undefined;
    if (!existing) throw new Error('Product not found in branch');

    if (input.categoryId) {
      const cat = db
        .prepare('SELECT id FROM categories WHERE id = ? AND branch_id = ?')
        .get(input.categoryId, actor.branchId) as { id: string } | undefined;
      if (!cat) throw new Error('Category not found in branch');
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE products
       SET category_id = ?, name_en = ?, name_ar = ?, description_en = ?, description_ar = ?,
           base_price_piastres = ?, station = ?, is_active = ?, updated_at = ?
       WHERE id = ? AND branch_id = ?`
    ).run(
      input.categoryId ?? String(existing.category_id),
      input.nameEn ?? String(existing.name_en),
      input.nameAr ?? String(existing.name_ar),
      input.descriptionEn ?? String(existing.description_en || ''),
      input.descriptionAr ?? String(existing.description_ar || ''),
      input.basePricePiastres ?? Number(existing.base_price_piastres),
      input.station ?? String(existing.station),
      input.isActive === undefined ? Number(existing.is_active) : input.isActive ? 1 : 0,
      now,
      input.id,
      actor.branchId
    );

    recordAuditEvent(db, {
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      employeeId: actor.id,
      action: 'menu.product_updated',
      entityType: 'product',
      entityId: input.id,
      details: input,
    });

    return getMenuCatalog(db, actor.branchId);
  });
}

export function listInventoryState(db: SqliteDatabase, branchId: string) {
  const ingredients = db
    .prepare('SELECT * FROM ingredients WHERE branch_id = ? ORDER BY name_en ASC')
    .all(branchId);

  const movements = db
    .prepare(
      `SELECT sm.*, i.name_en as ingredient_name_en, i.unit as unit
       FROM stock_movements sm
       JOIN ingredients i ON i.id = sm.ingredient_id
       WHERE sm.branch_id = ?
       ORDER BY sm.created_at DESC LIMIT 80`
    )
    .all(branchId);

  const batches = db
    .prepare(
      `SELECT sb.*, i.name_en as ingredient_name_en, i.unit
       FROM stock_batches sb
       JOIN ingredients i ON i.id = sb.ingredient_id
       WHERE sb.branch_id = ? AND sb.quantity_remaining > 0
       ORDER BY sb.expires_at ASC NULLS LAST, sb.received_at ASC`
    )
    .all(branchId);

  const recipes = db
    .prepare(
      `SELECT r.id, r.product_id, r.variant_id, p.name_en as product_name_en, pv.name_en as variant_name_en
       FROM recipes r
       JOIN products p ON p.id = r.product_id
       LEFT JOIN product_variants pv ON pv.id = r.variant_id
       WHERE r.branch_id = ?`
    )
    .all(branchId) as Array<Record<string, unknown>>;

  const recipeItems = db
    .prepare(
      `SELECT ri.*, i.name_en as ingredient_name_en, i.unit
       FROM recipe_items ri
       JOIN ingredients i ON i.id = ri.ingredient_id
       WHERE i.branch_id = ?`
    )
    .all(branchId) as Array<Record<string, unknown>>;

  const recipesWithLines = recipes.map((r) => ({
    ...r,
    lines: recipeItems.filter((ri) => ri.recipe_id === r.id),
  }));

  const stockCounts = db
    .prepare(
      `SELECT sc.*, e.full_name as counted_by_name
       FROM stock_counts sc
       JOIN employees e ON e.id = sc.counted_by_employee_id
       WHERE sc.branch_id = ?
       ORDER BY sc.created_at DESC LIMIT 20`
    )
    .all(branchId);

  return { ingredients, movements, batches, recipes: recipesWithLines, stockCounts };
}

export function createIngredient(
  db: SqliteDatabase,
  actor: AuthEmployee,
  input: {
    nameEn: string;
    nameAr: string;
    unit: 'g' | 'kg' | 'ml' | 'l' | 'pcs';
    minimumLevelQty: number;
    costPerUnitPiastres: number;
    location: string;
    initialQty: number;
  }
) {
  return withTransaction(db, () => {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO ingredients (id, organization_id, branch_id, name_en, name_ar, unit, theoretical_qty, physical_qty, minimum_level_qty, cost_per_unit_piastres, location, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      actor.organizationId,
      actor.branchId,
      input.nameEn,
      input.nameAr,
      input.unit,
      input.initialQty,
      input.initialQty,
      input.minimumLevelQty,
      input.costPerUnitPiastres,
      input.location,
      now,
      now
    );

    if (input.initialQty > 0) {
      db.prepare(
        `INSERT INTO stock_movements (id, organization_id, branch_id, ingredient_id, movement_type, quantity_delta, unit_cost_piastres, source_type, source_id, reason, location, employee_id, created_at)
         VALUES (?, ?, ?, ?, 'opening_balance', ?, ?, 'ingredient', ?, 'Initial stock balance', ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        actor.organizationId,
        actor.branchId,
        id,
        input.initialQty,
        input.costPerUnitPiastres,
        id,
        input.location,
        actor.id,
        now
      );
    }

    return listInventoryState(db, actor.branchId);
  });
}

export function updateIngredient(
  db: SqliteDatabase,
  actor: AuthEmployee,
  input: {
    id: string;
    nameEn?: string;
    nameAr?: string;
    minimumLevelQty?: number;
    costPerUnitPiastres?: number;
    location?: string;
  }
) {
  return withTransaction(db, () => {
    const existing = db
      .prepare('SELECT * FROM ingredients WHERE id = ? AND branch_id = ? AND organization_id = ?')
      .get(input.id, actor.branchId, actor.organizationId) as Record<string, unknown> | undefined;
    if (!existing) throw new Error('Ingredient not found in branch');

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE ingredients
       SET name_en = ?, name_ar = ?, minimum_level_qty = ?, cost_per_unit_piastres = ?, location = ?, updated_at = ?
       WHERE id = ? AND branch_id = ?`
    ).run(
      input.nameEn ?? String(existing.name_en),
      input.nameAr ?? String(existing.name_ar),
      input.minimumLevelQty ?? Number(existing.minimum_level_qty),
      input.costPerUnitPiastres ?? Number(existing.cost_per_unit_piastres),
      input.location ?? String(existing.location),
      now,
      input.id,
      actor.branchId
    );

    recordAuditEvent(db, {
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      employeeId: actor.id,
      action: 'inventory.ingredient_updated',
      entityType: 'ingredient',
      entityId: input.id,
      details: input,
    });

    return listInventoryState(db, actor.branchId);
  });
}

export function adjustIngredientStock(
  db: SqliteDatabase,
  actor: AuthEmployee,
  input: {
    ingredientId: string;
    movementType: 'adjustment' | 'wastage' | 'damage' | 'transfer' | 'stock_count_variance';
    quantityDelta: number;
    reason: string;
    location: string;
    targetLocation?: string;
    overridePin: string;
  }
) {
  return withTransaction(db, () => {
    const authorizer = verifyOverridePin(db, actor.organizationId, input.overridePin, 'inventory:adjust', actor.branchId);
    const ing = db
      .prepare('SELECT * FROM ingredients WHERE id = ? AND branch_id = ?')
      .get(input.ingredientId, actor.branchId) as
      | { id: string; theoretical_qty: number; physical_qty: number; cost_per_unit_piastres: number }
      | undefined;
    if (!ing) throw new Error('Ingredient not found');

    const now = new Date().toISOString();
    if (input.movementType === 'stock_count_variance') {
      // Physical count reconciles physical_qty directly without erasing theoretical discrepancy tracking
      db.prepare('UPDATE ingredients SET physical_qty = physical_qty + ?, updated_at = ? WHERE id = ?').run(
        input.quantityDelta,
        now,
        ing.id
      );
    } else {
      db.prepare(
        'UPDATE ingredients SET theoretical_qty = theoretical_qty + ?, physical_qty = physical_qty + ?, updated_at = ? WHERE id = ?'
      ).run(input.quantityDelta, input.quantityDelta, now, ing.id);
    }

    const mvId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO stock_movements (id, organization_id, branch_id, ingredient_id, movement_type, quantity_delta, unit_cost_piastres, source_type, source_id, reason, location, employee_id, authorized_by_employee_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'manual_adjustment', ?, ?, ?, ?, ?, ?)`
    ).run(
      mvId,
      actor.organizationId,
      actor.branchId,
      ing.id,
      input.movementType,
      input.quantityDelta,
      ing.cost_per_unit_piastres,
      mvId,
      input.reason,
      input.targetLocation ? `${input.location} -> ${input.targetLocation}` : input.location,
      actor.id,
      authorizer.id,
      now
    );

    recordAuditEvent(db, {
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      employeeId: actor.id,
      authorizedByEmployeeId: authorizer.id,
      action: `inventory.${input.movementType}`,
      entityType: 'ingredient',
      entityId: ing.id,
      details: { quantityDelta: input.quantityDelta, reason: input.reason },
    });

    enqueueOutboxEvent(db, {
      idempotencyKey: `stock-adj-${mvId}`,
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      aggregateType: 'stock_movement',
      aggregateId: mvId,
      eventType: `inventory.${input.movementType}`,
      payload: { ingredientId: ing.id, quantityDelta: input.quantityDelta, reason: input.reason },
    });

    return listInventoryState(db, actor.branchId);
  });
}

export function upsertRecipe(
  db: SqliteDatabase,
  actor: AuthEmployee,
  input: {
    productId: string;
    variantId?: string | null;
    lines: Array<{ ingredientId: string; quantity: number; unit?: IngredientUnit }>;
  }
) {
  return withTransaction(db, () => {
    const now = new Date().toISOString();
    const variantId = input.variantId || null;

    const existing = variantId
      ? (db
          .prepare('SELECT id FROM recipes WHERE product_id = ? AND variant_id = ? AND branch_id = ?')
          .get(input.productId, variantId, actor.branchId) as { id: string } | undefined)
      : (db
          .prepare('SELECT id FROM recipes WHERE product_id = ? AND variant_id IS NULL AND branch_id = ?')
          .get(input.productId, actor.branchId) as { id: string } | undefined);

    const recipeId = existing?.id || crypto.randomUUID();
    if (existing) {
      db.prepare('UPDATE recipes SET updated_at = ? WHERE id = ?').run(now, recipeId);
      db.prepare('DELETE FROM recipe_items WHERE recipe_id = ?').run(recipeId);
    } else {
      db.prepare(
        `INSERT INTO recipes (id, organization_id, branch_id, product_id, variant_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(recipeId, actor.organizationId, actor.branchId, input.productId, variantId, now);
    }

    for (const line of input.lines) {
      const ing = db
        .prepare('SELECT id, unit FROM ingredients WHERE id = ? AND branch_id = ?')
        .get(line.ingredientId, actor.branchId) as { id: string; unit: IngredientUnit } | undefined;
      if (!ing) throw new Error(`Ingredient not found in branch: ${line.ingredientId}`);

      const convertedQty = line.unit ? convertIngredientUnit(line.quantity, line.unit, ing.unit) : line.quantity;
      db.prepare(
        `INSERT INTO recipe_items (id, recipe_id, ingredient_id, quantity) VALUES (?, ?, ?, ?)`
      ).run(crypto.randomUUID(), recipeId, line.ingredientId, convertedQty);
    }

    return listInventoryState(db, actor.branchId);
  });
}

export function recordStockCount(
  db: SqliteDatabase,
  actor: AuthEmployee,
  input: {
    notes: string;
    overridePin: string;
    lines: Array<{ ingredientId: string; countedQty: number }>;
  }
) {
  return withTransaction(db, () => {
    const authorizer = verifyOverridePin(db, actor.organizationId, input.overridePin, 'inventory:adjust', actor.branchId);
    const now = new Date().toISOString();
    const countId = crypto.randomUUID();

    db.prepare(
      `INSERT INTO stock_counts (id, organization_id, branch_id, counted_by_employee_id, authorized_by_employee_id, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(countId, actor.organizationId, actor.branchId, actor.id, authorizer.id, input.notes, now);

    for (const line of input.lines) {
      const ing = db
        .prepare('SELECT id, theoretical_qty, physical_qty, cost_per_unit_piastres FROM ingredients WHERE id = ? AND branch_id = ?')
        .get(line.ingredientId, actor.branchId) as
        | { id: string; theoretical_qty: number; physical_qty: number; cost_per_unit_piastres: number }
        | undefined;
      if (!ing) throw new Error(`Ingredient not found: ${line.ingredientId}`);

      const variance = line.countedQty - ing.theoretical_qty;
      const physDelta = line.countedQty - ing.physical_qty;

      db.prepare(
        `INSERT INTO stock_count_lines (id, stock_count_id, ingredient_id, theoretical_qty, counted_qty, variance_qty)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(crypto.randomUUID(), countId, ing.id, ing.theoretical_qty, line.countedQty, variance);

      db.prepare('UPDATE ingredients SET physical_qty = ?, updated_at = ? WHERE id = ?').run(
        line.countedQty,
        now,
        ing.id
      );

      if (physDelta !== 0) {
        db.prepare(
          `INSERT INTO stock_movements (id, organization_id, branch_id, ingredient_id, movement_type, quantity_delta, unit_cost_piastres, source_type, source_id, reason, location, employee_id, authorized_by_employee_id, created_at)
           VALUES (?, ?, ?, ?, 'stock_count_variance', ?, ?, 'stock_count', ?, ?, 'main_store', ?, ?, ?)`
        ).run(
          crypto.randomUUID(),
          actor.organizationId,
          actor.branchId,
          ing.id,
          physDelta,
          ing.cost_per_unit_piastres,
          countId,
          input.notes || `Stock count variance (theoretical ${ing.theoretical_qty}, counted ${line.countedQty})`,
          actor.id,
          authorizer.id,
          now
        );
      }
    }

    recordAuditEvent(db, {
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      employeeId: actor.id,
      authorizedByEmployeeId: authorizer.id,
      action: 'inventory.stock_count',
      entityType: 'stock_count',
      entityId: countId,
      details: { lineCount: input.lines.length, notes: input.notes },
    });

    enqueueOutboxEvent(db, {
      idempotencyKey: `stock-count-${countId}`,
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      aggregateType: 'stock_count',
      aggregateId: countId,
      eventType: 'inventory.stock_count',
      payload: { countId, lineCount: input.lines.length },
    });

    return listInventoryState(db, actor.branchId);
  });
}
