import { LANDMARKS, WATER_LEVEL, WORLD_RADIUS } from './constants.js';

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

/**
 * Shared deterministic terrain height function for Nightfall v2.0.
 * Used identically on the authoritative Node.js server and Three.js browser client.
 *
 * Features:
 * - Scenic forest lake in the northeast (28, -28) draining through a winding creek
 * - Rolling Pacific Northwest hills, forested ridges & rocky outcrops
 * - Smooth plateaus for all 4 landmarks (Plane Wreck, Abandoned Camp, Dark Cave, Old Watchtower)
 * - Steep alpine mountain ring enclosing the valley beyond WORLD_RADIUS
 */
export function getTerrainHeight(x, z) {
  const r = Math.hypot(x, z);

  // Broad Pacific Northwest hills and ridges sitting cleanly above water level
  const broad =
    Math.sin(x * 0.032 + 0.5) * Math.cos(z * 0.028 - 0.35) * 3.1 +
    Math.sin((x + z) * 0.021) * 1.65 +
    Math.cos((x - z) * 0.044 + 1.2) * 0.95;

  const detail =
    Math.sin(x * 0.088 + Math.cos(z * 0.075)) * 0.62 +
    Math.cos(z * 0.102 - x * 0.056) * 0.42;

  const micro = Math.sin(x * 0.22 + z * 0.18) * 0.12;

  // Positive dry forest baseline so accidental valley floods never occur
  let h = 2.85 + Math.max(-2.2, broad + detail + micro);

  // Smooth scenic plateaus for all 4 explorable Landmarks
  const crashDist = Math.hypot(x - LANDMARKS[0].x, z - LANDMARKS[0].z);
  h = lerp(1.65, h, smoothstep(9, 24, crashDist));

  const campDist = Math.hypot(x - LANDMARKS[1].x, z - LANDMARKS[1].z);
  h = lerp(2.2, h, smoothstep(7, 18, campDist));

  const caveDist = Math.hypot(x - LANDMARKS[2].x, z - LANDMARKS[2].z);
  const caveCliff =
    smoothstep(15, 4, Math.hypot(x - (LANDMARKS[2].x + 7), z - (LANDMARKS[2].z + 5))) * 6.2;
  h = lerp(2.3, h, smoothstep(6, 17, caveDist)) + caveCliff;

  const towerDist = Math.hypot(x - LANDMARKS[3].x, z - LANDMARKS[3].z);
  h = lerp(4.8, h, smoothstep(7, 19, towerDist));

  // Scenic Forest Lake basin in the northeast (30, -28)
  const lakeDx = (x - 30) / 1.15;
  const lakeDz = (z + 28) / 0.95;
  const lakeR = Math.hypot(lakeDx, lakeDz);
  const lakeFactor = 1 - smoothstep(10, 22, lakeR);
  h = lerp(h, -2.95, lakeFactor);

  // Winding forest creek flowing out of the lake southward along the eastern valley (x ≈ 24..14)
  const streamCenterX = 26 - (z + 18) * 0.14 + Math.sin(z * 0.075) * 6.0;
  const streamDist = Math.abs(x - streamCenterX);
  const streamMask = smoothstep(-20, -6, z) * (1 - smoothstep(72, 94, z));
  const streamCarve = (1 - smoothstep(2.4, 7.6, streamDist)) * streamMask;
  if (streamCarve > 0.001) {
    h = Math.min(h, lerp(h, -1.65, streamCarve));
  }

  // Enclosing alpine mountain rim beyond WORLD_RADIUS
  const rimStart = WORLD_RADIUS - 6;
  if (r > rimStart) {
    const excess = (r - rimStart) / 28;
    const angle = Math.atan2(z, x);
    const crag = 0.78 + 0.34 * Math.sin(angle * 8.0) + 0.22 * Math.cos(angle * 15.0);
    h += excess * excess * 18.5 * crag;
  }

  return h;
}

export function isWater(x, z) {
  return getTerrainHeight(x, z) < WATER_LEVEL + 0.06;
}

export function getWaterDepth(x, z) {
  return Math.max(0, WATER_LEVEL - getTerrainHeight(x, z));
}

export function getTerrainNormal(x, z, eps = 0.65) {
  const hL = getTerrainHeight(x - eps, z);
  const hR = getTerrainHeight(x + eps, z);
  const hD = getTerrainHeight(x, z - eps);
  const hU = getTerrainHeight(x, z + eps);

  const nx = hL - hR;
  const ny = 2 * eps;
  const nz = hD - hU;
  const len = Math.hypot(nx, ny, nz) || 1;
  return { x: nx / len, y: ny / len, z: nz / len };
}

export function getTerrainSlope(x, z) {
  const n = getTerrainNormal(x, z);
  return 1 - Math.max(0, Math.min(1, n.y));
}

function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function hexToLin(hex) {
  return [
    srgbToLinear(((hex >> 16) & 0xff) / 255),
    srgbToLinear(((hex >> 8) & 0xff) / 255),
    srgbToLinear((hex & 0xff) / 255),
  ];
}

function distToSegment(px, pz, ax, az, bx, bz) {
  const vx = bx - ax;
  const vz = bz - az;
  const lenSq = vx * vx + vz * vz;
  if (lenSq < 1e-6) return Math.hypot(px - ax, pz - az);
  const t = clamp01(((px - ax) * vx + (pz - az) * vz) / lenSq);
  return Math.hypot(px - (ax + vx * t), pz - (az + vz * t));
}

// Winding dirt forest trails connecting camp clearing, lake shore & all landmarks (visual-only)
const FOREST_TRAIL_CHAINS = [
  // Starter Camp -> Crash Site -> Lake Overlook Shore
  [[6.4, 4.6], [3.5, 0.5], [1.5, -5.5], [8.5, -10.5], [16.5, -14.8]],
  // Starter Camp -> Abandoned Camp (west-southwest curving trail)
  [[6.4, 4.6], [-3.0, 9.5], [-14.0, 12.5], [-26.5, 19.0], [-38.0, 24.0]],
  // Crash Site -> Old Watchtower (northwest ridge trail)
  [[0.0, -4.0], [-10.5, -13.0], [-19.5, -24.5], [-28.5, -31.5], [-34.0, -38.0]],
  // Starter Camp -> Dark Cave (southeast creek crossing trail)
  [[6.4, 4.6], [14.5, 12.0], [26.5, 18.5], [37.5, 25.5], [48.0, 32.0]],
];

/**
 * Pure visual helper returning shortest distance (meters) from (x, z) to the
 * winding matte earth-brown forest trails.
 */
export function getTrailDistance(x, z) {
  // Organic meander wobble so dirt paths feel natural, never ruler-straight
  const wx = x + Math.sin(z * 0.14) * 1.15;
  const wz = z + Math.cos(x * 0.13) * 1.15;
  let best = 999;
  for (const chain of FOREST_TRAIL_CHAINS) {
    for (let i = 0; i < chain.length - 1; i++) {
      const d = distToSegment(wx, wz, chain[i][0], chain[i][1], chain[i + 1][0], chain[i + 1][1]);
      if (d < best) best = d;
    }
  }
  return best;
}

const C_PINE_DARK = hexToLin(0x243d30);
const C_PINE_MID = hexToLin(0x2f4b35);
const C_PINE_LIGHT = hexToLin(0x3b5738);
const C_EARTH_TRAIL = hexToLin(0x7d5b47);
const C_EARTH_EDGE = hexToLin(0x664b3b);
const C_SLATE_ROCK = hexToLin(0x5a5f72);
const C_SHORE_WET = hexToLin(0x5d5752);
const C_LAKEBED = hexToLin(0x2b3e54);
const C_ALPINE_SNOW = hexToLin(0xdbe3f5);

/**
 * Stylized flat-shaded dusk biome vertex colors:
 * - Muted cool pine greens (#243D30 -> #3B5738) across woodland floor
 * - Warm matte earth brown (#7D5B47) for camp clearings & winding dirt trails
 * - Cool slate grey (#5A5F72) for rocky slopes & ridges
 * - Crisp snow caps on outer rim peaks
 */
export function getTerrainColor(x, z, height = getTerrainHeight(x, z)) {
  const slope = getTerrainSlope(x, z);

  // Clean low-frequency muted cool pine-green forest floor (#243D30 -> #3B5738)
  const patchA = 0.5 + 0.5 * Math.sin(x * 0.055 + 0.9) * Math.cos(z * 0.05 - 0.4);
  const patchB = 0.5 + 0.5 * Math.sin((x - z) * 0.09);
  const greenMix = clamp01(patchA * 0.68 + patchB * 0.32);

  let cr = greenMix < 0.5
    ? lerp(C_PINE_DARK[0], C_PINE_MID[0], greenMix * 2)
    : lerp(C_PINE_MID[0], C_PINE_LIGHT[0], (greenMix - 0.5) * 2);
  let cg = greenMix < 0.5
    ? lerp(C_PINE_DARK[1], C_PINE_MID[1], greenMix * 2)
    : lerp(C_PINE_MID[1], C_PINE_LIGHT[1], (greenMix - 0.5) * 2);
  let cb = greenMix < 0.5
    ? lerp(C_PINE_DARK[2], C_PINE_MID[2], greenMix * 2)
    : lerp(C_PINE_MID[2], C_PINE_LIGHT[2], (greenMix - 0.5) * 2);

  // Warm matte earth brown (#7D5B47) around starter campfire clearing, abandoned camp & trails
  const fireDist = Math.hypot(x - 6.4, z - 4.6);
  const crashDist = Math.hypot(x - LANDMARKS[0].x, z - LANDMARKS[0].z);
  const campDist = Math.hypot(x - LANDMARKS[1].x, z - LANDMARKS[1].z);
  const towerDist = Math.hypot(x - LANDMARKS[3].x, z - LANDMARKS[3].z);

  const campPatch = Math.max(
    1 - smoothstep(4.2, 10.5, fireDist),
    (1 - smoothstep(4.5, 11.5, crashDist)) * 0.72,
    (1 - smoothstep(4.0, 9.8, campDist)) * 0.9,
    (1 - smoothstep(3.0, 7.5, towerDist)) * 0.65
  );

  const trailDist = getTrailDistance(x, z);
  const trailCore = 1 - smoothstep(1.15, 2.55, trailDist);
  const trailRim = 1 - smoothstep(2.0, 3.6, trailDist);

  // Apply subtle earth-edge transition then rich matte earth brown core
  if (trailRim > 0.001 && height > WATER_LEVEL + 0.15) {
    cr = lerp(cr, C_EARTH_EDGE[0], trailRim * 0.55);
    cg = lerp(cg, C_EARTH_EDGE[1], trailRim * 0.55);
    cb = lerp(cb, C_EARTH_EDGE[2], trailRim * 0.55);
  }
  const earthMask = clamp01(Math.max(campPatch, trailCore));
  if (earthMask > 0.001 && height > WATER_LEVEL + 0.12) {
    cr = lerp(cr, C_EARTH_TRAIL[0], earthMask * 0.92);
    cg = lerp(cg, C_EARTH_TRAIL[1], earthMask * 0.92);
    cb = lerp(cb, C_EARTH_TRAIL[2], earthMask * 0.92);
  }

  // Cool muted slate-brown pebble shoreline near water level
  if (height < WATER_LEVEL + 0.95) {
    const shore = 1 - smoothstep(WATER_LEVEL - 0.4, WATER_LEVEL + 0.95, height);
    cr = lerp(cr, C_SHORE_WET[0], shore * 0.78);
    cg = lerp(cg, C_SHORE_WET[1], shore * 0.78);
    cb = lerp(cb, C_SHORE_WET[2], shore * 0.78);
  }

  // Cool blue-slate lakebed underwater
  if (height < WATER_LEVEL - 0.35) {
    const deep = clamp01((WATER_LEVEL - 0.35 - height) / 1.8);
    cr = lerp(cr, C_LAKEBED[0], deep * 0.85);
    cg = lerp(cg, C_LAKEBED[1], deep * 0.85);
    cb = lerp(cb, C_LAKEBED[2], deep * 0.85);
  }

  // Cool slate-grey rock (#5A5F72) on steep hillsides, cave cliff & high ridges
  const rockFactor = clamp01(slope * 3.1 + smoothstep(5.4, 12.2, height) * 0.9);
  cr = lerp(cr, C_SLATE_ROCK[0], rockFactor);
  cg = lerp(cg, C_SLATE_ROCK[1], rockFactor);
  cb = lerp(cb, C_SLATE_ROCK[2], rockFactor);

  // Crisp alpine snow dusting on outer valley rim peaks
  if (height > 12.5) {
    const snow = clamp01((height - 12.5) / 7.2);
    cr = lerp(cr, C_ALPINE_SNOW[0], snow * 0.88);
    cg = lerp(cg, C_ALPINE_SNOW[1], snow * 0.88);
    cb = lerp(cb, C_ALPINE_SNOW[2], snow * 0.88);
  }

  return { r: cr, g: cg, b: cb };
}

export function clampToWorld(x, z, margin = 3.0) {
  const maxR = WORLD_RADIUS - margin;
  const dist = Math.hypot(x, z);
  if (dist <= maxR || dist === 0) return { x, z };
  const scale = maxR / dist;
  return { x: x * scale, z: z * scale };
}
