import { z } from 'zod';

export const nonEmptyStr = z.string().trim().min(1);
export const nonNegInt = z.number().int().min(0);
export const posInt = z.number().int().min(1);

export const initialSetupSchema = z.object({
  organizationName: z.string().trim().min(2).max(120),
  branchName: z.string().trim().min(2).max(120),
  ownerFullName: z.string().trim().min(2).max(120),
  username: z.string().trim().min(3).max(40).regex(/^[a-zA-Z0-9_.-]+$/),
  password: z.string().min(8).max(128),
  pin: z.string().regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits'),
});

export const loginSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('password'),
    username: nonEmptyStr,
    password: z.string().min(1),
    deviceId: z.string().trim().optional(),
  }),
  z.object({
    mode: z.literal('pin'),
    pin: z.string().regex(/^\d{4,6}$/),
    deviceId: z.string().trim().optional(),
  }),
]);

export const overridePinSchema = z.object({
  pin: z.string().regex(/^\d{4,6}$/),
  requiredPermission: nonEmptyStr,
});

export const orderItemInputSchema = z.object({
  productId: nonEmptyStr,
  variantId: z.string().trim().nullable().optional(),
  modifierIds: z.array(nonEmptyStr).default([]),
  quantity: posInt.max(500),
  notes: z.string().trim().max(300).default(''),
  lineDiscountPiastres: nonNegInt.default(0),
});

export const createOrderSchema = z.object({
  idempotencyKey: nonEmptyStr,
  orderType: z.enum(['dine_in', 'takeaway', 'delivery']),
  tableId: z.string().trim().nullable().optional(),
  customerId: z.string().trim().nullable().optional(),
  notes: z.string().trim().max(500).default(''),
  discountType: z.enum(['none', 'fixed', 'percent']).default('none'),
  discountValue: nonNegInt.default(0),
  overridePin: z.string().regex(/^\d{4,6}$/).optional(),
  hold: z.boolean().default(false),
  sendToKitchen: z.boolean().default(true),
  items: z.array(orderItemInputSchema).min(1),
});

export const paymentLineSchema = z.object({
  method: z.enum(['cash', 'card', 'meeza', 'wallet', 'bank_transfer', 'loyalty']),
  amountPiastres: posInt,
  tenderedPiastres: nonNegInt.optional(),
  reference: z.string().trim().max(120).optional(),
  loyaltyPointsRedeemed: nonNegInt.optional(),
});

export const payOrderSchema = z.object({
  idempotencyKey: nonEmptyStr,
  payments: z.array(paymentLineSchema).min(1),
  allowPartial: z.boolean().default(false),
  overridePin: z.string().regex(/^\d{4,6}$/).optional(),
});

export const addOrderItemsSchema = z.object({
  items: z.array(orderItemInputSchema).min(1),
  sendToKitchen: z.boolean().default(true),
});

export const voidOrderSchema = z.object({
  reason: z.string().trim().min(3).max(300),
  overridePin: z.string().regex(/^\d{4,6}$/),
});

export const refundOrderSchema = z.object({
  idempotencyKey: nonEmptyStr,
  amountPiastres: posInt,
  method: z.enum(['cash', 'card', 'meeza', 'wallet', 'bank_transfer']),
  reason: z.string().trim().min(3).max(300),
  restoreStock: z.boolean().default(false),
  overridePin: z.string().regex(/^\d{4,6}$/),
});

export const openShiftSchema = z.object({
  openingBalancePiastres: nonNegInt,
  notes: z.string().trim().max(300).default(''),
});

export const cashMovementSchema = z.object({
  type: z.enum(['addition', 'withdrawal', 'expense']),
  amountPiastres: posInt,
  category: z.string().trim().min(2).max(80),
  reason: z.string().trim().min(3).max(300),
  overridePin: z.string().regex(/^\d{4,6}$/).optional(),
});

export const closeShiftSchema = z.object({
  actualBalancePiastres: nonNegInt,
  varianceReason: z.string().trim().max(400).default(''),
  overridePin: z.string().regex(/^\d{4,6}$/).optional(),
});

export const createCategorySchema = z.object({
  nameEn: z.string().trim().min(1).max(80),
  nameAr: z.string().trim().min(1).max(80),
  sortOrder: z.number().int().default(0),
});

export const createProductSchema = z.object({
  categoryId: nonEmptyStr,
  sku: z.string().trim().min(1).max(40),
  nameEn: z.string().trim().min(1).max(120),
  nameAr: z.string().trim().min(1).max(120),
  descriptionEn: z.string().trim().max(300).default(''),
  descriptionAr: z.string().trim().max(300).default(''),
  basePricePiastres: nonNegInt,
  station: z.enum(['barista', 'kitchen']).default('barista'),
  variants: z
    .array(
      z.object({
        nameEn: nonEmptyStr,
        nameAr: nonEmptyStr,
        priceDeltaPiastres: z.number().int(),
        isDefault: z.boolean().default(false),
      })
    )
    .default([]),
  modifiers: z
    .array(
      z.object({
        nameEn: nonEmptyStr,
        nameAr: nonEmptyStr,
        pricePiastres: nonNegInt,
      })
    )
    .default([]),
});

export const createIngredientSchema = z.object({
  nameEn: nonEmptyStr,
  nameAr: nonEmptyStr,
  unit: z.enum(['g', 'kg', 'ml', 'l', 'pcs']),
  minimumLevelQty: z.number().min(0),
  costPerUnitPiastres: nonNegInt,
  location: z.string().trim().default('main_store'),
  initialQty: z.number().min(0).default(0),
});

export const stockAdjustmentSchema = z.object({
  ingredientId: nonEmptyStr,
  movementType: z.enum(['adjustment', 'wastage', 'damage', 'transfer', 'stock_count_variance']),
  quantityDelta: z.number().refine((v) => v !== 0, 'Quantity delta cannot be zero'),
  reason: z.string().trim().min(3).max(300),
  location: z.string().trim().default('main_store'),
  targetLocation: z.string().trim().optional(),
  batchCode: z.string().trim().optional(),
  expiresAt: z.string().trim().optional(),
  overridePin: z.string().regex(/^\d{4,6}$/),
});

export const upsertRecipeSchema = z.object({
  productId: nonEmptyStr,
  variantId: z.string().trim().nullable().optional(),
  lines: z.array(
    z.object({
      ingredientId: nonEmptyStr,
      quantity: z.number().positive(),
      unit: z.enum(['g', 'kg', 'ml', 'l', 'pcs']).optional(),
    })
  ),
});

export const stockCountSchema = z.object({
  notes: z.string().trim().max(300).default(''),
  overridePin: z.string().regex(/^\d{4,6}$/),
  lines: z
    .array(
      z.object({
        ingredientId: nonEmptyStr,
        countedQty: z.number().min(0),
      })
    )
    .min(1),
});

export const createSupplierSchema = z.object({
  name: nonEmptyStr,
  phone: z.string().trim().max(40).default(''),
  email: z.string().trim().max(120).default(''),
  notes: z.string().trim().max(300).default(''),
});

export const createPurchaseInvoiceSchema = z.object({
  idempotencyKey: nonEmptyStr,
  supplierId: nonEmptyStr,
  invoiceNumber: nonEmptyStr,
  paidPiastres: nonNegInt.default(0),
  receiveStockNow: z.boolean().default(true),
  notes: z.string().trim().max(300).default(''),
  items: z
    .array(
      z.object({
        ingredientId: nonEmptyStr,
        quantity: z.number().positive(),
        unit: z.enum(['g', 'kg', 'ml', 'l', 'pcs']).optional(),
        unitCostPiastres: posInt,
        batchCode: z.string().trim().optional(),
        expiresAt: z.string().trim().optional(),
      })
    )
    .min(1),
});

export const supplierPaymentSchema = z.object({
  invoiceId: nonEmptyStr,
  amountPiastres: posInt,
  method: z.enum(['cash', 'bank_transfer', 'card', 'meeza']),
  notes: z.string().trim().max(200).default(''),
});

export const supplierReturnSchema = z.object({
  supplierId: nonEmptyStr,
  invoiceId: z.string().trim().nullable().optional(),
  reason: z.string().trim().min(3).max(300),
  overridePin: z.string().regex(/^\d{4,6}$/),
  items: z
    .array(
      z.object({
        ingredientId: nonEmptyStr,
        quantity: z.number().positive(),
        unitCostPiastres: posInt,
      })
    )
    .min(1),
});

export const registerDeviceSchema = z.object({
  deviceId: z.string().trim().min(3).max(80).regex(/^[a-zA-Z0-9_.-]+$/),
  name: z.string().trim().min(2).max(100),
  deviceType: z.enum(['pos_desktop', 'pos_tablet', 'kds_screen', 'waiter_tablet', 'manager_web']).default('pos_tablet'),
});

export const createEmployeeSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  username: z.string().trim().min(3).max(40).regex(/^[a-zA-Z0-9_.-]+$/),
  password: z.string().min(8).max(128),
  pin: z.string().regex(/^\d{4,6}$/),
  role: z.enum([
    'owner',
    'administrator',
    'manager',
    'cashier',
    'barista',
    'waiter',
    'kitchen',
    'storekeeper',
  ]),
  baseSalaryPiastres: nonNegInt.default(0),
  permissions: z.array(nonEmptyStr).optional(),
});

export const createCustomerSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(6).max(30),
  preferences: z.string().trim().max(300).default(''),
});

export const createTableSchema = z.object({
  name: nonEmptyStr,
  zone: z.string().trim().default('Main Hall'),
  capacity: posInt.max(30).default(4),
});

export const updateSettingsSchema = z.object({
  organizationName: z.string().trim().min(2).max(120).optional(),
  branchName: z.string().trim().min(2).max(120).optional(),
  defaultLanguage: z.enum(['en', 'ar']).optional(),
  taxBps: z.number().int().min(0).max(5000).optional(),
  taxInclusive: z.boolean().optional(),
  taxLabelEn: z.string().trim().max(60).optional(),
  taxLabelAr: z.string().trim().max(60).optional(),
  serviceChargeBps: z.number().int().min(0).max(5000).optional(),
  allowPartialPayments: z.boolean().optional(),
  receiptWidthMm: z.union([z.literal(58), z.literal(80)]).optional(),
  receiptHeaderEn: z.string().trim().max(300).optional(),
  receiptHeaderAr: z.string().trim().max(300).optional(),
  receiptFooterEn: z.string().trim().max(300).optional(),
  receiptFooterAr: z.string().trim().max(300).optional(),
  printerMode: z.enum(['simulator', 'windows_usb']).optional(),
  printerTarget: z.string().trim().max(120).optional(),
  egyptEReceiptEnabled: z.boolean().optional(),
  loyaltyPiastresPerPoint: posInt.optional(),
  loyaltyPointValuePiastres: posInt.optional(),
  backupRetentionDays: posInt.max(365).optional(),
});

export const updateCategorySchema = z.object({
  id: nonEmptyStr,
  nameEn: z.string().trim().min(1).max(80),
  nameAr: z.string().trim().min(1).max(80),
  sortOrder: z.number().int().default(0),
  isActive: z.boolean().default(true),
});

export const updateProductSchema = z.object({
  id: nonEmptyStr,
  categoryId: nonEmptyStr.optional(),
  nameEn: z.string().trim().min(1).max(120).optional(),
  nameAr: z.string().trim().min(1).max(120).optional(),
  descriptionEn: z.string().trim().max(300).optional(),
  descriptionAr: z.string().trim().max(300).optional(),
  basePricePiastres: nonNegInt.optional(),
  station: z.enum(['barista', 'kitchen']).optional(),
  isActive: z.boolean().optional(),
});

export const updateIngredientSchema = z.object({
  id: nonEmptyStr,
  nameEn: z.string().trim().min(1).max(120).optional(),
  nameAr: z.string().trim().min(1).max(120).optional(),
  minimumLevelQty: z.number().min(0).optional(),
  costPerUnitPiastres: nonNegInt.optional(),
  location: z.string().trim().min(1).max(80).optional(),
});

export const catalogueImportSchema = z.object({
  categories: z
    .array(
      z.object({
        nameEn: z.string().trim().min(1).max(80),
        nameAr: z.string().trim().min(1).max(80),
        sortOrder: z.number().int().default(0),
      })
    )
    .default([]),
  ingredients: z
    .array(
      z.object({
        nameEn: z.string().trim().min(1).max(120),
        nameAr: z.string().trim().min(1).max(120),
        unit: z.enum(['g', 'kg', 'ml', 'l', 'pcs']),
        suggestedMinimumLevelQty: z.number().min(0),
        suggestedCostPerUnitPiastres: nonNegInt,
        suggestedParQty: z.number().min(0).default(0),
        location: z.string().trim().default('main_store'),
      })
    )
    .default([]),
  products: z
    .array(
      z.object({
        categoryNameEn: nonEmptyStr,
        sku: z.string().trim().min(2).max(40),
        nameEn: z.string().trim().min(1).max(120),
        nameAr: z.string().trim().min(1).max(120),
        descriptionEn: z.string().trim().max(300).default(''),
        descriptionAr: z.string().trim().max(300).default(''),
        basePricePiastres: posInt,
        station: z.enum(['barista', 'kitchen']),
        variants: z
          .array(
            z.object({
              nameEn: nonEmptyStr,
              nameAr: nonEmptyStr,
              priceDeltaPiastres: z.number().int(),
              isDefault: z.boolean().default(false),
            })
          )
          .default([]),
        modifiers: z
          .array(
            z.object({
              nameEn: nonEmptyStr,
              nameAr: nonEmptyStr,
              pricePiastres: nonNegInt,
            })
          )
          .default([]),
      })
    )
    .default([]),
  recipes: z
    .array(
      z.object({
        productSku: nonEmptyStr,
        variantNameEn: z.string().trim().nullable().optional(),
        lines: z
          .array(
            z.object({
              ingredientNameEn: nonEmptyStr,
              quantity: z.number().positive(),
              unit: z.enum(['g', 'kg', 'ml', 'l', 'pcs']).optional(),
            })
          )
          .min(1),
      })
    )
    .default([]),
  suppliers: z
    .array(
      z.object({
        name: nonEmptyStr,
        phone: z.string().trim().max(40).default(''),
        email: z.string().trim().max(120).default(''),
        notes: z.string().trim().max(300).default(''),
      })
    )
    .default([]),
  tables: z
    .array(
      z.object({
        name: nonEmptyStr,
        zone: z.string().trim().min(1).max(60),
        capacity: posInt.max(30),
      })
    )
    .default([]),
  sampleCustomers: z
    .array(
      z.object({
        fullName: z.string().trim().min(2).max(120),
        phone: z.string().trim().min(6).max(30),
        preferences: z.string().trim().max(300).default('[Sample Customer]'),
      })
    )
    .default([]),
  options: z
    .object({
      includeTables: z.boolean().default(true),
      populateSuggestedOpeningStock: z.boolean().default(false),
      includeSampleCustomers: z.boolean().default(false),
    })
    .default({
      includeTables: true,
      populateSuggestedOpeningStock: false,
      includeSampleCustomers: false,
    }),
});

