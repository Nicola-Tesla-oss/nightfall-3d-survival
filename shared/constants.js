export const WORLD_RADIUS = 88;
export const TERRAIN_SIZE = 240;
export const TERRAIN_SEGMENTS = 128;

export const DAY_CYCLE_SECONDS = 210; // 3.5 minutes full day/dusk/night/dawn cycle
export const SERVER_TICK_HZ = 20;
export const BROADCAST_HZ = 15;

export const MODEL_NAMES = [
  'pine_tree',
  'rock',
  'bush',
  'survivor',
  'cannibal',
  'campfire',
  'barricade',
  'cabin',
  'crate',
  'plane_wreck',
];

export const PLAYER_COLORS = [
  '#f59e0b', // Amber Flare
  '#14b8a6', // Pine Teal
  '#ef4444', // Signal Red
  '#38bdf8', // Glacier Sky
  '#84cc16', // Moss Lime
  '#fb923c', // Ember Orange
  '#eab308', // Rescue Gold
  '#22c55e', // Forest Emerald
];

export const BUILD_RECIPES = {
  campfire: {
    id: 'campfire',
    name: 'Lagerfeuer',
    shortName: 'Feuer',
    description: 'Wärme & Lichtkreis gegen Kälte und Dunkelheit',
    cost: { wood: 4, stone: 2 },
    maxHp: 120,
    radius: 1.35,
    placeDistance: 3.2,
    warmthRadius: 13,
    lightRadius: 20,
  },
  barricade: {
    id: 'barricade',
    name: 'Palisade',
    shortName: 'Palisade',
    description: 'Gespitzter Verteidigungswall gegen nächtliche Angreifer',
    cost: { wood: 5, stone: 0 },
    maxHp: 240,
    radius: 1.9,
    placeDistance: 3.4,
    spikeDamage: 9,
  },
  cabin: {
    id: 'cabin',
    name: 'Holzhütte',
    shortName: 'Hütte',
    description: 'Robuster Unterschlupf mit Schutz & Wärme-Regeneration',
    cost: { wood: 10, stone: 4 },
    maxHp: 420,
    radius: 3.1,
    placeDistance: 5.0,
    warmthRadius: 9.5,
  },
};

export const CONTEXT_ACTION_META = {
  chop: { id: 'chop', type: 'chop', label: 'Fällen', holdable: true, tone: 'amber' },
  mine: { id: 'mine', type: 'mine', label: 'Abbauen', holdable: true, tone: 'slate' },
  forage: { id: 'forage', type: 'forage', label: 'Sammeln', holdable: true, tone: 'green' },
  loot: { id: 'loot', type: 'loot', label: 'Plündern', holdable: false, tone: 'gold' },
  revive: { id: 'revive', type: 'revive', label: 'Heilen', holdable: true, tone: 'emerald' },
  attack: { id: 'attack', type: 'attack', label: 'Schlagen', holdable: true, tone: 'crimson' },
};

export const PHASE_LABELS = {
  day: 'Tag',
  dusk: 'Dämmerung',
  night: 'Nacht',
  dawn: 'Morgengrauen',
};

export function getDayPhase(dayTime) {
  const t = ((dayTime % 1) + 1) % 1;
  if (t < 0.50) return 'day';
  if (t < 0.62) return 'dusk';
  if (t < 0.90) return 'night';
  return 'dawn';
}

export function sanitizeRoomId(raw) {
  const cleaned = String(raw || 'forest')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 32);
  return cleaned || 'forest';
}

export function sanitizeDisplayId(raw) {
  const cleaned = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 24);
  return cleaned || 'IPAD-1';
}

export function sanitizePlayerName(raw, fallback = 'Überlebender') {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[<>]/g, '')
    .slice(0, 18);
  return cleaned || fallback;
}
