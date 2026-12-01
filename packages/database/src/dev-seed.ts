import crypto from 'node:crypto';
import type { SqliteDatabase } from './sqlite';
import { withTransaction } from './sqlite';

/**
 * OPTIONAL DEVELOPMENT / EVALUATION SEED DATA
 * Never executed automatically in production. Only invoked when an Owner explicitly
 * requests sample café data for testing or demonstration.
 */
export function seedOptionalDevCafeData(
  db: SqliteDatabase,
  orgId: string,
  branchId: string
): { seeded: boolean; message: string } {
  const existingCat = db
    .prepare('SELECT COUNT(*) as cnt FROM categories WHERE branch_id = ?')
    .get(branchId) as { cnt: number };

  if (existingCat.cnt > 0) {
    return { seeded: false, message: 'Branch already has menu categories configured.' };
  }

  const now = new Date().toISOString();

  withTransaction(db, () => {
    const catEspresso = crypto.randomUUID();
    const catCold = crypto.randomUUID();
    const catBakery = crypto.randomUUID();

    db.prepare(
      `INSERT INTO categories (id, organization_id, branch_id, name_en, name_ar, sort_order, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
    ).run(catEspresso, orgId, branchId, 'Espresso & Hot', 'إسبريسو ومشروبات ساخنة', 1, now);

    db.prepare(
      `INSERT INTO categories (id, organization_id, branch_id, name_en, name_ar, sort_order, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
    ).run(catCold, orgId, branchId, 'Iced & Specialty', 'مشروبات مثلجة ومختصة', 2, now);

    db.prepare(
      `INSERT INTO categories (id, organization_id, branch_id, name_en, name_ar, sort_order, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
    ).run(catBakery, orgId, branchId, 'Artisan Bakery', 'مخبوزات وحلويات', 3, now);

    // Ingredients
    const ingBeans = crypto.randomUUID();
    const ingMilk = crypto.randomUUID();
    const ingOatMilk = crypto.randomUUID();
    const ingCaramel = crypto.randomUUID();
    const ingCroissant = crypto.randomUUID();

    const insertIng = db.prepare(
      `INSERT INTO ingredients (id, organization_id, branch_id, name_en, name_ar, unit, theoretical_qty, physical_qty, minimum_level_qty, cost_per_unit_piastres, location, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'main_store', ?, ?)`
    );
    insertIng.run(ingBeans, orgId, branchId, 'Arabica Espresso Beans', 'حبوب قهوة أرابيكا', 'g', 5000, 5000, 1000, 150, now, now);
    insertIng.run(ingMilk, orgId, branchId, 'Fresh Whole Milk', 'حليب طازج كامل الدسم', 'ml', 12000, 12000, 3000, 5, now, now);
    insertIng.run(ingOatMilk, orgId, branchId, 'Oat Milk', 'حليب الشوفان', 'ml', 4000, 4000, 1000, 14, now, now);
    insertIng.run(ingCaramel, orgId, branchId, 'Salted Caramel Syrup', 'صوص كراميل مملح', 'ml', 2000, 2000, 400, 25, now, now);
    insertIng.run(ingCroissant, orgId, branchId, 'Butter Croissant Pastry', 'كرواسون زبدة', 'pcs', 24, 24, 6, 3500, now, now);

    // Products + Variants + Modifiers + Recipes
    const pFlatWhite = crypto.randomUUID();
    const pIcedLatte = crypto.randomUUID();
    const pSpanishLatte = crypto.randomUUID();
    const pCroissant = crypto.randomUUID();

    const insertProd = db.prepare(
      `INSERT INTO products (id, organization_id, branch_id, category_id, sku, name_en, name_ar, description_en, description_ar, base_price_piastres, station, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    );
    insertProd.run(pFlatWhite, orgId, branchId, catEspresso, 'ESP-FW', 'Flat White', 'فلات وايت', 'Double ristretto with silky microfoam', 'دبل ريستريتو مع حليب مبخر', 7500, 'barista', now, now);
    insertProd.run(pIcedLatte, orgId, branchId, catCold, 'CLD-IL', 'Iced Caffè Latte', 'آيس كافيه لاتيه', 'Espresso over chilled milk & ice', 'إسبريسو مع حليب بارد وثلج', 8500, 'barista', now, now);
    insertProd.run(pSpanishLatte, orgId, branchId, catCold, 'CLD-SL', 'Iced Spanish Latte', 'آيس سبانيش لاتيه', 'Sweetened condensed milk & double espresso', 'حليب مكثف محلى مع دبل إسبريسو', 9500, 'barista', now, now);
    insertProd.run(pCroissant, orgId, branchId, catBakery, 'BKR-CR', 'Butter Croissant', 'كرواسون زبدة فرنسي', 'Flaky laminated butter croissant', 'كرواسون بالزبدة الفرنسية', 6500, 'kitchen', now, now);

    const vFwSmall = crypto.randomUUID();
    const vFwLarge = crypto.randomUUID();
    db.prepare(
      `INSERT INTO product_variants (id, organization_id, branch_id, product_id, name_en, name_ar, price_delta_piastres, is_default) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(vFwSmall, orgId, branchId, pFlatWhite, 'Regular (220ml)', 'عادي', 0, 1);
    db.prepare(
      `INSERT INTO product_variants (id, organization_id, branch_id, product_id, name_en, name_ar, price_delta_piastres, is_default) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(vFwLarge, orgId, branchId, pFlatWhite, 'Large (320ml)', 'كبير', 1500, 0);

    const vIlRegular = crypto.randomUUID();
    const vIlLarge = crypto.randomUUID();
    db.prepare(
      `INSERT INTO product_variants (id, organization_id, branch_id, product_id, name_en, name_ar, price_delta_piastres, is_default) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(vIlRegular, orgId, branchId, pIcedLatte, 'Medium', 'وسط', 0, 1);
    db.prepare(
      `INSERT INTO product_variants (id, organization_id, branch_id, product_id, name_en, name_ar, price_delta_piastres, is_default) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(vIlLarge, orgId, branchId, pIcedLatte, 'Large', 'كبير', 2000, 0);

    // Modifiers
    db.prepare(
      `INSERT INTO product_modifiers (id, organization_id, branch_id, product_id, name_en, name_ar, price_piastres, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
    ).run(crypto.randomUUID(), orgId, branchId, pFlatWhite, 'Extra Espresso Shot', 'شوت إسبريسو إضافي', 2000);
    db.prepare(
      `INSERT INTO product_modifiers (id, organization_id, branch_id, product_id, name_en, name_ar, price_piastres, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
    ).run(crypto.randomUUID(), orgId, branchId, pIcedLatte, 'Oat Milk Swap', 'تبديل لحليب الشوفان', 2500);
    db.prepare(
      `INSERT INTO product_modifiers (id, organization_id, branch_id, product_id, name_en, name_ar, price_piastres, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
    ).run(crypto.randomUUID(), orgId, branchId, pSpanishLatte, 'Salted Caramel Drizzle', 'إضافة صوص كراميل', 1500);

    // Size-specific recipes
    const recFwReg = crypto.randomUUID();
    db.prepare(`INSERT INTO recipes (id, organization_id, branch_id, product_id, variant_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)`).run(
      recFwReg, orgId, branchId, pFlatWhite, vFwSmall, now
    );
    db.prepare(`INSERT INTO recipe_items (id, recipe_id, ingredient_id, quantity) VALUES (?, ?, ?, ?)`).run(crypto.randomUUID(), recFwReg, ingBeans, 18);
    db.prepare(`INSERT INTO recipe_items (id, recipe_id, ingredient_id, quantity) VALUES (?, ?, ?, ?)`).run(crypto.randomUUID(), recFwReg, ingMilk, 180);

    const recFwLrg = crypto.randomUUID();
    db.prepare(`INSERT INTO recipes (id, organization_id, branch_id, product_id, variant_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)`).run(
      recFwLrg, orgId, branchId, pFlatWhite, vFwLarge, now
    );
    db.prepare(`INSERT INTO recipe_items (id, recipe_id, ingredient_id, quantity) VALUES (?, ?, ?, ?)`).run(crypto.randomUUID(), recFwLrg, ingBeans, 22);
    db.prepare(`INSERT INTO recipe_items (id, recipe_id, ingredient_id, quantity) VALUES (?, ?, ?, ?)`).run(crypto.randomUUID(), recFwLrg, ingMilk, 260);

    const recCroissant = crypto.randomUUID();
    db.prepare(`INSERT INTO recipes (id, organization_id, branch_id, product_id, variant_id, updated_at) VALUES (?, ?, ?, ?, NULL, ?)`).run(
      recCroissant, orgId, branchId, pCroissant, now
    );
    db.prepare(`INSERT INTO recipe_items (id, recipe_id, ingredient_id, quantity) VALUES (?, ?, ?, ?)`).run(crypto.randomUUID(), recCroissant, ingCroissant, 1);

    // Tables
    const insertTable = db.prepare(
      `INSERT INTO cafe_tables (id, organization_id, branch_id, name, zone, capacity, status, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'available', ?)`
    );
    insertTable.run(crypto.randomUUID(), orgId, branchId, 'T1', 'Indoor', 2, now);
    insertTable.run(crypto.randomUUID(), orgId, branchId, 'T2', 'Indoor', 4, now);
    insertTable.run(crypto.randomUUID(), orgId, branchId, 'T3', 'Indoor', 4, now);
    insertTable.run(crypto.randomUUID(), orgId, branchId, 'P1', 'Patio', 4, now);
    insertTable.run(crypto.randomUUID(), orgId, branchId, 'P2', 'Patio', 6, now);

    // Sample Supplier
    db.prepare(
      `INSERT INTO suppliers (id, organization_id, branch_id, name, phone, email, notes, balance_due_piastres, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
    ).run(crypto.randomUUID(), orgId, branchId, 'Cairo Roasters Co. (Sample)', '+20 100 000 0000', 'orders@sample-roasters.local', 'Development sample supplier', now);
  });

  return { seeded: true, message: 'Sample development café menu, recipes, tables, and supplier loaded.' };
}
