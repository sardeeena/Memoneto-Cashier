import crypto from 'node:crypto';
import type { SqliteDatabase } from '@momento/database';
import { withTransaction } from '@momento/database';
import {
  convertIngredientUnit,
  hasPermission,
  type AuthEmployee,
  type IngredientUnit,
} from '@momento/domain';
import { catalogueImportSchema } from '@momento/validation';
import { recordAuditEvent } from '@momento/auth';
import { enqueueOutboxEvent } from '@momento/sync';
import type { z } from 'zod';

export type CatalogueBundleInput = z.input<typeof catalogueImportSchema>;
export type ParsedCatalogueBundle = z.infer<typeof catalogueImportSchema>;

export interface CatalogueImportResult {
  branchId: string;
  organizationId: string;
  imported: {
    categories: number;
    ingredients: number;
    products: number;
    variants: number;
    modifiers: number;
    recipes: number;
    suppliers: number;
    tables: number;
    sampleCustomers: number;
  };
  skippedDuplicates: {
    categories: number;
    ingredients: number;
    products: number;
    recipes: number;
    suppliers: number;
    tables: number;
    sampleCustomers: number;
  };
  actualStockInitialized: boolean;
}

const COFFEE_EXTRAS = [
  { nameEn: 'Extra Espresso Shot', nameAr: 'شوت إسبريسو إضافي', pricePiastres: 2500 },
  { nameEn: 'Decaf Espresso Swap', nameAr: 'تبديل لإسبريسو خالي من الكافيين', pricePiastres: 1000 },
  { nameEn: 'Oat Milk Swap', nameAr: 'تبديل لحليب الشوفان', pricePiastres: 3000 },
  { nameEn: 'Almond Milk Swap', nameAr: 'تبديل لحليب اللوز', pricePiastres: 3000 },
  { nameEn: 'Vanilla Syrup', nameAr: 'سيرب فانيليا', pricePiastres: 1500 },
  { nameEn: 'Caramel Syrup', nameAr: 'سيرب كراميل', pricePiastres: 1500 },
  { nameEn: 'Hazelnut Syrup', nameAr: 'سيرب بندق', pricePiastres: 1500 },
  { nameEn: 'Whipped Cream', nameAr: 'كريمة مخفوقة', pricePiastres: 1500 },
];

const TEA_EXTRAS = [
  { nameEn: 'Fresh Mint Leaves', nameAr: 'أوراق نعناع طازج', pricePiastres: 500 },
  { nameEn: 'Pure Bee Honey', nameAr: 'عسل نحل طبيعي', pricePiastres: 1000 },
];

const KITCHEN_EXTRAS = [
  { nameEn: 'Extra Cheddar Cheese', nameAr: 'جبنة شيدر إضافية', pricePiastres: 2000 },
  { nameEn: 'Side Salad', nameAr: 'سلطة جانبية', pricePiastres: 2500 },
];

const DESSERT_EXTRAS = [
  { nameEn: 'Belgian Chocolate Drizzle', nameAr: 'صوص شوكولاتة بلجيكية', pricePiastres: 2000 },
  { nameEn: 'Salted Caramel Drizzle', nameAr: 'صوص كراميل مملح', pricePiastres: 1500 },
];

export function getEgyptianCafeStarterCatalogue(
  options?: Partial<CatalogueBundleInput['options']>
): ParsedCatalogueBundle {
  return catalogueImportSchema.parse({
    categories: [
      { nameEn: 'Espresso & Hot Coffee', nameAr: 'إسبريسو وقهوة ساخنة', sortOrder: 1 },
      { nameEn: 'Tea & Other Hot Drinks', nameAr: 'شاي ومشروبات ساخنة أخرى', sortOrder: 2 },
      { nameEn: 'Iced Coffee', nameAr: 'قهوة مثلجة', sortOrder: 3 },
      { nameEn: 'Refreshers & Smoothies', nameAr: 'مشروبات منعشة وسموذي', sortOrder: 4 },
      { nameEn: 'Breakfast & Sandwiches', nameAr: 'فطار وساندويتشات', sortOrder: 5 },
      { nameEn: 'Bakery & Desserts', nameAr: 'مخبوزات وحلويات', sortOrder: 6 },
    ],
    ingredients: [
      { nameEn: 'Arabica Espresso Beans', nameAr: 'حبوب قهوة أرابيكا إسبريسو', unit: 'g', suggestedMinimumLevelQty: 2000, suggestedCostPerUnitPiastres: 150, suggestedParQty: 8000, location: 'barista_bar' },
      { nameEn: 'Decaf Espresso Beans', nameAr: 'حبوب إسبريسو خالية من الكافيين', unit: 'g', suggestedMinimumLevelQty: 500, suggestedCostPerUnitPiastres: 170, suggestedParQty: 2000, location: 'barista_bar' },
      { nameEn: 'Turkish Coffee Blend', nameAr: 'بن تركي محوج', unit: 'g', suggestedMinimumLevelQty: 1000, suggestedCostPerUnitPiastres: 90, suggestedParQty: 4000, location: 'barista_bar' },
      { nameEn: 'Fresh Whole Milk', nameAr: 'حليب طازج كامل الدسم', unit: 'ml', suggestedMinimumLevelQty: 5000, suggestedCostPerUnitPiastres: 5, suggestedParQty: 20000, location: 'barista_fridge' },
      { nameEn: 'Oat Milk', nameAr: 'حليب الشوفان', unit: 'ml', suggestedMinimumLevelQty: 2000, suggestedCostPerUnitPiastres: 14, suggestedParQty: 6000, location: 'barista_fridge' },
      { nameEn: 'Almond Milk', nameAr: 'حليب اللوز', unit: 'ml', suggestedMinimumLevelQty: 2000, suggestedCostPerUnitPiastres: 14, suggestedParQty: 6000, location: 'barista_fridge' },
      { nameEn: 'Sweetened Condensed Milk', nameAr: 'حليب مكثف محلى', unit: 'ml', suggestedMinimumLevelQty: 1000, suggestedCostPerUnitPiastres: 16, suggestedParQty: 3500, location: 'barista_fridge' },
      { nameEn: 'Vanilla Syrup', nameAr: 'سيرب فانيليا', unit: 'ml', suggestedMinimumLevelQty: 500, suggestedCostPerUnitPiastres: 25, suggestedParQty: 2000, location: 'barista_bar' },
      { nameEn: 'Caramel Sauce & Syrup', nameAr: 'صوص وسيرب كراميل', unit: 'ml', suggestedMinimumLevelQty: 500, suggestedCostPerUnitPiastres: 28, suggestedParQty: 2000, location: 'barista_bar' },
      { nameEn: 'Hazelnut Syrup', nameAr: 'سيرب بندق', unit: 'ml', suggestedMinimumLevelQty: 500, suggestedCostPerUnitPiastres: 26, suggestedParQty: 2000, location: 'barista_bar' },
      { nameEn: 'Dark Chocolate Cocoa Sauce', nameAr: 'صوص شوكولاتة وكاكاو داكن', unit: 'ml', suggestedMinimumLevelQty: 600, suggestedCostPerUnitPiastres: 24, suggestedParQty: 2500, location: 'barista_bar' },
      { nameEn: 'Ceremonial Matcha Powder', nameAr: 'بودرة ماتشا يابانية', unit: 'g', suggestedMinimumLevelQty: 150, suggestedCostPerUnitPiastres: 450, suggestedParQty: 500, location: 'barista_bar' },
      { nameEn: 'Egyptian Black Tea Bags', nameAr: 'باكت شاي أسود مصري', unit: 'pcs', suggestedMinimumLevelQty: 50, suggestedCostPerUnitPiastres: 150, suggestedParQty: 200, location: 'barista_bar' },
      { nameEn: 'Green & Mint Tea Sachets', nameAr: 'شاي أخضر ونعناع', unit: 'pcs', suggestedMinimumLevelQty: 30, suggestedCostPerUnitPiastres: 250, suggestedParQty: 120, location: 'barista_bar' },
      { nameEn: 'Sahlab Powder & Nuts', nameAr: 'بودرة سحلب بالمكسرات', unit: 'g', suggestedMinimumLevelQty: 500, suggestedCostPerUnitPiastres: 55, suggestedParQty: 2000, location: 'barista_bar' },
      { nameEn: 'Dried Karkadeh Petals', nameAr: 'أوراق كركديه أسواني', unit: 'g', suggestedMinimumLevelQty: 500, suggestedCostPerUnitPiastres: 35, suggestedParQty: 2000, location: 'main_store' },
      { nameEn: 'Fresh Valencia Oranges', nameAr: 'برتقال عصير طازج', unit: 'g', suggestedMinimumLevelQty: 3000, suggestedCostPerUnitPiastres: 4, suggestedParQty: 15000, location: 'prep_fridge' },
      { nameEn: 'Mango Puree & Pulp', nameAr: 'بيوريه مانجو طبيعي', unit: 'ml', suggestedMinimumLevelQty: 2000, suggestedCostPerUnitPiastres: 12, suggestedParQty: 8000, location: 'prep_fridge' },
      { nameEn: 'Mixed Berry Puree', nameAr: 'بيوريه توت مشكل', unit: 'ml', suggestedMinimumLevelQty: 1500, suggestedCostPerUnitPiastres: 18, suggestedParQty: 6000, location: 'prep_fridge' },
      { nameEn: 'Fresh Lemons & Mint', nameAr: 'ليمون ونعناع طازج', unit: 'g', suggestedMinimumLevelQty: 1000, suggestedCostPerUnitPiastres: 6, suggestedParQty: 4000, location: 'prep_fridge' },
      { nameEn: 'Passion Fruit Syrup', nameAr: 'سيرب باشن فروت', unit: 'ml', suggestedMinimumLevelQty: 500, suggestedCostPerUnitPiastres: 28, suggestedParQty: 2000, location: 'barista_bar' },
      { nameEn: 'Artisan Ciabatta & Panini Bread', nameAr: 'خبز شيباتا وبانيني طازج', unit: 'pcs', suggestedMinimumLevelQty: 12, suggestedCostPerUnitPiastres: 1800, suggestedParQty: 40, location: 'kitchen_pantry' },
      { nameEn: 'Smoked Turkey Breast Slices', nameAr: 'شرائح رومي مدخن', unit: 'g', suggestedMinimumLevelQty: 600, suggestedCostPerUnitPiastres: 65, suggestedParQty: 2500, location: 'kitchen_fridge' },
      { nameEn: 'Halloumi Cheese', nameAr: 'جبنة حلوم', unit: 'g', suggestedMinimumLevelQty: 600, suggestedCostPerUnitPiastres: 60, suggestedParQty: 2500, location: 'kitchen_fridge' },
      { nameEn: 'Seasoned Grilled Chicken Breast', nameAr: 'صدور دجاج متبلة مشوية', unit: 'g', suggestedMinimumLevelQty: 1000, suggestedCostPerUnitPiastres: 45, suggestedParQty: 4000, location: 'kitchen_fridge' },
      { nameEn: 'Farm Fresh Eggs', nameAr: 'بيض مزارع طازج', unit: 'pcs', suggestedMinimumLevelQty: 24, suggestedCostPerUnitPiastres: 650, suggestedParQty: 90, location: 'kitchen_fridge' },
      { nameEn: 'Butter Croissant Pastry', nameAr: 'كرواسون زبدة مخبوز', unit: 'pcs', suggestedMinimumLevelQty: 8, suggestedCostPerUnitPiastres: 2800, suggestedParQty: 30, location: 'bakery_display' },
      { nameEn: 'Pain au Chocolat Pastry', nameAr: 'بان أو شوكولا', unit: 'pcs', suggestedMinimumLevelQty: 6, suggestedCostPerUnitPiastres: 3200, suggestedParQty: 24, location: 'bakery_display' },
      { nameEn: 'Prepared Cheesecake & Tiramisu Portions', nameAr: 'قطع تشيز كيك وتيراميسو', unit: 'pcs', suggestedMinimumLevelQty: 6, suggestedCostPerUnitPiastres: 5500, suggestedParQty: 20, location: 'bakery_display' },
    ],
    products: [
      // 1. Espresso & Hot Coffee
      { categoryNameEn: 'Espresso & Hot Coffee', sku: 'ESP-SGL', nameEn: 'Single Espresso', nameAr: 'إسبريسو سنجل', descriptionEn: 'Rich single extraction shot', descriptionAr: 'شوت إسبريسو مركز', basePricePiastres: 4500, station: 'barista', variants: [{ nameEn: 'Single', nameAr: 'سنجل', priceDeltaPiastres: 0, isDefault: true }], modifiers: COFFEE_EXTRAS.slice(0, 2) },
      { categoryNameEn: 'Espresso & Hot Coffee', sku: 'ESP-DBL', nameEn: 'Double Espresso', nameAr: 'إسبريسو دبل', descriptionEn: 'Full-bodied double shot espresso', descriptionAr: 'دبل شوت إسبريسو غني', basePricePiastres: 6000, station: 'barista', variants: [{ nameEn: 'Double', nameAr: 'دبل', priceDeltaPiastres: 0, isDefault: true }], modifiers: COFFEE_EXTRAS.slice(0, 2) },
      { categoryNameEn: 'Espresso & Hot Coffee', sku: 'ESP-MAC', nameEn: 'Espresso Macchiato', nameAr: 'إسبريسو ماكياتو', descriptionEn: 'Double espresso topped with velvety foam', descriptionAr: 'إسبريسو مع لمسة فوم حليب', basePricePiastres: 6500, station: 'barista', variants: [], modifiers: COFFEE_EXTRAS },
      {
        categoryNameEn: 'Espresso & Hot Coffee',
        sku: 'ESP-AME',
        nameEn: 'Americano',
        nameAr: 'أمريكانو',
        descriptionEn: 'Double espresso over hot filtered water',
        descriptionAr: 'دبل إسبريسو مع ماء ساخن',
        basePricePiastres: 6500,
        station: 'barista',
        variants: [
          { nameEn: 'Regular (240ml)', nameAr: 'وسط', priceDeltaPiastres: 0, isDefault: true },
          { nameEn: 'Large (340ml)', nameAr: 'كبير', priceDeltaPiastres: 1500, isDefault: false },
        ],
        modifiers: COFFEE_EXTRAS,
      },
      {
        categoryNameEn: 'Espresso & Hot Coffee',
        sku: 'ESP-CAP',
        nameEn: 'Cappuccino',
        nameAr: 'كابتشينو',
        descriptionEn: 'Espresso with steamed milk and thick microfoam',
        descriptionAr: 'إسبريسو مع حليب مبخر وفوم كثيف',
        basePricePiastres: 8000,
        station: 'barista',
        variants: [
          { nameEn: 'Regular (240ml)', nameAr: 'وسط', priceDeltaPiastres: 0, isDefault: true },
          { nameEn: 'Large (340ml)', nameAr: 'كبير', priceDeltaPiastres: 1500, isDefault: false },
        ],
        modifiers: COFFEE_EXTRAS,
      },
      {
        categoryNameEn: 'Espresso & Hot Coffee',
        sku: 'ESP-LAT',
        nameEn: 'Caffè Latte',
        nameAr: 'كافيه لاتيه',
        descriptionEn: 'Balanced espresso and silky steamed milk',
        descriptionAr: 'إسبريسو مع حليب ساخن ناعم',
        basePricePiastres: 8500,
        station: 'barista',
        variants: [
          { nameEn: 'Regular (240ml)', nameAr: 'وسط', priceDeltaPiastres: 0, isDefault: true },
          { nameEn: 'Large (340ml)', nameAr: 'كبير', priceDeltaPiastres: 1500, isDefault: false },
        ],
        modifiers: COFFEE_EXTRAS,
      },
      {
        categoryNameEn: 'Espresso & Hot Coffee',
        sku: 'ESP-FW',
        nameEn: 'Flat White',
        nameAr: 'فلات وايت',
        descriptionEn: 'Double ristretto with thin microfoam',
        descriptionAr: 'دبل ريستريتو مع فوم حريري',
        basePricePiastres: 8000,
        station: 'barista',
        variants: [
          { nameEn: 'Regular (220ml)', nameAr: 'عادي', priceDeltaPiastres: 0, isDefault: true },
          { nameEn: 'Large (320ml)', nameAr: 'كبير', priceDeltaPiastres: 1500, isDefault: false },
        ],
        modifiers: COFFEE_EXTRAS,
      },
      {
        categoryNameEn: 'Espresso & Hot Coffee',
        sku: 'ESP-MOC',
        nameEn: 'Caffè Mocha',
        nameAr: 'كافيه موكا',
        descriptionEn: 'Espresso, dark Belgian cocoa, and steamed milk',
        descriptionAr: 'إسبريسو مع صوص شوكولاتة داكنة وحليب',
        basePricePiastres: 9500,
        station: 'barista',
        variants: [
          { nameEn: 'Regular (240ml)', nameAr: 'وسط', priceDeltaPiastres: 0, isDefault: true },
          { nameEn: 'Large (340ml)', nameAr: 'كبير', priceDeltaPiastres: 1500, isDefault: false },
        ],
        modifiers: COFFEE_EXTRAS,
      },
      {
        categoryNameEn: 'Espresso & Hot Coffee',
        sku: 'ESP-SPN',
        nameEn: 'Hot Spanish Latte',
        nameAr: 'سبانيش لاتيه ساخن',
        descriptionEn: 'Espresso blended with condensed milk & textured milk',
        descriptionAr: 'إسبريسو مع حليب مكثف محلى وحليب مبخر',
        basePricePiastres: 9500,
        station: 'barista',
        variants: [
          { nameEn: 'Regular (240ml)', nameAr: 'وسط', priceDeltaPiastres: 0, isDefault: true },
          { nameEn: 'Large (340ml)', nameAr: 'كبير', priceDeltaPiastres: 1500, isDefault: false },
        ],
        modifiers: COFFEE_EXTRAS,
      },
      {
        categoryNameEn: 'Espresso & Hot Coffee',
        sku: 'ESP-TRK',
        nameEn: 'Egyptian Turkish Coffee',
        nameAr: 'قهوة تركي مصري',
        descriptionEn: 'Traditional slow-brewed Turkish coffee',
        descriptionAr: 'قهوة تركي تقليدية على السبرتاية',
        basePricePiastres: 4500,
        station: 'barista',
        variants: [
          { nameEn: 'Single', nameAr: 'سنجل', priceDeltaPiastres: 0, isDefault: true },
          { nameEn: 'Double', nameAr: 'دبل', priceDeltaPiastres: 2000, isDefault: false },
        ],
        modifiers: [{ nameEn: 'Cardamom / Hazelnut Roast', nameAr: 'محوج بالحبهان', pricePiastres: 500 }],
      },
      { categoryNameEn: 'Espresso & Hot Coffee', sku: 'ESP-FRN', nameEn: 'French Coffee', nameAr: 'قهوة فرنساوي', descriptionEn: 'Velvety Turkish roast brewed with warm milk', descriptionAr: 'بن فرنساوي مطبوخ بالحليب الطازج', basePricePiastres: 6000, station: 'barista', variants: [], modifiers: COFFEE_EXTRAS.slice(4, 7) },

      // 2. Tea & Other Hot Drinks
      { categoryNameEn: 'Tea & Other Hot Drinks', sku: 'TEA-EGP', nameEn: 'Egyptian Classic Black Tea', nameAr: 'شاي مصري كلاسيك', descriptionEn: 'Authentic strong Egyptian black tea', descriptionAr: 'شاي أسود مصري أصيل', basePricePiastres: 3500, station: 'barista', variants: [], modifiers: TEA_EXTRAS },
      { categoryNameEn: 'Tea & Other Hot Drinks', sku: 'TEA-MNT', nameEn: 'Fresh Mint Tea', nameAr: 'شاي بالنعناع الفريش', descriptionEn: 'Black or green tea steeped with fresh garden mint', descriptionAr: 'شاي منقوع مع أوراق النعناع الطازجة', basePricePiastres: 4500, station: 'barista', variants: [], modifiers: TEA_EXTRAS },
      { categoryNameEn: 'Tea & Other Hot Drinks', sku: 'TEA-GRN', nameEn: 'Green Tea', nameAr: 'شاي أخضر', descriptionEn: 'Light steamed leaf green tea', descriptionAr: 'شاي أخضر خفيف', basePricePiastres: 4500, station: 'barista', variants: [], modifiers: TEA_EXTRAS },
      {
        categoryNameEn: 'Tea & Other Hot Drinks',
        sku: 'TEA-MAT',
        nameEn: 'Hot Matcha Latte',
        nameAr: 'ماتشا لاتيه ساخن',
        descriptionEn: 'Ceremonial Japanese matcha whisked with steamed milk',
        descriptionAr: 'ماتشا يابانية فاخرة مع حليب مبخر',
        basePricePiastres: 11000,
        station: 'barista',
        variants: [
          { nameEn: 'Regular (240ml)', nameAr: 'وسط', priceDeltaPiastres: 0, isDefault: true },
          { nameEn: 'Large (340ml)', nameAr: 'كبير', priceDeltaPiastres: 2000, isDefault: false },
        ],
        modifiers: COFFEE_EXTRAS.slice(2, 8),
      },
      { categoryNameEn: 'Tea & Other Hot Drinks', sku: 'HOT-CHC', nameEn: 'Belgian Hot Chocolate', nameAr: 'هوت شوكليت بلجيكي', descriptionEn: 'Rich melted cocoa with steamed milk', descriptionAr: 'شوكولاتة ساخنة غنية بالحليب', basePricePiastres: 8500, station: 'barista', variants: [], modifiers: COFFEE_EXTRAS.slice(4, 8) },
      { categoryNameEn: 'Tea & Other Hot Drinks', sku: 'HOT-SHL', nameEn: 'Egyptian Sahlab with Nuts', nameAr: 'سحلب بالمكسرات', descriptionEn: 'Traditional warm winter cream topped with roasted nuts & cinnamon', descriptionAr: 'سحلب مصري دافئ بالمكسرات والقرفة', basePricePiastres: 7500, station: 'barista', variants: [], modifiers: [{ nameEn: 'Extra Pistachio & Nuts', nameAr: 'مكسرات وفستق إضافي', pricePiastres: 2000 }] },
      { categoryNameEn: 'Tea & Other Hot Drinks', sku: 'HOT-KAR', nameEn: 'Hot Aswan Karkadeh', nameAr: 'كركديه أسواني ساخن', descriptionEn: 'Brewed crimson hibiscus petals', descriptionAr: 'كركديه أسواني ساخن طبيعي', basePricePiastres: 4500, station: 'barista', variants: [], modifiers: TEA_EXTRAS },

      // 3. Iced Coffee
      {
        categoryNameEn: 'Iced Coffee',
        sku: 'ICD-AME',
        nameEn: 'Iced Americano',
        nameAr: 'آيس أمريكانو',
        descriptionEn: 'Chilled double espresso poured over ice water',
        descriptionAr: 'دبل إسبريسو بارد على ثلج',
        basePricePiastres: 7000,
        station: 'barista',
        variants: [
          { nameEn: 'Medium', nameAr: 'وسط', priceDeltaPiastres: 0, isDefault: true },
          { nameEn: 'Large', nameAr: 'كبير', priceDeltaPiastres: 1500, isDefault: false },
        ],
        modifiers: COFFEE_EXTRAS,
      },
      {
        categoryNameEn: 'Iced Coffee',
        sku: 'ICD-LAT',
        nameEn: 'Iced Caffè Latte',
        nameAr: 'آيس كافيه لاتيه',
        descriptionEn: 'Double espresso over chilled milk and crystal ice',
        descriptionAr: 'إسبريسو مع حليب بارد وثلج',
        basePricePiastres: 9000,
        station: 'barista',
        variants: [
          { nameEn: 'Medium', nameAr: 'وسط', priceDeltaPiastres: 0, isDefault: true },
          { nameEn: 'Large', nameAr: 'كبير', priceDeltaPiastres: 2000, isDefault: false },
        ],
        modifiers: COFFEE_EXTRAS,
      },
      {
        categoryNameEn: 'Iced Coffee',
        sku: 'ICD-SPN',
        nameEn: 'Iced Spanish Latte',
        nameAr: 'آيس سبانيش لاتيه',
        descriptionEn: 'Signature sweetened condensed milk with cold espresso',
        descriptionAr: 'حليب مكثف محلى مع دبل إسبريسو وثلج',
        basePricePiastres: 10500,
        station: 'barista',
        variants: [
          { nameEn: 'Medium', nameAr: 'وسط', priceDeltaPiastres: 0, isDefault: true },
          { nameEn: 'Large', nameAr: 'كبير', priceDeltaPiastres: 2000, isDefault: false },
        ],
        modifiers: COFFEE_EXTRAS,
      },
      {
        categoryNameEn: 'Iced Coffee',
        sku: 'ICD-CRM',
        nameEn: 'Iced Caramel Macchiato',
        nameAr: 'آيس كراميل ماكياتو',
        descriptionEn: 'Vanilla milk layered with espresso and salted caramel drizzle',
        descriptionAr: 'فانيليا وحليب بارد مع إسبريسو وكراميل',
        basePricePiastres: 10500,
        station: 'barista',
        variants: [
          { nameEn: 'Medium', nameAr: 'وسط', priceDeltaPiastres: 0, isDefault: true },
          { nameEn: 'Large', nameAr: 'كبير', priceDeltaPiastres: 2000, isDefault: false },
        ],
        modifiers: COFFEE_EXTRAS,
      },
      {
        categoryNameEn: 'Iced Coffee',
        sku: 'ICD-MOC',
        nameEn: 'Iced Mocha',
        nameAr: 'آيس موكا',
        descriptionEn: 'Chilled chocolate espresso blend with milk',
        descriptionAr: 'موكا باردة بالشوكولاتة الداكنة',
        basePricePiastres: 10000,
        station: 'barista',
        variants: [
          { nameEn: 'Medium', nameAr: 'وسط', priceDeltaPiastres: 0, isDefault: true },
          { nameEn: 'Large', nameAr: 'كبير', priceDeltaPiastres: 2000, isDefault: false },
        ],
        modifiers: COFFEE_EXTRAS,
      },
      { categoryNameEn: 'Iced Coffee', sku: 'ICD-CLD', nameEn: 'Slow-Steeped Cold Brew', nameAr: 'كولد برو', descriptionEn: '16-hour cold extraction Arabica coffee', descriptionAr: 'قهوة مقطرة على البارد ١٦ ساعة', basePricePiastres: 9500, station: 'barista', variants: [], modifiers: COFFEE_EXTRAS.slice(2, 7) },
      {
        categoryNameEn: 'Iced Coffee',
        sku: 'ICD-MAT',
        nameEn: 'Iced Matcha Latte',
        nameAr: 'آيس ماتشا لاتيه',
        descriptionEn: 'Whisked matcha served over cold milk & ice',
        descriptionAr: 'ماتشا مثلجة مع حليب بارد',
        basePricePiastres: 11500,
        station: 'barista',
        variants: [
          { nameEn: 'Medium', nameAr: 'وسط', priceDeltaPiastres: 0, isDefault: true },
          { nameEn: 'Large', nameAr: 'كبير', priceDeltaPiastres: 2000, isDefault: false },
        ],
        modifiers: COFFEE_EXTRAS.slice(2, 8),
      },

      // 4. Refreshers & Smoothies
      { categoryNameEn: 'Refreshers & Smoothies', sku: 'JCE-ORG', nameEn: 'Fresh Orange Juice', nameAr: 'عصير برتقال فريش', descriptionEn: '100% freshly pressed Valencia oranges', descriptionAr: 'برتقال بلدي معصور طازج ١٠٠٪', basePricePiastres: 7500, station: 'barista', variants: [], modifiers: TEA_EXTRAS },
      { categoryNameEn: 'Refreshers & Smoothies', sku: 'JCE-MNG', nameEn: 'Fresh Egyptian Mango Juice', nameAr: 'عصير مانجو فريش', descriptionEn: 'Thick Ismailia mango nectar', descriptionAr: 'مانجو إسماعيلاوي طازجة', basePricePiastres: 8500, station: 'barista', variants: [], modifiers: [] },
      { categoryNameEn: 'Refreshers & Smoothies', sku: 'JCE-LMN', nameEn: 'Fresh Lemon Mint', nameAr: 'ليمون بالنعناع فريش', descriptionEn: 'Blended fresh lemon juice with garden mint', descriptionAr: 'عصير ليمون مثلج مضروب بالنعناع', basePricePiastres: 6500, station: 'barista', variants: [], modifiers: [{ nameEn: 'Extra Mint', nameAr: 'نعناع إضافي', pricePiastres: 500 }] },
      { categoryNameEn: 'Refreshers & Smoothies', sku: 'REF-HIB', nameEn: 'Iced Karkadeh Refresher', nameAr: 'كركديه مثلج منعش', descriptionEn: 'Chilled hibiscus infusion over ice', descriptionAr: 'كركديه أسواني مثلج', basePricePiastres: 5500, station: 'barista', variants: [], modifiers: TEA_EXTRAS },
      { categoryNameEn: 'Refreshers & Smoothies', sku: 'REF-PAS', nameEn: 'Passion Fruit Mojito', nameAr: 'موهيتو باشن فروت', descriptionEn: 'Sparkling soda with passion fruit, lime & fresh mint', descriptionAr: 'صودا منعشة مع باشن فروت وليمون ونعناع', basePricePiastres: 9000, station: 'barista', variants: [], modifiers: TEA_EXTRAS },
      { categoryNameEn: 'Refreshers & Smoothies', sku: 'SMH-BER', nameEn: 'Mixed Berry Smoothie', nameAr: 'سموذي توت مشكل', descriptionEn: 'Strawberry, blueberry & raspberry crushed ice smoothie', descriptionAr: 'سموذي توت وفراولة مثلج', basePricePiastres: 10500, station: 'barista', variants: [], modifiers: [{ nameEn: 'Yogurt Boost', nameAr: 'إضافة زبادي', pricePiastres: 1500 }] },
      { categoryNameEn: 'Refreshers & Smoothies', sku: 'SMH-MNG', nameEn: 'Mango Peach Smoothie', nameAr: 'سموذي مانجو وخوخ', descriptionEn: 'Golden mango & peach blended smoothie', descriptionAr: 'سموذي مانجو مع خوخ مثلج', basePricePiastres: 10000, station: 'barista', variants: [], modifiers: [] },

      // 5. Breakfast & Sandwiches
      { categoryNameEn: 'Breakfast & Sandwiches', sku: 'BRK-EGY', nameEn: 'Egyptian Breakfast Plate', nameAr: 'طبق إفطار شرقي', descriptionEn: 'Ful medames, crispy taameya, white cheese & warm baladi bread', descriptionAr: 'فول مدمس وطعمية وجبنة بيضاء وخبز بلدي', basePricePiastres: 11000, station: 'kitchen', variants: [], modifiers: KITCHEN_EXTRAS },
      { categoryNameEn: 'Breakfast & Sandwiches', sku: 'BRK-SHK', nameEn: 'Shakshouka Skillet', nameAr: 'طاجن شكشوكة بالبيض', descriptionEn: 'Two farm eggs poached in spiced tomato pepper sauce', descriptionAr: 'بيض في صلصة طماطم وفلفل متبلة', basePricePiastres: 12500, station: 'kitchen', variants: [], modifiers: KITCHEN_EXTRAS },
      { categoryNameEn: 'Breakfast & Sandwiches', sku: 'SND-TRK', nameEn: 'Smoked Turkey & Cheddar Croissant', nameAr: 'كرواسون رومي مدخن وشيدر', descriptionEn: 'Warm butter croissant filled with smoked turkey & melted cheddar', descriptionAr: 'كرواسون زبدة محشو رومي مدخن وجبنة شيدر', basePricePiastres: 13500, station: 'kitchen', variants: [], modifiers: KITCHEN_EXTRAS },
      { categoryNameEn: 'Breakfast & Sandwiches', sku: 'SND-HLU', nameEn: 'Grilled Halloumi Ciabatta', nameAr: 'شيباتا حلوم مشوي', descriptionEn: 'Chargrilled halloumi with basil pesto, tomato & rocca', descriptionAr: 'جبنة حلوم مشوية مع بيستو وجرجير وطماطم', basePricePiastres: 14000, station: 'kitchen', variants: [], modifiers: KITCHEN_EXTRAS },
      { categoryNameEn: 'Breakfast & Sandwiches', sku: 'SND-CHK', nameEn: 'Herb Chicken Panini', nameAr: 'بانيني دجاج بالأعشاب', descriptionEn: 'Grilled marinated chicken breast with mozzarella on toasted panini', descriptionAr: 'صدر دجاج مشوي بالأعشاب مع موتزاريلا', basePricePiastres: 15500, station: 'kitchen', variants: [], modifiers: KITCHEN_EXTRAS },
      { categoryNameEn: 'Breakfast & Sandwiches', sku: 'SND-TUN', nameEn: 'Tuna Melt Ciabatta', nameAr: 'تونة ميلت شيباتا', descriptionEn: 'Flaked tuna salad with cheddar melted on crisp ciabatta', descriptionAr: 'سلطة تونة مع جبنة شيدر سايحة', basePricePiastres: 14500, station: 'kitchen', variants: [], modifiers: KITCHEN_EXTRAS },

      // 6. Bakery & Desserts
      { categoryNameEn: 'Bakery & Desserts', sku: 'BKR-CRS', nameEn: 'Classic Butter Croissant', nameAr: 'كرواسون زبدة كلاسيك', descriptionEn: 'Flaky laminated French-style butter croissant', descriptionAr: 'كرواسون بالزبدة الفرنسية مقرمش', basePricePiastres: 6500, station: 'kitchen', variants: [], modifiers: DESSERT_EXTRAS },
      { categoryNameEn: 'Bakery & Desserts', sku: 'BKR-CHC', nameEn: 'Pain au Chocolat', nameAr: 'بان أو شوكولا', descriptionEn: 'Flaky pastry filled with two batons of dark chocolate', descriptionAr: 'عجينة مورقة محشوة شوكولاتة داكنة', basePricePiastres: 7500, station: 'kitchen', variants: [], modifiers: DESSERT_EXTRAS },
      { categoryNameEn: 'Bakery & Desserts', sku: 'BKR-CIN', nameEn: 'Warm Cinnamon Roll', nameAr: 'سينابون رول دافئ', descriptionEn: 'Soft cinnamon brioche glazed with cream cheese frosting', descriptionAr: 'رول قرفة دافئ بصوص الجبنة الكريمية', basePricePiastres: 8500, station: 'kitchen', variants: [], modifiers: DESSERT_EXTRAS },
      { categoryNameEn: 'Bakery & Desserts', sku: 'DES-CHS', nameEn: 'San Sebastian Cheesecake', nameAr: 'تشيز كيك سان سيباستيان', descriptionEn: 'Basque burnt cheesecake with warm Belgian chocolate pour', descriptionAr: 'تشيز كيك مخبوزة مع صوص شوكولاتة بلجيكية', basePricePiastres: 13000, station: 'kitchen', variants: [], modifiers: DESSERT_EXTRAS },
      { categoryNameEn: 'Bakery & Desserts', sku: 'DES-TIR', nameEn: 'Classic Espresso Tiramisu', nameAr: 'تيراميسو كلاسيك', descriptionEn: 'Mascarpone cream layered with espresso-soaked savoiardi', descriptionAr: 'طبقات ماسكربوني وبسكويت مشرب بالإسبريسو', basePricePiastres: 12500, station: 'kitchen', variants: [], modifiers: DESSERT_EXTRAS },
      { categoryNameEn: 'Bakery & Desserts', sku: 'DES-BRW', nameEn: 'Warm Fudge Brownie', nameAr: 'براوني شوكولاتة دافئ', descriptionEn: 'Rich dark chocolate walnut brownie', descriptionAr: 'براوني شوكولاتة داكنة بالجوز', basePricePiastres: 9500, station: 'kitchen', variants: [], modifiers: DESSERT_EXTRAS },
      { categoryNameEn: 'Bakery & Desserts', sku: 'DES-OML', nameEn: 'Baked Om Ali with Nuts', nameAr: 'طاجن أم علي بالمكسرات', descriptionEn: 'Warm Egyptian puff pastry baked in sweet cream and toasted nuts', descriptionAr: 'أم علي بالكريمة والمكسرات المحمصة', basePricePiastres: 10500, station: 'kitchen', variants: [], modifiers: [{ nameEn: 'Extra Cream & Nuts', nameAr: 'قشطة ومكسرات إضافية', pricePiastres: 2000 }] },
    ],
    recipes: [
      { productSku: 'ESP-SGL', variantNameEn: null, lines: [{ ingredientNameEn: 'Arabica Espresso Beans', quantity: 9, unit: 'g' }] },
      { productSku: 'ESP-DBL', variantNameEn: null, lines: [{ ingredientNameEn: 'Arabica Espresso Beans', quantity: 18, unit: 'g' }] },
      { productSku: 'ESP-MAC', variantNameEn: null, lines: [{ ingredientNameEn: 'Arabica Espresso Beans', quantity: 18, unit: 'g' }, { ingredientNameEn: 'Fresh Whole Milk', quantity: 40, unit: 'ml' }] },
      { productSku: 'ESP-AME', variantNameEn: 'Regular (240ml)', lines: [{ ingredientNameEn: 'Arabica Espresso Beans', quantity: 18, unit: 'g' }] },
      { productSku: 'ESP-AME', variantNameEn: 'Large (340ml)', lines: [{ ingredientNameEn: 'Arabica Espresso Beans', quantity: 22, unit: 'g' }] },
      { productSku: 'ESP-CAP', variantNameEn: 'Regular (240ml)', lines: [{ ingredientNameEn: 'Arabica Espresso Beans', quantity: 18, unit: 'g' }, { ingredientNameEn: 'Fresh Whole Milk', quantity: 160, unit: 'ml' }] },
      { productSku: 'ESP-CAP', variantNameEn: 'Large (340ml)', lines: [{ ingredientNameEn: 'Arabica Espresso Beans', quantity: 22, unit: 'g' }, { ingredientNameEn: 'Fresh Whole Milk', quantity: 240, unit: 'ml' }] },
      { productSku: 'ESP-LAT', variantNameEn: 'Regular (240ml)', lines: [{ ingredientNameEn: 'Arabica Espresso Beans', quantity: 18, unit: 'g' }, { ingredientNameEn: 'Fresh Whole Milk', quantity: 200, unit: 'ml' }] },
      { productSku: 'ESP-LAT', variantNameEn: 'Large (340ml)', lines: [{ ingredientNameEn: 'Arabica Espresso Beans', quantity: 22, unit: 'g' }, { ingredientNameEn: 'Fresh Whole Milk', quantity: 280, unit: 'ml' }] },
      { productSku: 'ESP-FW', variantNameEn: 'Regular (220ml)', lines: [{ ingredientNameEn: 'Arabica Espresso Beans', quantity: 18, unit: 'g' }, { ingredientNameEn: 'Fresh Whole Milk', quantity: 170, unit: 'ml' }] },
      { productSku: 'ESP-FW', variantNameEn: 'Large (320ml)', lines: [{ ingredientNameEn: 'Arabica Espresso Beans', quantity: 22, unit: 'g' }, { ingredientNameEn: 'Fresh Whole Milk', quantity: 250, unit: 'ml' }] },
      { productSku: 'ESP-MOC', variantNameEn: 'Regular (240ml)', lines: [{ ingredientNameEn: 'Arabica Espresso Beans', quantity: 18, unit: 'g' }, { ingredientNameEn: 'Fresh Whole Milk', quantity: 180, unit: 'ml' }, { ingredientNameEn: 'Dark Chocolate Cocoa Sauce', quantity: 30, unit: 'ml' }] },
      { productSku: 'ESP-SPN', variantNameEn: 'Regular (240ml)', lines: [{ ingredientNameEn: 'Arabica Espresso Beans', quantity: 18, unit: 'g' }, { ingredientNameEn: 'Fresh Whole Milk', quantity: 160, unit: 'ml' }, { ingredientNameEn: 'Sweetened Condensed Milk', quantity: 35, unit: 'ml' }] },
      { productSku: 'ESP-TRK', variantNameEn: 'Single', lines: [{ ingredientNameEn: 'Turkish Coffee Blend', quantity: 10, unit: 'g' }] },
      { productSku: 'ESP-TRK', variantNameEn: 'Double', lines: [{ ingredientNameEn: 'Turkish Coffee Blend', quantity: 20, unit: 'g' }] },
      { productSku: 'ESP-FRN', variantNameEn: null, lines: [{ ingredientNameEn: 'Turkish Coffee Blend', quantity: 14, unit: 'g' }, { ingredientNameEn: 'Fresh Whole Milk', quantity: 180, unit: 'ml' }] },
      { productSku: 'TEA-EGP', variantNameEn: null, lines: [{ ingredientNameEn: 'Egyptian Black Tea Bags', quantity: 1, unit: 'pcs' }] },
      { productSku: 'TEA-MNT', variantNameEn: null, lines: [{ ingredientNameEn: 'Egyptian Black Tea Bags', quantity: 1, unit: 'pcs' }, { ingredientNameEn: 'Fresh Lemons & Mint', quantity: 10, unit: 'g' }] },
      { productSku: 'TEA-GRN', variantNameEn: null, lines: [{ ingredientNameEn: 'Green & Mint Tea Sachets', quantity: 1, unit: 'pcs' }] },
      { productSku: 'TEA-MAT', variantNameEn: 'Regular (240ml)', lines: [{ ingredientNameEn: 'Ceremonial Matcha Powder', quantity: 4, unit: 'g' }, { ingredientNameEn: 'Fresh Whole Milk', quantity: 210, unit: 'ml' }] },
      { productSku: 'HOT-CHC', variantNameEn: null, lines: [{ ingredientNameEn: 'Dark Chocolate Cocoa Sauce', quantity: 45, unit: 'ml' }, { ingredientNameEn: 'Fresh Whole Milk', quantity: 210, unit: 'ml' }] },
      { productSku: 'HOT-SHL', variantNameEn: null, lines: [{ ingredientNameEn: 'Sahlab Powder & Nuts', quantity: 35, unit: 'g' }, { ingredientNameEn: 'Fresh Whole Milk', quantity: 220, unit: 'ml' }] },
      { productSku: 'HOT-KAR', variantNameEn: null, lines: [{ ingredientNameEn: 'Dried Karkadeh Petals', quantity: 15, unit: 'g' }] },
      { productSku: 'ICD-LAT', variantNameEn: 'Medium', lines: [{ ingredientNameEn: 'Arabica Espresso Beans', quantity: 18, unit: 'g' }, { ingredientNameEn: 'Fresh Whole Milk', quantity: 200, unit: 'ml' }] },
      { productSku: 'ICD-LAT', variantNameEn: 'Large', lines: [{ ingredientNameEn: 'Arabica Espresso Beans', quantity: 22, unit: 'g' }, { ingredientNameEn: 'Fresh Whole Milk', quantity: 280, unit: 'ml' }] },
      { productSku: 'ICD-SPN', variantNameEn: 'Medium', lines: [{ ingredientNameEn: 'Arabica Espresso Beans', quantity: 18, unit: 'g' }, { ingredientNameEn: 'Fresh Whole Milk', quantity: 170, unit: 'ml' }, { ingredientNameEn: 'Sweetened Condensed Milk', quantity: 40, unit: 'ml' }] },
      { productSku: 'ICD-CRM', variantNameEn: 'Medium', lines: [{ ingredientNameEn: 'Arabica Espresso Beans', quantity: 18, unit: 'g' }, { ingredientNameEn: 'Fresh Whole Milk', quantity: 190, unit: 'ml' }, { ingredientNameEn: 'Caramel Sauce & Syrup', quantity: 30, unit: 'ml' }, { ingredientNameEn: 'Vanilla Syrup', quantity: 15, unit: 'ml' }] },
      { productSku: 'JCE-ORG', variantNameEn: null, lines: [{ ingredientNameEn: 'Fresh Valencia Oranges', quantity: 450, unit: 'g' }] },
      { productSku: 'JCE-MNG', variantNameEn: null, lines: [{ ingredientNameEn: 'Mango Puree & Pulp', quantity: 250, unit: 'ml' }] },
      { productSku: 'JCE-LMN', variantNameEn: null, lines: [{ ingredientNameEn: 'Fresh Lemons & Mint', quantity: 120, unit: 'g' }] },
      { productSku: 'REF-HIB', variantNameEn: null, lines: [{ ingredientNameEn: 'Dried Karkadeh Petals', quantity: 18, unit: 'g' }] },
      { productSku: 'REF-PAS', variantNameEn: null, lines: [{ ingredientNameEn: 'Passion Fruit Syrup', quantity: 40, unit: 'ml' }, { ingredientNameEn: 'Fresh Lemons & Mint', quantity: 25, unit: 'g' }] },
      { productSku: 'SMH-BER', variantNameEn: null, lines: [{ ingredientNameEn: 'Mixed Berry Puree', quantity: 180, unit: 'ml' }] },
      { productSku: 'SMH-MNG', variantNameEn: null, lines: [{ ingredientNameEn: 'Mango Puree & Pulp', quantity: 180, unit: 'ml' }] },
      { productSku: 'BRK-SHK', variantNameEn: null, lines: [{ ingredientNameEn: 'Farm Fresh Eggs', quantity: 2, unit: 'pcs' }] },
      { productSku: 'SND-TRK', variantNameEn: null, lines: [{ ingredientNameEn: 'Butter Croissant Pastry', quantity: 1, unit: 'pcs' }, { ingredientNameEn: 'Smoked Turkey Breast Slices', quantity: 80, unit: 'g' }] },
      { productSku: 'SND-HLU', variantNameEn: null, lines: [{ ingredientNameEn: 'Artisan Ciabatta & Panini Bread', quantity: 1, unit: 'pcs' }, { ingredientNameEn: 'Halloumi Cheese', quantity: 90, unit: 'g' }] },
      { productSku: 'SND-CHK', variantNameEn: null, lines: [{ ingredientNameEn: 'Artisan Ciabatta & Panini Bread', quantity: 1, unit: 'pcs' }, { ingredientNameEn: 'Seasoned Grilled Chicken Breast', quantity: 120, unit: 'g' }] },
      { productSku: 'BKR-CRS', variantNameEn: null, lines: [{ ingredientNameEn: 'Butter Croissant Pastry', quantity: 1, unit: 'pcs' }] },
      { productSku: 'BKR-CHC', variantNameEn: null, lines: [{ ingredientNameEn: 'Pain au Chocolat Pastry', quantity: 1, unit: 'pcs' }] },
      { productSku: 'DES-CHS', variantNameEn: null, lines: [{ ingredientNameEn: 'Prepared Cheesecake & Tiramisu Portions', quantity: 1, unit: 'pcs' }] },
      { productSku: 'DES-TIR', variantNameEn: null, lines: [{ ingredientNameEn: 'Prepared Cheesecake & Tiramisu Portions', quantity: 1, unit: 'pcs' }] },
    ],
    suppliers: [
      { name: 'Nile Specialty Roasters', phone: '+20 100 220 1100', email: 'orders@nileroasters.example', notes: 'Single-origin espresso & Turkish coffee blends' },
      { name: 'Delta Fresh Dairy & Plant Milks', phone: '+20 100 330 2200', email: 'supply@deltadairy.example', notes: 'Daily chilled milk, oat milk, almond milk & cheeses' },
      { name: 'Cairo Artisan Bakery Supply', phone: '+20 111 440 3300', email: 'bakery@cairobakery.example', notes: 'Morning croissants, ciabatta, panini & patisserie' },
      { name: 'Upper Egypt Herbs & Produce', phone: '+20 122 550 4400', email: 'produce@upperherbs.example', notes: 'Aswan karkadeh, fresh oranges, lemons, mint & mango' },
      { name: 'Giza Beverage Syrups & Tea Co.', phone: '+20 155 660 5500', email: 'syrups@gizabev.example', notes: 'Monin-grade syrups, sauces, matcha & packaged tea' },
    ],
    tables: [
      { name: 'T1', zone: 'Indoor Hall', capacity: 2 },
      { name: 'T2', zone: 'Indoor Hall', capacity: 2 },
      { name: 'T3', zone: 'Indoor Hall', capacity: 4 },
      { name: 'T4', zone: 'Indoor Hall', capacity: 4 },
      { name: 'T5', zone: 'Indoor Hall', capacity: 4 },
      { name: 'T6', zone: 'Indoor Hall', capacity: 6 },
      { name: 'P1', zone: 'Patio Terrace', capacity: 2 },
      { name: 'P2', zone: 'Patio Terrace', capacity: 4 },
      { name: 'P3', zone: 'Patio Terrace', capacity: 4 },
      { name: 'P4', zone: 'Patio Terrace', capacity: 6 },
      { name: 'B1', zone: 'Bar Counter', capacity: 1 },
      { name: 'B2', zone: 'Bar Counter', capacity: 1 },
    ],
    sampleCustomers: [
      { fullName: 'Nourhan El-Masry [Sample]', phone: '0100000001', preferences: '[Sample Customer] Oat milk flat white, no sugar' },
      { fullName: 'Karim Mansour [Sample]', phone: '0100000002', preferences: '[Sample Customer] Iced Spanish latte & croissant' },
      { fullName: 'Salma Hassan [Sample]', phone: '0100000003', preferences: '[Sample Customer] Fresh lemon mint, patio seating' },
    ],
    options: {
      includeTables: options?.includeTables ?? true,
      populateSuggestedOpeningStock: options?.populateSuggestedOpeningStock ?? false,
      includeSampleCustomers: options?.includeSampleCustomers ?? false,
    },
  });
}

export function importCatalogueBundle(
  db: SqliteDatabase,
  actor: AuthEmployee,
  rawInput: CatalogueBundleInput
): CatalogueImportResult {
  const canImportAll = hasPermission(actor.permissions, 'admin:settings');
  const canAdjustInventory = hasPermission(actor.permissions, 'inventory:adjust');
  if (!canImportAll && !canAdjustInventory) {
    throw new Error('FORBIDDEN');
  }

  const parsed = catalogueImportSchema.parse(rawInput);

  if (parsed.suppliers.length > 0 && !canImportAll && !hasPermission(actor.permissions, 'purchasing:manage')) {
    throw new Error('FORBIDDEN');
  }
  if (parsed.tables.length > 0 && parsed.options.includeTables && !canImportAll && !hasPermission(actor.permissions, 'tables:manage')) {
    throw new Error('FORBIDDEN');
  }

  return withTransaction(db, () => {
    const now = new Date().toISOString();
    const imported = {
      categories: 0,
      ingredients: 0,
      products: 0,
      variants: 0,
      modifiers: 0,
      recipes: 0,
      suppliers: 0,
      tables: 0,
      sampleCustomers: 0,
    };
    const skippedDuplicates = {
      categories: 0,
      ingredients: 0,
      products: 0,
      recipes: 0,
      suppliers: 0,
      tables: 0,
      sampleCustomers: 0,
    };

    // 1. Categories (branch-scoped, duplicate-safe, never overwrite existing)
    const existingCats = db
      .prepare('SELECT id, name_en FROM categories WHERE branch_id = ?')
      .all(actor.branchId) as Array<{ id: string; name_en: string }>;
    const catByLowerName = new Map(existingCats.map((c) => [c.name_en.trim().toLowerCase(), c.id]));

    for (const cat of parsed.categories) {
      const key = cat.nameEn.trim().toLowerCase();
      if (catByLowerName.has(key)) {
        skippedDuplicates.categories += 1;
        continue;
      }
      const id = crypto.randomUUID();
      db.prepare(
        `INSERT INTO categories (id, organization_id, branch_id, name_en, name_ar, sort_order, is_active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
      ).run(id, actor.organizationId, actor.branchId, cat.nameEn, cat.nameAr, cat.sortOrder, now);
      catByLowerName.set(key, id);
      imported.categories += 1;
    }

    // 2. Ingredients (actual stock starts at 0 unless explicitly opted in; minimum_level & cost hold suggested baselines)
    const existingIngs = db
      .prepare('SELECT id, name_en, unit FROM ingredients WHERE branch_id = ?')
      .all(actor.branchId) as Array<{ id: string; name_en: string; unit: IngredientUnit }>;
    const ingByLowerName = new Map(
      existingIngs.map((i) => [i.name_en.trim().toLowerCase(), { id: i.id, unit: i.unit }])
    );

    for (const ing of parsed.ingredients) {
      const key = ing.nameEn.trim().toLowerCase();
      if (ingByLowerName.has(key)) {
        skippedDuplicates.ingredients += 1;
        continue;
      }
      const id = crypto.randomUUID();
      const openingQty = parsed.options.populateSuggestedOpeningStock ? ing.suggestedParQty : 0;
      db.prepare(
        `INSERT INTO ingredients (
           id, organization_id, branch_id, name_en, name_ar, unit,
           theoretical_qty, physical_qty, minimum_level_qty, cost_per_unit_piastres,
           location, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        actor.organizationId,
        actor.branchId,
        ing.nameEn,
        ing.nameAr,
        ing.unit,
        openingQty,
        openingQty,
        ing.suggestedMinimumLevelQty,
        ing.suggestedCostPerUnitPiastres,
        ing.location,
        now,
        now
      );

      if (openingQty > 0) {
        db.prepare(
          `INSERT INTO stock_movements (
             id, organization_id, branch_id, ingredient_id, movement_type,
             quantity_delta, unit_cost_piastres, source_type, source_id, reason,
             location, employee_id, created_at
           ) VALUES (?, ?, ?, ?, 'opening_balance', ?, ?, 'catalogue_import', ?, ?, ?, ?, ?)`
        ).run(
          crypto.randomUUID(),
          actor.organizationId,
          actor.branchId,
          id,
          openingQty,
          ing.suggestedCostPerUnitPiastres,
          id,
          'Suggested starter par stock (pending physical verification)',
          ing.location,
          actor.id,
          now
        );
      }

      ingByLowerName.set(key, { id, unit: ing.unit });
      imported.ingredients += 1;
    }

    // 3. Products, Variants & Modifiers (matched by branch-unique SKU)
    const existingProds = db
      .prepare('SELECT id, sku FROM products WHERE branch_id = ?')
      .all(actor.branchId) as Array<{ id: string; sku: string }>;
    const prodIdBySku = new Map(existingProds.map((p) => [p.sku.trim().toUpperCase(), p.id]));

    const existingVars = db
      .prepare('SELECT id, product_id, name_en FROM product_variants WHERE branch_id = ?')
      .all(actor.branchId) as Array<{ id: string; product_id: string; name_en: string }>;
    const variantIdByKey = new Map(
      existingVars.map((v) => [`${v.product_id}::${v.name_en.trim().toLowerCase()}`, v.id])
    );

    for (const prod of parsed.products) {
      const skuKey = prod.sku.trim().toUpperCase();
      if (prodIdBySku.has(skuKey)) {
        skippedDuplicates.products += 1;
        continue;
      }

      const catId = catByLowerName.get(prod.categoryNameEn.trim().toLowerCase());
      if (!catId) {
        throw new Error(`IMPORT_UNKNOWN_CATEGORY: "${prod.categoryNameEn}" for SKU ${prod.sku}`);
      }

      const prodId = crypto.randomUUID();
      db.prepare(
        `INSERT INTO products (
           id, organization_id, branch_id, category_id, sku, name_en, name_ar,
           description_en, description_ar, base_price_piastres, station, is_active, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      ).run(
        prodId,
        actor.organizationId,
        actor.branchId,
        catId,
        prod.sku,
        prod.nameEn,
        prod.nameAr,
        prod.descriptionEn,
        prod.descriptionAr,
        prod.basePricePiastres,
        prod.station,
        now,
        now
      );
      prodIdBySku.set(skuKey, prodId);
      imported.products += 1;

      for (const v of prod.variants) {
        const varId = crypto.randomUUID();
        db.prepare(
          `INSERT INTO product_variants (id, organization_id, branch_id, product_id, name_en, name_ar, price_delta_piastres, is_default)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(varId, actor.organizationId, actor.branchId, prodId, v.nameEn, v.nameAr, v.priceDeltaPiastres, v.isDefault ? 1 : 0);
        variantIdByKey.set(`${prodId}::${v.nameEn.trim().toLowerCase()}`, varId);
        imported.variants += 1;
      }

      for (const m of prod.modifiers) {
        db.prepare(
          `INSERT INTO product_modifiers (id, organization_id, branch_id, product_id, name_en, name_ar, price_piastres, is_active)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
        ).run(crypto.randomUUID(), actor.organizationId, actor.branchId, prodId, m.nameEn, m.nameAr, m.pricePiastres);
        imported.modifiers += 1;
      }
    }

    // 4. Recipes & Recipe Items (never overwrite existing recipe for product+variant)
    for (const rec of parsed.recipes) {
      const prodId = prodIdBySku.get(rec.productSku.trim().toUpperCase());
      if (!prodId) {
        throw new Error(`IMPORT_UNKNOWN_PRODUCT_SKU: "${rec.productSku}"`);
      }

      let variantId: string | null = null;
      if (rec.variantNameEn) {
        variantId = variantIdByKey.get(`${prodId}::${rec.variantNameEn.trim().toLowerCase()}`) ?? null;
        if (!variantId) {
          throw new Error(`IMPORT_UNKNOWN_VARIANT: "${rec.variantNameEn}" on SKU ${rec.productSku}`);
        }
      }

      const existingRecipe = variantId
        ? (db
            .prepare('SELECT id FROM recipes WHERE product_id = ? AND variant_id = ? AND branch_id = ?')
            .get(prodId, variantId, actor.branchId) as { id: string } | undefined)
        : (db
            .prepare('SELECT id FROM recipes WHERE product_id = ? AND variant_id IS NULL AND branch_id = ?')
            .get(prodId, actor.branchId) as { id: string } | undefined);

      if (existingRecipe) {
        skippedDuplicates.recipes += 1;
        continue;
      }

      const recipeId = crypto.randomUUID();
      db.prepare(
        `INSERT INTO recipes (id, organization_id, branch_id, product_id, variant_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(recipeId, actor.organizationId, actor.branchId, prodId, variantId, now);

      for (const line of rec.lines) {
        const ing = ingByLowerName.get(line.ingredientNameEn.trim().toLowerCase());
        if (!ing) {
          throw new Error(`IMPORT_UNKNOWN_INGREDIENT: "${line.ingredientNameEn}"`);
        }
        const qty = line.unit ? convertIngredientUnit(line.quantity, line.unit, ing.unit) : line.quantity;
        db.prepare(`INSERT INTO recipe_items (id, recipe_id, ingredient_id, quantity) VALUES (?, ?, ?, ?)`).run(
          crypto.randomUUID(),
          recipeId,
          ing.id,
          qty
        );
      }

      imported.recipes += 1;
    }

    // 5. Suppliers (branch-scoped, duplicate-safe)
    const existingSuppliers = db
      .prepare('SELECT name FROM suppliers WHERE branch_id = ?')
      .all(actor.branchId) as Array<{ name: string }>;
    const supplierNames = new Set(existingSuppliers.map((s) => s.name.trim().toLowerCase()));

    for (const sup of parsed.suppliers) {
      const key = sup.name.trim().toLowerCase();
      if (supplierNames.has(key)) {
        skippedDuplicates.suppliers += 1;
        continue;
      }
      db.prepare(
        `INSERT INTO suppliers (id, organization_id, branch_id, name, phone, email, notes, balance_due_piastres, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
      ).run(crypto.randomUUID(), actor.organizationId, actor.branchId, sup.name, sup.phone, sup.email, sup.notes, now);
      supplierNames.add(key);
      imported.suppliers += 1;
    }

    // 6. Tables & Seating Areas (only when includeTables=true, duplicate-safe)
    if (parsed.options.includeTables) {
      const existingTables = db
        .prepare('SELECT name FROM cafe_tables WHERE branch_id = ?')
        .all(actor.branchId) as Array<{ name: string }>;
      const tableNames = new Set(existingTables.map((t) => t.name.trim().toLowerCase()));

      for (const tbl of parsed.tables) {
        const key = tbl.name.trim().toLowerCase();
        if (tableNames.has(key)) {
          skippedDuplicates.tables += 1;
          continue;
        }
        db.prepare(
          `INSERT INTO cafe_tables (id, organization_id, branch_id, name, zone, capacity, status, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'available', ?)`
        ).run(crypto.randomUUID(), actor.organizationId, actor.branchId, tbl.name, tbl.zone, tbl.capacity, now);
        tableNames.add(key);
        imported.tables += 1;
      }
    }

    // 7. Optional Sample Customers (opt-in only, clearly identified, safely removable)
    if (parsed.options.includeSampleCustomers) {
      const existingPhones = db
        .prepare('SELECT phone FROM customers WHERE organization_id = ?')
        .all(actor.organizationId) as Array<{ phone: string }>;
      const phoneSet = new Set(existingPhones.map((c) => c.phone.trim()));

      for (const cust of parsed.sampleCustomers) {
        if (phoneSet.has(cust.phone.trim())) {
          skippedDuplicates.sampleCustomers += 1;
          continue;
        }
        const pref = cust.preferences.includes('[Sample')
          ? cust.preferences
          : `[Sample Customer] ${cust.preferences}`;
        db.prepare(
          `INSERT INTO customers (id, organization_id, branch_id, full_name, phone, preferences, loyalty_points, total_spent_piastres, visit_count, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?)`
        ).run(
          crypto.randomUUID(),
          actor.organizationId,
          actor.branchId,
          cust.fullName,
          cust.phone,
          pref,
          now,
          now
        );
        phoneSet.add(cust.phone.trim());
        imported.sampleCustomers += 1;
      }
    }

    recordAuditEvent(db, {
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      employeeId: actor.id,
      action: 'catalogue.imported',
      entityType: 'branch',
      entityId: actor.branchId,
      details: {
        imported,
        skippedDuplicates,
        actualStockInitialized: parsed.options.populateSuggestedOpeningStock,
      },
    });

    enqueueOutboxEvent(db, {
      idempotencyKey: `catalogue-import-${actor.branchId}-${crypto.randomUUID()}`,
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      aggregateType: 'catalogue',
      aggregateId: actor.branchId,
      eventType: 'catalogue.imported',
      payload: { imported, skippedDuplicates },
    });

    return {
      branchId: actor.branchId,
      organizationId: actor.organizationId,
      imported,
      skippedDuplicates,
      actualStockInitialized: parsed.options.populateSuggestedOpeningStock,
    };
  });
}
