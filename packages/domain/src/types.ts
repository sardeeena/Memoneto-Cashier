import type { Piastres } from './money';
import type { RoleCode } from './rbac';

export type OrderType = 'dine_in' | 'takeaway' | 'delivery';
export type OrderStatus =
  | 'draft'
  | 'held'
  | 'sent_to_kitchen'
  | 'preparing'
  | 'ready'
  | 'completed'
  | 'partially_paid'
  | 'cancelled'
  | 'refunded';

export type PaymentMethod = 'cash' | 'card' | 'meeza' | 'wallet' | 'bank_transfer' | 'loyalty';
export type TicketStatus = 'new' | 'preparing' | 'ready' | 'delivered';
export type TableStatus = 'available' | 'occupied' | 'reserved' | 'bill_requested';
export type SyncStatus = 'pending' | 'synced' | 'failed' | 'dead_letter';

export interface AuthEmployee {
  id: string;
  organizationId: string;
  branchId: string;
  username: string;
  fullName: string;
  role: RoleCode;
  permissions: string[];
  isActive: boolean;
}

export interface OrganizationBranchSettings {
  organizationId: string;
  organizationName: string;
  branchId: string;
  branchName: string;
  currency: 'EGP';
  timezone: 'Africa/Cairo';
  defaultLanguage: 'en' | 'ar';
  taxBps: number;
  taxInclusive: boolean;
  taxLabelEn: string;
  taxLabelAr: string;
  serviceChargeBps: number;
  allowPartialPayments: boolean;
  receiptWidthMm: 58 | 80;
  receiptHeaderEn: string;
  receiptHeaderAr: string;
  receiptFooterEn: string;
  receiptFooterAr: string;
  printerMode: 'simulator' | 'windows_usb';
  printerTarget: string;
  egyptEReceiptEnabled: boolean;
  loyaltyPiastresPerPoint: number;
  loyaltyPointValuePiastres: number;
  backupRetentionDays: number;
}

export interface CategoryRecord {
  id: string;
  nameEn: string;
  nameAr: string;
  sortOrder: number;
  isActive: boolean;
}

export interface ProductVariantRecord {
  id: string;
  productId: string;
  nameEn: string;
  nameAr: string;
  priceDeltaPiastres: Piastres;
  isDefault: boolean;
}

export interface ProductModifierRecord {
  id: string;
  productId: string;
  nameEn: string;
  nameAr: string;
  pricePiastres: Piastres;
  isActive: boolean;
}

export interface ProductRecord {
  id: string;
  categoryId: string;
  sku: string;
  nameEn: string;
  nameAr: string;
  descriptionEn: string;
  descriptionAr: string;
  basePricePiastres: Piastres;
  station: 'barista' | 'kitchen';
  isActive: boolean;
  variants: ProductVariantRecord[];
  modifiers: ProductModifierRecord[];
}
