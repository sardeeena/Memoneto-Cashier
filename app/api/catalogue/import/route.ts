import { NextRequest, NextResponse } from 'next/server';
import { handleApiError, requireApiAuth } from '@/lib/server/api-context';
import { hasPermission } from '@momento/domain';
import {
  getEgyptianCafeStarterCatalogue,
  importCatalogueBundle,
  type CatalogueBundleInput,
} from '@momento/core';

export async function GET(req: NextRequest) {
  try {
    const { actor } = requireApiAuth(req);
    if (!hasPermission(actor.permissions, 'admin:settings') && !hasPermission(actor.permissions, 'inventory:adjust')) {
      return NextResponse.json({ error: 'FORBIDDEN' }, { status: 403 });
    }
    const starter = getEgyptianCafeStarterCatalogue();
    return NextResponse.json({
      starterSummary: {
        categories: starter.categories.length,
        products: starter.products.length,
        ingredients: starter.ingredients.length,
        recipes: starter.recipes.length,
        suppliers: starter.suppliers.length,
        tables: starter.tables.length,
        sampleCustomers: starter.sampleCustomers.length,
      },
      categories: starter.categories,
    });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const { db, actor } = requireApiAuth(req);
    const body = (await req.json().catch(() => ({}))) as {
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

    const result = importCatalogueBundle(db, actor, payload);
    const totalImported =
      result.imported.categories +
      result.imported.ingredients +
      result.imported.products +
      result.imported.recipes +
      result.imported.suppliers +
      result.imported.tables +
      result.imported.sampleCustomers;

    return NextResponse.json(result, { status: totalImported > 0 ? 201 : 200 });
  } catch (err) {
    return handleApiError(err);
  }
}
