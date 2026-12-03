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

/**
 * Rich biome vertex colors: mossy forest floor, sunlit meadow patches,
 * pebbled lake/stream shorelines, scorched crash furrow, granite crags & alpine peaks.
 */
export function getTerrainColor(x, z, height = getTerrainHeight(x, z)) {
  const slope = getTerrainSlope(x, z);

  // Rich Pacific Northwest pine-needle & moss base
  const patchA = 0.5 + 0.5 * Math.sin(x * 0.065 + 0.9) * Math.cos(z * 0.058 - 0.4);
  const patchB = 0.5 + 0.5 * Math.sin((x - z) * 0.11);
  let cr = 0.12 + patchA * 0.05 + patchB * 0.025;
  let cg = 0.21 + patchA * 0.075 + patchB * 0.03;
  let cb = 0.10 + patchA * 0.02;

  // Darker loamy pine needles deeper in the woods
  const crashDist = Math.hypot(x, z + 4);
  const clearing = 1 - smoothstep(8, 26, crashDist);
  cr += clearing * 0.05;
  cg += clearing * 0.06;
  cb += clearing * 0.02;

  // Scorched impact earth directly around the plane wreck
  const scorch = 1 - smoothstep(3.5, 11, crashDist);
  cr = lerp(cr, 0.18, scorch * 0.55);
  cg = lerp(cg, 0.15, scorch * 0.65);
  cb = lerp(cb, 0.12, scorch * 0.55);

  // Wet sandy/pebble shoreline near water level
  if (height < WATER_LEVEL + 0.85) {
    const shore = 1 - smoothstep(WATER_LEVEL - 0.5, WATER_LEVEL + 0.85, height);
    cr = lerp(cr, 0.27, shore * 0.72);
    cg = lerp(cg, 0.25, shore * 0.65);
    cb = lerp(cb, 0.19, shore * 0.55);
  }

  // Deep lakebed silt underwater
  if (height < WATER_LEVEL - 0.4) {
    const deep = clamp01((WATER_LEVEL - 0.4 - height) / 1.8);
    cr = lerp(cr, 0.08, deep * 0.8);
    cg = lerp(cg, 0.13, deep * 0.8);
    cb = lerp(cb, 0.14, deep * 0.8);
  }

  // Slate granite cliff faces on steep slopes and high ridges
  const rockFactor = clamp01(slope * 3.0 + smoothstep(5.5, 13.0, height) * 0.85);
  cr = lerp(cr, 0.28, rockFactor);
  cg = lerp(cg, 0.29, rockFactor);
  cb = lerp(cb, 0.28, rockFactor);

  // Alpine snow dusting on outer peaks
  if (height > 13.5) {
    const snow = clamp01((height - 13.5) / 8.0);
    cr = lerp(cr, 0.74, snow * 0.78);
    cg = lerp(cg, 0.78, snow * 0.78);
    cb = lerp(cb, 0.81, snow * 0.78);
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
