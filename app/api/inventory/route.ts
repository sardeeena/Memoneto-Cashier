import { NextRequest, NextResponse } from 'next/server';
import { handleApiError, requireApiAuth } from '@/lib/server/api-context';
import {
  adjustIngredientStock,
  createCategory,
  createIngredient,
  createProduct,
  getMenuCatalog,
  listInventoryState,
  recordStockCount,
  updateCategory,
  updateIngredient,
  updateProduct,
  upsertRecipe,
} from '@momento/core';
import {
  createCategorySchema,
  createIngredientSchema,
  createProductSchema,
  stockAdjustmentSchema,
  stockCountSchema,
  updateCategorySchema,
  updateIngredientSchema,
  updateProductSchema,
  upsertRecipeSchema,
} from '@momento/validation';

export async function GET(req: NextRequest) {
  try {
    const { db, actor } = requireApiAuth(req, 'inventory:view');
    return NextResponse.json({
      menu: getMenuCatalog(db, actor.branchId),
      inventory: listInventoryState(db, actor.branchId),
    });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const action = String(body.action || '');

    if (action === 'adjust') {
      const { db, actor } = requireApiAuth(req, 'inventory:view');
      const parsed = stockAdjustmentSchema.parse(body);
      return NextResponse.json({ inventory: adjustIngredientStock(db, actor, parsed) });
    }
    if (action === 'stock_count') {
      const { db, actor } = requireApiAuth(req, 'inventory:view');
      const parsed = stockCountSchema.parse(body);
      return NextResponse.json({ inventory: recordStockCount(db, actor, parsed) });
    }

    const { db, actor } = requireApiAuth(req, 'inventory:adjust');

    if (action === 'create_category') {
      const parsed = createCategorySchema.parse(body);
      return NextResponse.json({ menu: createCategory(db, actor, parsed) }, { status: 201 });
    }
    if (action === 'update_category') {
      const parsed = updateCategorySchema.parse(body);
      return NextResponse.json({ menu: updateCategory(db, actor, parsed) });
    }
    if (action === 'create_product') {
      const parsed = createProductSchema.parse(body);
      return NextResponse.json({ menu: createProduct(db, actor, parsed) }, { status: 201 });
    }
    if (action === 'update_product') {
      const parsed = updateProductSchema.parse(body);
      return NextResponse.json({ menu: updateProduct(db, actor, parsed) });
    }
    if (action === 'create_ingredient') {
      const parsed = createIngredientSchema.parse(body);
      return NextResponse.json({ inventory: createIngredient(db, actor, parsed) }, { status: 201 });
    }
    if (action === 'update_ingredient') {
      const parsed = updateIngredientSchema.parse(body);
      return NextResponse.json({ inventory: updateIngredient(db, actor, parsed) });
    }
    if (action === 'upsert_recipe') {
      const parsed = upsertRecipeSchema.parse(body);
      return NextResponse.json({ inventory: upsertRecipe(db, actor, parsed) });
    }

    return NextResponse.json({ error: `Unsupported inventory action: ${action}` }, { status: 400 });
  } catch (err) {
    return handleApiError(err);
  }
}
