/**
 * Display units. Values on the wire never change (grams, °C, mL, m³ as the
 * devices report them); the server's `/api/v1/preferences` says which preset to
 * show, and both the portal and the iOS app render from the same table.
 */
export type UnitSystem = 'metric' | 'ca' | 'us';
export type Quantity = 'pet_weight' | 'litter_weight' | 'food' | 'temperature' | 'water' | 'air';
export type UnitDisplay = Record<Quantity, string>;

/** Mirrors `web/api/v1.py::UNIT_PRESETS`; the server's copy wins when loaded. */
export const UNIT_PRESETS: Record<UnitSystem, UnitDisplay> = {
  metric: {
    pet_weight: 'kg',
    litter_weight: 'kg',
    food: 'g',
    temperature: '°C',
    water: 'mL',
    air: 'm³',
  },
  ca: {
    pet_weight: 'lb',
    litter_weight: 'kg',
    food: 'g',
    temperature: '°C',
    water: 'mL',
    air: 'm³',
  },
  us: {
    pet_weight: 'lb',
    litter_weight: 'lb',
    food: 'oz',
    temperature: '°F',
    water: 'fl oz',
    air: 'ft³',
  },
};

export const UNIT_LABELS: Record<UnitSystem, string> = {
  metric: 'Metric',
  ca: 'Canadian',
  us: 'US',
};

/** Convert `v` (in the device's base unit for `q`) to `unit`, with its decimals. */
function convert(q: Quantity, v: number, unit: string): [number, number] {
  switch (unit) {
    case 'kg':
      return [v / 1000, 2];
    case 'lb':
      return [v / 453.59237, 2];
    case 'g':
      return [v, 0];
    case 'oz':
      return [v / 28.349523125, 1];
    case '°F':
      return [(v * 9) / 5 + 32, 1];
    case '°C':
      return [v, 1];
    case 'fl oz':
      return [v / 29.5735295625, 1];
    case 'mL':
      return [v, 0];
    case 'ft³':
      return [v * 35.3146667, 0];
    default:
      return [v, q === 'air' ? 0 : 2];
  }
}

/** The number alone, in the display unit (for charts). */
export function toDisplay(q: Quantity, v: number, u: UnitDisplay): number {
  const [n, dp] = convert(q, v, u[q]);
  return +n.toFixed(dp);
}

/** `v` in the base unit for `q`, formatted with its display unit. */
export function fmtQty(q: Quantity, v: number | null | undefined, u: UnitDisplay): string {
  if (v == null || !Number.isFinite(v)) return '—';
  const [n, dp] = convert(q, v, u[q]);
  return `${n.toFixed(dp)} ${u[q]}`;
}

/** Which quantity an entity's reading is, from its key and the unit it carries. */
export function quantityOf(key: string, unit: string | null): Quantity | null {
  if (unit === 'g') {
    if (key.includes('pet_weight') || key.includes('visit_weight')) return 'pet_weight';
    if (key.includes('litter')) return 'litter_weight';
    return 'food';
  }
  if (unit === '°C') return 'temperature';
  if (unit === 'mL' || unit === 'ml') return 'water';
  if (unit === 'm³') return 'air';
  return null;
}
