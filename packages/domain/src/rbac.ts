export type RoleCode =
  | 'owner'
  | 'administrator'
  | 'manager'
  | 'cashier'
  | 'barista'
  | 'waiter'
  | 'kitchen'
  | 'storekeeper';

export const ALL_PERMISSIONS = [
  'pos:order',
  'pos:discount',
  'pos:void',
  'pos:refund',
  'pos:partial_payment',
  'tables:manage',
  'kds:operate',
  'cash:shift',
  'cash:movement',
  'cash:shift_override',
  'inventory:view',
  'inventory:adjust',
  'purchasing:manage',
  'staff:manage',
  'customers:manage',
  'loyalty:redeem',
  'reports:operational',
  'reports:owner_financial',
  'admin:settings',
  'admin:backups',
  'admin:sync',
] as const;

export type Permission = (typeof ALL_PERMISSIONS)[number];

export const ROLE_DEFAULT_PERMISSIONS: Record<RoleCode, Permission[]> = {
  owner: [...ALL_PERMISSIONS],
  administrator: [
    'pos:order',
    'pos:discount',
    'pos:void',
    'pos:refund',
    'pos:partial_payment',
    'tables:manage',
    'kds:operate',
    'cash:shift',
    'cash:movement',
    'cash:shift_override',
    'inventory:view',
    'inventory:adjust',
    'purchasing:manage',
    'staff:manage',
    'customers:manage',
    'loyalty:redeem',
    'reports:operational',
    'admin:settings',
    'admin:backups',
    'admin:sync',
  ],
  manager: [
    'pos:order',
    'pos:discount',
    'pos:void',
    'pos:refund',
    'pos:partial_payment',
    'tables:manage',
    'kds:operate',
    'cash:shift',
    'cash:movement',
    'cash:shift_override',
    'inventory:view',
    'inventory:adjust',
    'purchasing:manage',
    'customers:manage',
    'loyalty:redeem',
    'reports:operational',
  ],
  cashier: [
    'pos:order',
    'pos:partial_payment',
    'tables:manage',
    'cash:shift',
    'customers:manage',
  ],
  barista: ['kds:operate', 'inventory:view'],
  waiter: ['pos:order', 'tables:manage', 'kds:operate', 'customers:manage'],
  kitchen: ['kds:operate', 'inventory:view'],
  storekeeper: ['inventory:view', 'inventory:adjust', 'purchasing:manage'],
};

export const SENSITIVE_OVERRIDE_PERMISSIONS: Permission[] = [
  'pos:refund',
  'pos:void',
  'pos:discount',
  'inventory:adjust',
  'cash:movement',
  'cash:shift_override',
  'loyalty:redeem',
  'staff:manage',
];

export function hasPermission(granted: readonly string[], required: Permission): boolean {
  return granted.includes(required);
}
