export type IngredientUnit = 'g' | 'kg' | 'ml' | 'l' | 'pcs';

const MASS_TO_GRAMS: Record<'g' | 'kg', number> = {
  g: 1,
  kg: 1000,
};

const VOLUME_TO_ML: Record<'ml' | 'l', number> = {
  ml: 1,
  l: 1000,
};

export function convertIngredientUnit(
  quantity: number,
  fromUnit: IngredientUnit,
  toUnit: IngredientUnit
): number {
  if (!Number.isFinite(quantity)) {
    throw new Error('INVALID_QUANTITY');
  }
  if (fromUnit === toUnit) {
    return quantity;
  }
  if ((fromUnit === 'g' || fromUnit === 'kg') && (toUnit === 'g' || toUnit === 'kg')) {
    const inGrams = quantity * MASS_TO_GRAMS[fromUnit];
    return inGrams / MASS_TO_GRAMS[toUnit];
  }
  if ((fromUnit === 'ml' || fromUnit === 'l') && (toUnit === 'ml' || toUnit === 'l')) {
    const inMl = quantity * VOLUME_TO_ML[fromUnit];
    return inMl / VOLUME_TO_ML[toUnit];
  }
  throw new Error(`INCOMPATIBLE_UNITS: cannot convert ${fromUnit} to ${toUnit}`);
}
