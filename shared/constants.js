export const WORLD_RADIUS = 104;
export const TERRAIN_SIZE = 280;
export const TERRAIN_SEGMENTS = 148;
export const WATER_LEVEL = -0.85;

export const DAY_CYCLE_SECONDS = 240; // 4 minutes per full Day/Dusk/Night/Dawn cycle
export const SERVER_TICK_HZ = 20;
export const BROADCAST_HZ = 18;

export const MODEL_NAMES = [
  'pine_tree',
  'rock',
  'bush',
  'survivor',
  'cannibal',
  'stalker',
  'brute',
  'campfire',
  'barricade',
  'gate',
  'watchtower',
  'cabin',
  'spike_trap',
  'torch_stand',
  'crate',
  'plane_wreck',
  'tent',
  'cave_arch',
];

export const PLAYER_COLORS = [
  '#e59024', // Amber Flare
  '#22b8a6', // Pine Teal
  '#e0473c', // Signal Red
  '#4ba8e8', // Glacier Sky
  '#84cc16', // Moss Lime
  '#f97316', // Ember Orange
  '#eab308', // Rescue Gold
  '#34d399', // Forest Emerald
];

export const LANDMARKS = [
  { id: 'crash_site', name: 'Flugzeugwrack', x: 0, z: -4, clearRadius: 12 },
  { id: 'abandoned_camp', name: 'Verlassenes Zeltlager', x: -38, z: 24, clearRadius: 10 },
  { id: 'dark_cave', name: 'Düstere Höhle', x: 48, z: 32, clearRadius: 11 },
  { id: 'old_watchtower', name: 'Alter Wachturm', x: -34, z: -38, clearRadius: 10 },
];

export const WEAPONS = {
  axe: {
    id: 'axe',
    slot: 1,
    name: 'Überlebensaxt',
    shortName: 'Axt',
    damage: 28,
    critDamage: 50,
    range: 3.7,
    cooldown: 0.48,
    staminaCost: 8,
    canBlock: true,
    desc: 'Fällt Bäume, baut Steine ab & blockt Gegner (Rechtsklick)',
  },
  spear: {
    id: 'spear',
    slot: 2,
    name: 'Holzspeer',
    shortName: 'Speer',
    damage: 25,
    critDamage: 54,
    range: 4.6,
    cooldown: 0.37,
    staminaCost: 7,
    canBlock: true,
    desc: 'Schnelle Stiche mit großer Reichweite & hohem Krit-Schaden',
  },
  bow: {
    id: 'bow',
    slot: 3,
    name: 'Jagdbogen',
    shortName: 'Bogen',
    minDamage: 28,
    maxDamage: 72,
    critMultiplier: 1.55,
    maxChargeTime: 0.85,
    speed: 48,
    staminaCost: 6,
    canBlock: false,
    desc: 'Linksklick halten zum Spannen — durchdringende Kopfschüsse',
  },
  torch: {
    id: 'torch',
    slot: 4,
    name: 'Fackel',
    shortName: 'Fackel',
    damage: 16,
    critDamage: 28,
    range: 3.2,
    cooldown: 0.42,
    staminaCost: 5,
    canBlock: false,
    desc: 'Erhellt den Wald, schützt vor Kälte & entzündet Gegner',
  },
};

export const WEAPON_SLOTS = ['axe', 'spear', 'bow', 'torch'];

export const BUILD_RECIPES = {
  campfire: {
    id: 'campfire',
    name: 'Lagerfeuer',
    category: 'survival',
    description: 'Spendet Wärme & helles Licht, trocknet Regen und heilt langsam',
    cost: { wood: 4, stone: 2 },
    maxHp: 140,
    radius: 1.35,
    placeDistance: 4.2,
    warmthRadius: 14,
    lightRadius: 26,
    snappable: false,
  },
  torch_stand: {
    id: 'torch_stand',
    name: 'Fackelständer',
    category: 'survival',
    description: 'Dauerhafte hohe Feuerschale zur Beleuchtung deiner Basis',
    cost: { wood: 3, stone: 1 },
    maxHp: 120,
    radius: 0.85,
    placeDistance: 4.0,
    warmthRadius: 5,
    lightRadius: 22,
    snappable: false,
  },
  barricade: {
    id: 'barricade',
    name: 'Palisadenwand',
    category: 'defense',
    description: 'Hohe gespitzte Holzwand — rastet automatisch an Wänden/Toren ein',
    cost: { wood: 5, stone: 0 },
    maxHp: 280,
    radius: 1.75,
    width: 2.8,
    placeDistance: 4.8,
    spikeDamage: 12,
    snappable: true,
  },
  gate: {
    id: 'gate',
    name: 'Palisadentor',
    category: 'defense',
    description: 'Verstärktes Holztor — mit [E] für Spieler öffnen & schließen',
    cost: { wood: 6, stone: 1 },
    maxHp: 260,
    radius: 1.85,
    width: 3.0,
    placeDistance: 4.8,
    snappable: true,
    interactable: true,
  },
  spike_trap: {
    id: 'spike_trap',
    name: 'Stachelfalle',
    category: 'defense',
    description: 'Verletzt und verlangsamt anstürmende Monster massiv',
    cost: { wood: 4, stone: 2 },
    maxHp: 140,
    radius: 1.35,
    placeDistance: 4.2,
    trapDamage: 48,
    snappable: false,
  },
  watchtower: {
    id: 'watchtower',
    name: 'Wachturm',
    category: 'shelter',
    description: 'Erhöhte Holzplattform mit Rampe — ideal für Bogenschützen',
    cost: { wood: 12, stone: 4 },
    maxHp: 520,
    radius: 2.6,
    placeDistance: 6.2,
    platformHeight: 3.85,
    snappable: false,
  },
  cabin: {
    id: 'cabin',
    name: 'Holzhütte',
    category: 'shelter',
    description: 'Sicherer Schutz vor Regen, Kälte & Monstern mit HP-Regeneration',
    cost: { wood: 10, stone: 4 },
    maxHp: 500,
    radius: 3.0,
    placeDistance: 6.0,
    warmthRadius: 10,
    shelterRadius: 4.8,
    snappable: false,
  },
};

export const CRAFT_RECIPES = {
  arrows: {
    id: 'arrows',
    name: 'Pfeilbündel (+8)',
    description: '8 scharfe Steinpfeile für den Jagdbogen',
    cost: { wood: 2, stone: 1 },
    yieldArrows: 8,
  },
};

export const ENEMY_TYPES = {
  stalker: {
    id: 'stalker',
    name: 'Schattenspäher',
    hp: 65,
    speed: 7.3,
    chaseSpeed: 8.2,
    damage: 15,
    windup: 0.36,
    cooldown: 1.05,
    range: 2.15,
    structureDamage: 10,
    scale: 0.94,
    eyeColor: '#ffc929',
  },
  cannibal: {
    id: 'cannibal',
    name: 'Kannibale',
    hp: 112,
    speed: 5.5,
    chaseSpeed: 6.4,
    damage: 22,
    windup: 0.46,
    cooldown: 1.25,
    range: 2.3,
    structureDamage: 18,
    scale: 1.05,
    eyeColor: '#ff341f',
  },
  brute: {
    id: 'brute',
    name: 'Wald-Mutant',
    hp: 300,
    speed: 4.3,
    chaseSpeed: 5.4,
    damage: 36,
    windup: 0.72,
    cooldown: 1.7,
    range: 2.85,
    structureDamage: 48,
    scale: 1.52,
    eyeColor: '#ff5d14',
  },
};

export const PHASE_LABELS = {
  day: 'Tag',
  dusk: 'Dämmerung',
  night: 'Nacht',
  dawn: 'Morgengrauen',
};

export const WEATHER_LABELS = {
  clear: 'Klar',
  fog: 'Dichter Nebel',
  rain: 'Regen',
  storm: 'Gewitter',
};

export function getDayPhase(dayTime) {
  const t = ((dayTime % 1) + 1) % 1;
  if (t < 0.48) return 'day';
  if (t < 0.60) return 'dusk';
  if (t < 0.90) return 'night';
  return 'dawn';
}

export function isBloodMoonNight(dayNumber) {
  return dayNumber >= 3 && dayNumber % 3 === 0;
}

export function sanitizeRoomId(raw) {
  const cleaned = String(raw || 'forest')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 28);
  return cleaned || 'forest';
}

export function sanitizePlayerName(raw, fallback = 'Überlebender') {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[<>]/g, '')
    .slice(0, 18);
  return cleaned || fallback;
}
