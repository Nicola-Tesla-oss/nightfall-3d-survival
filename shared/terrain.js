import { WORLD_RADIUS } from './constants.js';

/**
 * Deterministic, shared terrain height function used identically by both the
 * authoritative Node.js server simulation and the Three.js browser renderer.
 *
 * Features:
 * - A gently leveled crash clearing around (0, 0) for the plane wreck and starter camp
 * - Rolling forest hills and ridges in the playable zone (r <= WORLD_RADIUS)
 * - Subtle creek depression running diagonally through the southern woods
 * - Rising alpine mountain rim beyond WORLD_RADIUS to naturally enclose the valley
 */
export function getTerrainHeight(x, z) {
  const r = Math.hypot(x, z);

  // Broad rolling forest hills
  const broad =
    Math.sin(x * 0.036 + 0.4) * Math.cos(z * 0.031 - 0.3) * 3.2 +
    Math.sin((x + z) * 0.022) * 1.9 +
    Math.cos((x - z) * 0.047 + 1.1) * 1.1;

  // Medium ridge detail
  const detail =
    Math.sin(x * 0.095 + Math.cos(z * 0.08)) * 0.65 +
    Math.cos(z * 0.11 - x * 0.06) * 0.45;

  // Gentle micro-undulation
  const micro = Math.sin(x * 0.21 + z * 0.19) * 0.14;

  // Flatten the central crash clearing smoothly so plane wreck & starter camp sit cleanly
  const clearingBlend = smoothstep(7, 26, r);

  // Shallow ravine / stream valley weaving across south-east quadrant
  const streamLine = z - (24 + Math.sin(x * 0.06) * 10);
  const streamDip = -1.35 * Math.exp(-(streamLine * streamLine) / 90) * smoothstep(14, 28, r);

  // Outer mountain rim rising steeply past WORLD_RADIUS
  const rimStart = WORLD_RADIUS - 4;
  let rim = 0;
  if (r > rimStart) {
    const excess = (r - rimStart) / 26;
    const crag = 0.8 + 0.35 * Math.sin(Math.atan2(z, x) * 9.0) + 0.2 * Math.cos(Math.atan2(z, x) * 17.0);
    rim = excess * excess * 14.5 * crag;
  }

  return (broad + detail + micro) * clearingBlend + streamDip + rim;
}

/**
 * Finite-difference surface normal for aligning rocks, structures, and terrain lighting.
 */
export function getTerrainNormal(x, z, eps = 0.6) {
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

/**
 * Returns terrain slope steepness in [0, 1] where 0 is flat and 1 is vertical.
 */
export function getTerrainSlope(x, z) {
  const n = getTerrainNormal(x, z);
  return 1 - Math.max(0, Math.min(1, n.y));
}

/**
 * Returns ground biome color weights for vertex coloring the 3D terrain mesh.
 * Returns normalized RGB in [0, 1].
 */
export function getTerrainColor(x, z, height = getTerrainHeight(x, z)) {
  const r = Math.hypot(x, z);
  const slope = getTerrainSlope(x, z);

  // Base pine needle forest floor (deep mossy olive)
  let cr = 0.16;
  let cg = 0.24;
  let cb = 0.13;

  // Lush meadow tint in clearings and mid-lowland
  const clearingFactor = 1 - smoothstep(10, 32, r);
  const patch = 0.5 + 0.5 * Math.sin(x * 0.08 + 1.2) * Math.cos(z * 0.07 - 0.5);
  cr += (0.08 * clearingFactor) + (0.03 * patch);
  cg += (0.09 * clearingFactor) + (0.05 * patch);
  cb += (0.02 * clearingFactor);

  // Scorched earth right around plane crash site (0, -2)
  const crashDist = Math.hypot(x - 0, z + 2);
  const scorch = 1 - smoothstep(3.5, 11.5, crashDist);
  cr = lerp(cr, 0.20, scorch * 0.55);
  cg = lerp(cg, 0.17, scorch * 0.65);
  cb = lerp(cb, 0.13, scorch * 0.55);

  // Damp earthy soil in stream hollow
  if (height < -0.55) {
    const damp = clamp01((-0.55 - height) / 1.4);
    cr = lerp(cr, 0.14, damp * 0.65);
    cg = lerp(cg, 0.17, damp * 0.60);
    cb = lerp(cb, 0.14, damp * 0.45);
  }

  // Rocky grey granite on steep slopes and high alpine rim
  const rockFactor = clamp01(slope * 3.1 + smoothstep(4.5, 11.5, height) * 0.85);
  cr = lerp(cr, 0.30, rockFactor);
  cg = lerp(cg, 0.31, rockFactor);
  cb = lerp(cb, 0.30, rockFactor);

  // High alpine snow dusting on far rim peaks
  if (height > 12.0) {
    const snow = clamp01((height - 12.0) / 7.5);
    cr = lerp(cr, 0.72, snow * 0.75);
    cg = lerp(cg, 0.76, snow * 0.75);
    cb = lerp(cb, 0.78, snow * 0.75);
  }

  return { r: cr, g: cg, b: cb };
}

export function clampToWorld(x, z, margin = 2.5) {
  const maxR = WORLD_RADIUS - margin;
  const dist = Math.hypot(x, z);
  if (dist <= maxR || dist === 0) return { x, z };
  const scale = maxR / dist;
  return { x: x * scale, z: z * scale };
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}
