import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { LANDMARKS, MODEL_NAMES, WATER_LEVEL, WORLD_RADIUS } from '/shared/constants.js';
import { getTerrainHeight, getTerrainSlope, getTrailDistance, isWater } from '/shared/terrain.js';

function flatMat(color, opts = {}) {
  return new THREE.MeshStandardMaterial({
    color,
    roughness: opts.roughness ?? 0.91,
    metalness: opts.metalness ?? 0.0,
    emissive: opts.emissive ?? 0x000000,
    emissiveIntensity: opts.emissiveIntensity ?? 1.0,
    flatShading: true,
    side: opts.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
  });
}

function createSeededRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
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

function mergeNonIndexedGeometries(geometries) {
  let totalVerts = 0;
  const flatList = geometries.map((g) => {
    const ni = g.index ? g.toNonIndexed() : g;
    ni.computeVertexNormals();
    totalVerts += ni.attributes.position.count;
    return ni;
  });
  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  let offset = 0;
  for (const g of flatList) {
    positions.set(g.attributes.position.array, offset);
    normals.set(g.attributes.normal.array, offset);
    offset += g.attributes.position.array.length;
    g.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  return merged;
}

/**
 * Pure visual-only terrain height for outer-rim mesh vertices & horizon vista trees.
 * Identical to server getTerrainHeight() across the entire playable map (r <= WORLD_RADIUS + 2),
 * while smoothing the non-playable outer rim (r > 106) into a scenic forested valley foothill
 * so jagged snow-capped alpine mountains rise unobstructed behind the lake & woods.
 */
export function getVisualTerrainHeight(x, z) {
  const baseH = getTerrainHeight(x, z);
  const r = Math.hypot(x, z);
  const blendStart = WORLD_RADIUS - 2;
  if (r <= blendStart) return baseH;
  const t = Math.min(1, (r - blendStart) / 24);
  const s = t * t * (3 - 2 * t);
  const ang = Math.atan2(z, x);
  const foothill =
    4.6 +
    Math.sin(ang * 7.0 + 0.5) * 2.4 +
    Math.cos(ang * 13.0 - 0.8) * 1.6 +
    Math.max(0, (r - WORLD_RADIUS) * 0.14);
  return baseH + (foothill - baseH) * s;
}

/**
 * Multi-layered animated Low-Poly flame assembly matching the stylized dusk palette:
 *  - Bright cream-yellow core (#FFF2A6)
 *  - Vivid orange mid flame tongues (#FF881E)
 *  - Tall fiery orange-red tips (#E04819)
 * Boosted into HDR (>1.0 linear) so selective UnrealBloomPass catches fire naturally
 * while ACESFilmicToneMapping preserves rich color gradients without white blowout.
 */
export function createLayeredLowPolyFire(scale = 1.0) {
  const group = new THREE.Group();
  group.name = 'layered_lowpoly_fire';
  const sc = scale * 1.15;

  const makeFlameMat = (hex, hdrBoost) =>
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(hex).multiplyScalar(hdrBoost),
      fog: false,
    });

  // Outer tips (#E04819) — 4 sharp sculpted angular low-poly flame tongues
  const outerGroup = new THREE.Group();
  const outerMat = makeFlameMat(0xe04819, 1.48);
  const outerDefs = [
    { r: 0.36, h: 1.38, x: 0.0, y: 0.62, z: 0.0, rx: 0.06, rz: -0.05, ry: 0.1 },
    { r: 0.26, h: 1.12, x: 0.16, y: 0.5, z: 0.09, rx: -0.15, rz: -0.18, ry: 1.2 },
    { r: 0.24, h: 1.04, x: -0.15, y: 0.46, z: -0.1, rx: 0.16, rz: 0.17, ry: 2.4 },
    { r: 0.21, h: 0.9, x: -0.05, y: 0.42, z: 0.16, rx: 0.18, rz: -0.08, ry: 3.7 },
  ];
  const outerMeshes = outerDefs.map((d) => {
    const geo = new THREE.ConeGeometry(d.r * sc, d.h * sc, 5).toNonIndexed();
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, outerMat);
    m.position.set(d.x * sc, d.y * sc, d.z * sc);
    m.rotation.set(d.rx, d.ry, d.rz);
    outerGroup.add(m);
    return m;
  });
  group.add(outerGroup);

  // Middle body (#FF881E) — fuller vibrant orange tongues
  const midGroup = new THREE.Group();
  const midMat = makeFlameMat(0xff881e, 1.8);
  const midDefs = [
    { r: 0.31, h: 1.04, x: 0.0, y: 0.47, z: 0.0, rx: -0.04, rz: 0.05, ry: 0.6 },
    { r: 0.23, h: 0.82, x: -0.13, y: 0.37, z: 0.11, rx: 0.12, rz: 0.14, ry: 1.9 },
    { r: 0.22, h: 0.78, x: 0.12, y: 0.36, z: -0.11, rx: -0.12, rz: -0.12, ry: 3.1 },
  ];
  const midMeshes = midDefs.map((d) => {
    const geo = new THREE.ConeGeometry(d.r * sc, d.h * sc, 5).toNonIndexed();
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, midMat);
    m.position.set(d.x * sc, d.y * sc, d.z * sc);
    m.rotation.set(d.rx, d.ry, d.rz);
    midGroup.add(m);
    return m;
  });
  group.add(midGroup);

  // Inner bright core (#FFF2A6) — luminous faceted core crystal
  const coreGeo = new THREE.ConeGeometry(0.21 * sc, 0.66 * sc, 5).toNonIndexed();
  coreGeo.computeVertexNormals();
  const coreMesh = new THREE.Mesh(coreGeo, makeFlameMat(0xfff2a6, 2.25));
  coreMesh.position.set(0, 0.3 * sc, 0);
  group.add(coreMesh);

  group.userData.update = (tSec, seed = 0) => {
    const f1 = Math.sin(tSec * 12.5 + seed * 3.1);
    const f2 = Math.cos(tSec * 18.7 + seed * 5.7);
    const f3 = Math.sin(tSec * 7.4 + seed * 1.9);

    outerGroup.scale.set(0.95 + f1 * 0.08, 0.93 + f2 * 0.15 + f3 * 0.08, 0.95 - f1 * 0.08);
    outerGroup.rotation.y = seed + tSec * 0.6 + f3 * 0.18;
    outerGroup.rotation.z = f1 * 0.065;

    midGroup.scale.set(0.96 - f2 * 0.08, 0.94 + f1 * 0.14, 0.96 + f2 * 0.08);
    midGroup.rotation.y = -tSec * 0.8 + seed;
    midGroup.rotation.x = f2 * 0.055;

    coreMesh.scale.set(0.93 + f2 * 0.09, 0.92 + f1 * 0.16, 0.93 + f2 * 0.09);
    coreMesh.rotation.y = tSec * 1.3 + seed;

    for (let i = 0; i < outerMeshes.length; i++) {
      outerMeshes[i].scale.y = 0.92 + Math.sin(tSec * (13.5 + i * 3.1) + seed + i * 2) * 0.17;
    }
    for (let i = 0; i < midMeshes.length; i++) {
      midMeshes[i].scale.y = 0.94 + Math.cos(tSec * (15.5 + i * 2.6) + seed + i) * 0.14;
    }
  };

  return group;
}

function buildProceduralFallback(name) {
  const g = new THREE.Group();
  g.name = `${name}_fallback`;

  const add = (geo, mat, pos = [0, 0, 0], rot = [0, 0, 0], partName = '') => {
    const flatGeo = geo.index ? geo.toNonIndexed() : geo;
    flatGeo.computeVertexNormals();
    const m = new THREE.Mesh(flatGeo, mat);
    m.position.set(pos[0], pos[1], pos[2]);
    m.rotation.set(rot[0], rot[1], rot[2]);
    if (partName) m.name = partName;
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
    return m;
  };

  switch (name) {
    case 'pine_tree':
      add(new THREE.CylinderGeometry(0.14, 0.34, 4.2, 6), flatMat(0x4a3327, { roughness: 0.94 }), [0, 2.0, 0]);
      add(new THREE.ConeGeometry(2.3, 2.6, 6), flatMat(0x243d30, { roughness: 0.92 }), [0.06, 3.1, -0.04]);
      add(new THREE.ConeGeometry(1.75, 2.4, 6), flatMat(0x2e4a35, { roughness: 0.92 }), [-0.05, 5.0, 0.05]);
      add(new THREE.ConeGeometry(1.1, 2.1, 6), flatMat(0x3b5738, { roughness: 0.92 }), [0.04, 6.9, -0.02]);
      break;
    case 'rock':
      add(new THREE.DodecahedronGeometry(1.08, 0), flatMat(0x5a5f72, { roughness: 0.92 }), [0, 0.55, 0]);
      break;
    case 'bush':
      add(new THREE.DodecahedronGeometry(0.62, 0), flatMat(0x2d4934, { roughness: 0.92 }), [0, 0.45, 0]);
      add(new THREE.IcosahedronGeometry(0.1, 0), flatMat(0xe04819, { roughness: 0.86 }), [0.35, 0.65, 0.35]);
      break;
    case 'survivor':
      add(new THREE.BoxGeometry(0.45, 0.7, 0.25), flatMat(0x544439), [0, 0.38, 0]);
      add(new THREE.BoxGeometry(0.54, 0.62, 0.3), flatMat(0xe6e8eb), [0, 1.07, 0], [0, 0, 0], 'survivor_accent');
      add(new THREE.BoxGeometry(0.32, 0.34, 0.32), flatMat(0xd9ac8b), [0, 1.56, -0.02]);
      break;
    case 'stalker':
      add(new THREE.BoxGeometry(0.38, 0.62, 0.26), flatMat(0x3b3d4a), [0, 0.95, -0.2], [0.65, 0, 0]);
      add(new THREE.IcosahedronGeometry(0.05, 0), flatMat(0xffd233, { emissive: 0xffaa00, emissiveIntensity: 3.0 }), [-0.08, 1.32, -0.65], [0, 0, 0], 'monster_eyes');
      add(new THREE.IcosahedronGeometry(0.05, 0), flatMat(0xffd233, { emissive: 0xffaa00, emissiveIntensity: 3.0 }), [0.08, 1.32, -0.65], [0, 0, 0], 'monster_eyes');
      break;
    case 'brute':
      add(new THREE.DodecahedronGeometry(0.75, 0), flatMat(0x857878), [0, 1.2, 0]);
      add(new THREE.IcosahedronGeometry(0.08, 0), flatMat(0xff6b14, { emissive: 0xff3b00, emissiveIntensity: 3.0 }), [-0.12, 1.68, -0.7], [0, 0, 0], 'monster_eyes');
      add(new THREE.IcosahedronGeometry(0.08, 0), flatMat(0xff6b14, { emissive: 0xff3b00, emissiveIntensity: 3.0 }), [0.12, 1.68, -0.7], [0, 0, 0], 'monster_eyes');
      break;
    case 'cannibal':
      add(new THREE.BoxGeometry(0.46, 0.72, 0.28), flatMat(0x777176), [0, 1.12, -0.1], [0.28, 0, 0]);
      add(new THREE.IcosahedronGeometry(0.05, 0), flatMat(0xff5a22, { emissive: 0xff2b0a, emissiveIntensity: 3.0 }), [-0.08, 1.63, -0.48], [0, 0, 0], 'monster_eyes');
      add(new THREE.IcosahedronGeometry(0.05, 0), flatMat(0xff5a22, { emissive: 0xff2b0a, emissiveIntensity: 3.0 }), [0.08, 1.63, -0.48], [0, 0, 0], 'monster_eyes');
      break;
    case 'gate':
      add(new THREE.CylinderGeometry(0.22, 0.24, 3.0, 6), flatMat(0x5b3f2d), [-1.4, 1.5, 0]);
      add(new THREE.CylinderGeometry(0.22, 0.24, 3.0, 6), flatMat(0x5b3f2d), [1.4, 1.5, 0]);
      add(new THREE.BoxGeometry(2.4, 2.2, 0.16), flatMat(0x7d5940), [0, 1.15, 0], [0, 0, 0], 'gate_door');
      break;
    case 'watchtower':
      add(new THREE.BoxGeometry(3.8, 0.26, 3.8), flatMat(0x7d5a42), [0, 3.74, 0]);
      add(new THREE.ConeGeometry(3.0, 1.6, 4), flatMat(0x484452), [0, 6.7, 0], [0, Math.PI / 4, 0]);
      break;
    case 'spike_trap':
      add(new THREE.BoxGeometry(2.0, 0.14, 1.6), flatMat(0x563c2a), [0, 0.08, 0]);
      add(new THREE.ConeGeometry(0.14, 0.85, 5), flatMat(0x8a6448), [0, 0.45, 0]);
      break;
    case 'torch_stand':
      add(new THREE.CylinderGeometry(0.09, 0.12, 2.55, 6), flatMat(0x5e412e), [0, 1.25, 0]);
      add(new THREE.DodecahedronGeometry(0.24, 0), flatMat(0xff881e, { emissive: 0xff6210, emissiveIntensity: 2.5 }), [0, 2.7, 0]);
      break;
    case 'campfire':
      add(new THREE.ConeGeometry(0.45, 0.65, 6), flatMat(0x5e3b27), [0, 0.32, 0]);
      add(new THREE.DodecahedronGeometry(0.28, 0), flatMat(0xff881e, { emissive: 0xff6210, emissiveIntensity: 2.5 }), [0, 0.24, 0]);
      break;
    case 'barricade':
      add(new THREE.BoxGeometry(2.8, 2.2, 0.35), flatMat(0x73513a), [0, 1.1, 0]);
      break;
    case 'cabin':
      add(new THREE.BoxGeometry(4.2, 2.3, 3.8), flatMat(0x76533c), [0, 1.15, 0]);
      break;
    case 'crate':
      add(new THREE.BoxGeometry(1.06, 0.78, 0.84), flatMat(0x916745), [0, 0.39, 0]);
      break;
    case 'plane_wreck':
      add(new THREE.CylinderGeometry(1.65, 1.75, 10.6, 8), flatMat(0xb6c1d1, { roughness: 0.64, metalness: 0.42 }), [0, 1.5, 0], [Math.PI / 2, 0, 0.16]);
      break;
    case 'tent':
      add(new THREE.BoxGeometry(3.1, 0.14, 2.8), flatMat(0x5c5864), [0, 1.3, 0.3], [0.76, 0, 0]);
      break;
    case 'cave_arch':
      add(new THREE.DodecahedronGeometry(3.5, 0), flatMat(0x4f556b), [0, 2.6, 0]);
      break;
    default:
      add(new THREE.BoxGeometry(1, 1, 1), flatMat(0x5a5f72), [0, 0.5, 0]);
  }
  return g;
}

const METAL_PART_REGEX = /(axe_blade|cooking_pot|brazier_bowl|lantern_frame|metal_trim|fuselage|dark_details)/i;
const GLOW_PART_REGEX = /(monster_eyes|cave_glow|campfire_embers|wreck_beacon|lantern|headlamp)/i;

export class ModelLibrary {
  constructor() {
    this.loader = new GLTFLoader();
    this.templates = new Map();
    this.sources = new Map();
  }

  async loadAll() {
    let loadedGlb = 0;
    let fallbackCount = 0;

    await Promise.all(
      MODEL_NAMES.map(async (name) => {
        try {
          const gltf = await this.loader.loadAsync(`/models/${name}.glb`);
          const root = gltf.scene || new THREE.Group();
          root.traverse((obj) => {
            if (!obj.isMesh) return;
            obj.castShadow = true;
            obj.receiveShadow = true;

            // Enforce crisp hard-faceted low-poly geometry (no smooth vertex normals)
            if (obj.geometry) {
              if (obj.geometry.index) {
                obj.geometry = obj.geometry.toNonIndexed();
              }
              obj.geometry.computeVertexNormals();
            }

            if (obj.material) {
              obj.material.flatShading = true;
              const partName = `${obj.name || ''} ${obj.material.name || ''}`;
              const isMetal = METAL_PART_REGEX.test(partName);
              const isGlow = GLOW_PART_REGEX.test(partName);

              if (!isMetal && !isGlow) {
                // Strictly matte finish for terrain props, wood, rocks, foliage, fabric
                obj.material.roughness = Math.max(0.86, Math.min(0.95, obj.material.roughness || 0.91));
                obj.material.metalness = 0.0;
              }

              // Selective HDR emissive boost for Bloom targets (fire embers, lanterns, monster eyes)
              if (partName.includes('monster_eyes') || partName.includes('cave_glow')) {
                obj.material.emissiveIntensity = 3.4;
              } else if (partName.includes('lantern') && !partName.includes('lantern_frame')) {
                obj.material.emissiveIntensity = 3.2;
                obj.material.castShadow = false;
                obj.castShadow = false;
              } else if (partName.includes('campfire_embers') || partName.includes('wreck_beacon')) {
                obj.material.emissiveIntensity = 2.6;
              } else if (partName.includes('headlamp')) {
                obj.material.emissiveIntensity = 2.4;
              }
              obj.material.needsUpdate = true;
            }
          });
          this.templates.set(name, root);
          this.sources.set(name, 'glb');
          loadedGlb++;
        } catch (err) {
          console.warn(`[Models] Fallback activated for ${name}.glb:`, err?.message || err);
          this.templates.set(name, buildProceduralFallback(name));
          this.sources.set(name, 'fallback');
          fallbackCount++;
        }
      })
    );

    return { loadedGlb, fallbackCount, total: MODEL_NAMES.length };
  }

  instantiate(name, options = {}) {
    const tpl = this.templates.get(name) || buildProceduralFallback(name);
    const clone = tpl.clone(true);

    if (options.ghost) {
      const ghostMat = new THREE.MeshBasicMaterial({
        color: 0x22c55e,
        transparent: true,
        opacity: 0.44,
        depthWrite: false,
      });
      clone.traverse((obj) => {
        if (!obj.isMesh) return;
        obj.castShadow = false;
        obj.receiveShadow = false;
        obj.material = ghostMat;
      });
      clone.userData.ghostMat = ghostMat;
      return clone;
    }

    if (options.tintColor || options.cloneMaterials) {
      const tint = options.tintColor ? new THREE.Color(options.tintColor) : null;
      clone.traverse((obj) => {
        if (!obj.isMesh || !obj.material) return;
        obj.material = obj.material.clone();
        if (tint && obj.name.includes('survivor_accent')) {
          obj.material.color.copy(tint);
        }
      });
    }

    return clone;
  }
}

/**
 * Builds the 3-layer Firewatch horizon vista surrounding the playable valley:
 *  1. Far jagged snow-capped alpine mountain range (sharp faceted crags with height-graduated mist
 *     so snowy sunlit peaks & cool indigo shadow faces read crisply above the valley haze)
 *  2. Midground misty conifer ridge silhouettes grounded on the visual valley rim (zero floating!)
 *  3. Soft drifting valley height-fog mist ribbons hovering over the lake & lower foothills
 */
export function buildBackgroundVista(scene) {
  const vistaGroup = new THREE.Group();
  vistaGroup.name = 'background_vista';
  const rng = createSeededRng(7741902);

  // 1. MONUMENTAL JAGGED SNOW-CAPPED ALPINE MOUNTAIN RANGE (r = 136..244)
  const segs = 112;
  const rings = [134, 158, 186, 214, 244];
  const ringCount = rings.length;
  const verts = [];

  const sampleMountainHeight = (angle, ringIdx) => {
    if (ringIdx === 0) return 1.5;
    if (ringIdx === ringCount - 1) return 2.0;

    // Sculpt iconic alpine peaks behind Northeast Lake (-0.65) and Northwest (-2.1),
    // with lower scenic mountain passes around -1.25 so peach horizon & coral clouds shine through!
    const massifNE = Math.exp(-Math.pow(Math.sin((angle + 0.52) * 0.5), 2) * 4.8);
    const massifNW = Math.exp(-Math.pow(Math.sin((angle + 2.15) * 0.5), 2) * 5.2);
    const massifSW = Math.exp(-Math.pow(Math.sin((angle - 2.35) * 0.5), 2) * 5.5);
    const massifSE = Math.exp(-Math.pow(Math.sin((angle - 0.85) * 0.5), 2) * 5.0);
    const passDip = 1.0 - 0.52 * Math.exp(-Math.pow(Math.sin((angle + 1.28) * 0.5), 2) * 14.0);
    const regionScale = (0.72 + massifNE * 0.92 + massifNW * 0.52 + massifSW * 0.48 + massifSE * 0.42) * passDip;

    // Sharp jagged alpine ridges (powered ridged-triangle waves -> crisp pointed peaks, never blobby!)
    const p1 = Math.pow(1.0 - Math.abs(Math.sin(angle * 5.0 + 0.35)), 1.75);
    const p2 = Math.pow(1.0 - Math.abs(Math.sin(angle * 11.0 - 0.9)), 1.65);
    const p3 = Math.pow(1.0 - Math.abs(Math.cos(angle * 19.0 + 1.7)), 1.5);
    const crag = p1 * 0.56 + p2 * 0.3 + p3 * 0.14;

    const ringProfile = ringIdx === 1 ? 0.34 : ringIdx === 2 ? 0.96 : 0.78;
    return (10.0 + crag * 50.0 * regionScale) * ringProfile;
  };

  for (let ri = 0; ri < ringCount; ri++) {
    const rBase = rings[ri];
    const row = [];
    for (let si = 0; si < segs; si++) {
      const a = (si / segs) * Math.PI * 2;
      const jitterR = ri === 0 || ri === ringCount - 1 ? 0 : Math.sin(si * 7.3 + ri * 2.9) * 5.5;
      const r = rBase + jitterR;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const y = sampleMountainHeight(a, ri);
      row.push(new THREE.Vector3(x, y, z));
    }
    verts.push(row);
  }

  const cRockDark = hexToLin(0x3b4870);
  const cRockLight = hexToLin(0x576794);
  const cSnow = hexToLin(0xe6edf9);
  const cSnowPeach = hexToLin(0xf7ddd0);

  const positions = [];
  const normals = [];
  const colors = [];

  const pushTri = (a, b, c) => {
    const ab = new THREE.Vector3().subVectors(b, a);
    const ac = new THREE.Vector3().subVectors(c, a);
    const n = new THREE.Vector3().crossVectors(ab, ac).normalize();
    // Ensure normal always points generally inward/upward toward valley center for crisp lighting
    const midX = (a.x + b.x + c.x) / 3;
    const midZ = (a.z + b.z + c.z) / 3;
    if (n.x * -midX + n.z * -midZ + n.y * 40 < 0) {
      n.negate();
    }

    const avgY = (a.y + b.y + c.y) / 3;
    const sunDot = Math.max(0, Math.min(1, n.x * 0.55 + n.y * 0.45 - n.z * 0.55));
    const facetTone = 0.91 + (Math.sin(a.x * 0.21 + c.z * 0.23) * 0.5 + 0.5) * 0.16;

    // Dramatic alpine snow ridges & peaks (snow clings along upper ridges and crest gullies!)
    const ridgeSnowLine = 26.5 - n.y * 8.5 + Math.sin(a.x * 0.055 + a.z * 0.045) * 4.0;
    const snowRaw = Math.max(0, Math.min(1, (avgY - ridgeSnowLine) / 6.5));
    const snowMask = snowRaw > 0.42 ? 0.94 : snowRaw * 1.65;
    const elevMix = Math.max(0, Math.min(1, (avgY - 6.0) / 26.0));

    let r = (cRockDark[0] + (cRockLight[0] - cRockDark[0]) * elevMix) * facetTone;
    let g = (cRockDark[1] + (cRockLight[1] - cRockDark[1]) * elevMix) * facetTone;
    let bl = (cRockDark[2] + (cRockLight[2] - cRockDark[2]) * elevMix) * facetTone;

    if (snowMask > 0.01) {
      const sr = cSnow[0] + (cSnowPeach[0] - cSnow[0]) * sunDot;
      const sg = cSnow[1] + (cSnowPeach[1] - cSnow[1]) * sunDot;
      const sb = cSnow[2] + (cSnowPeach[2] - cSnow[2]) * sunDot;
      r = r + (sr - r) * snowMask;
      g = g + (sg - g) * snowMask;
      bl = bl + (sb - bl) * snowMask;
    }

    for (const v of [a, b, c]) {
      positions.push(v.x, v.y, v.z);
      normals.push(n.x, n.y, n.z);
      colors.push(r, g, bl);
    }
  };

  for (let ri = 0; ri < ringCount - 1; ri++) {
    for (let si = 0; si < segs; si++) {
      const sNext = (si + 1) % segs;
      const v00 = verts[ri][si];
      const v01 = verts[ri][sNext];
      const v10 = verts[ri + 1][si];
      const v11 = verts[ri + 1][sNext];
      pushTri(v00, v10, v11);
      pushTri(v00, v11, v01);
    }
  }

  const mtnGeo = new THREE.BufferGeometry();
  mtnGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  mtnGeo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  mtnGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));

  // Custom flat-shaded alpine mountain shader with height-graduated blue-grey mist so bases dissolve
  // into valley fog (#5E7596) while jagged snow-capped upper ridges stand out razor-sharp!
  const mtnUniforms = {
    uSunDir: { value: new THREE.Vector3(0.62, 0.25, -0.74).normalize() },
    uSunColor: { value: new THREE.Color(0xff9b6a) },
    uAmbientSky: { value: new THREE.Color(0x6e7bb8) },
    uShadowTint: { value: new THREE.Color(0x3f4c7a) },
    uFogColor: { value: new THREE.Color(0x5e7596) },
    uFogStrength: { value: 0.56 },
    uLightScale: { value: 1.0 },
  };

  const mtnMat = new THREE.ShaderMaterial({
    uniforms: mtnUniforms,
    vertexShader: `
      attribute vec3 color;
      varying vec3 vColor;
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      void main() {
        vColor = color;
        vNormal = normalize(normal);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uAmbientSky;
      uniform vec3 uShadowTint;
      uniform vec3 uFogColor;
      uniform float uFogStrength;
      uniform float uLightScale;
      varying vec3 vColor;
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      void main() {
        vec3 N = normalize(vNormal);
        float ndl = max(0.0, dot(N, normalize(uSunDir)));
        // Crisp warm sunward facets contrasted against cool indigo-violet shaded mountain facets
        vec3 lit = vColor * (uShadowTint * 0.62 + uAmbientSky * (0.38 + N.y * 0.28) + uSunColor * ndl * 0.92) * uLightScale;

        // Height-graduated atmospheric perspective: dense mist in valleys, clear snow ridges above!
        float heightMist = 1.0 - smoothstep(4.0, 44.0, vWorldPos.y);
        float fogAmt = clamp(uFogStrength * (0.28 + heightMist * 0.92), 0.14, 0.88);
        vec3 col = mix(lit, uFogColor, fogAmt);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
    side: THREE.DoubleSide,
    fog: false,
  });

  const mtnMesh = new THREE.Mesh(mtnGeo, mtnMat);
  vistaGroup.add(mtnMesh);

  // 2. MIDGROUND MISTY PINE-RIDGE SILHOUETTES (320 conifers grounded cleanly on visual valley rim)
  const silParts = [
    new THREE.ConeGeometry(2.3, 5.0, 5),
    new THREE.ConeGeometry(1.7, 4.4, 5),
    new THREE.ConeGeometry(1.0, 3.6, 5),
  ];
  silParts[0].translate(0, 2.7, 0);
  silParts[1].translate(0, 5.2, 0);
  silParts[2].translate(0, 7.6, 0);
  const silGeo = mergeNonIndexedGeometries(silParts);
  const silMat = new THREE.MeshStandardMaterial({
    color: 0x263f38,
    roughness: 0.94,
    metalness: 0.0,
    flatShading: true,
  });

  const silCount = 320;
  const silMesh = new THREE.InstancedMesh(silGeo, silMat, silCount);
  const dummy = new THREE.Object3D();
  const sColor = new THREE.Color();
  let silIdx = 0;

  for (let i = 0; i < silCount; i++) {
    const a = (i / silCount) * Math.PI * 2 + (rng() - 0.5) * 0.025;
    const band = i % 2 === 0 ? 102 + rng() * 14 : 116 + rng() * 16;
    const x = Math.cos(a) * band;
    const z = Math.sin(a) * band;
    const y = getVisualTerrainHeight(x, z);
    if (y < WATER_LEVEL - 0.2) continue;

    // Grounded firmly into the visual foothill slope so ZERO trees ever float
    dummy.position.set(x, y - 0.7, z);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    const sc = 0.9 + rng() * 0.85;
    dummy.scale.set(sc, sc * (0.95 + rng() * 0.4), sc);
    dummy.updateMatrix();
    silMesh.setMatrixAt(silIdx, dummy.matrix);

    const shade = 0.85 + rng() * 0.25;
    sColor.setRGB(0.14 * shade, 0.25 * shade, 0.22 * shade);
    silMesh.setColorAt(silIdx, sColor);
    silIdx++;
  }
  silMesh.count = silIdx;
  silMesh.instanceMatrix.needsUpdate = true;
  if (silMesh.instanceColor) silMesh.instanceColor.needsUpdate = true;
  vistaGroup.add(silMesh);

  // 3. LOW-LYING VALLEY HEIGHT-FOG MIST RIBBONS (subtle blue-grey haze hugging lake & foothills)
  const mistMaterials = [];
  const mistGeo = new THREE.PlaneGeometry(1, 1);

  const makeMistMat = (opacity, speed, phase) => {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(0x6982a6) },
        uOpacity: { value: opacity },
        uTime: { value: 0 },
        uSpeed: { value: speed },
        uPhase: { value: phase },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        uniform float uOpacity;
        uniform float uTime;
        uniform float uSpeed;
        uniform float uPhase;
        varying vec2 vUv;
        void main() {
          vec2 d = vUv * 2.0 - 1.0;
          float radial = smoothstep(1.0, 0.15, length(d));
          float wisp = 0.72 + 0.28 * sin(vUv.x * 6.283 + uTime * uSpeed + uPhase) * cos(vUv.y * 4.5 - uTime * uSpeed * 0.6);
          float alpha = radial * radial * wisp * uOpacity;
          if (alpha < 0.004) discard;
          gl_FragColor = vec4(uColor, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });
    mistMaterials.push(mat);
    return mat;
  };

  // Horizontal valley mist pools resting gently over the lake and outer forest hollows
  const mistPatches = [
    { x: 34, y: 0.55, z: -34, sx: 58, sz: 46, op: 0.2 },
    { x: 58, y: 3.4, z: -58, sx: 95, sz: 58, op: 0.24 },
    { x: -12, y: 4.5, z: -84, sx: 110, sz: 62, op: 0.22 },
    { x: -74, y: 5.5, z: -50, sx: 105, sz: 62, op: 0.22 },
    { x: -86, y: 4.2, z: 24, sx: 98, sz: 64, op: 0.2 },
    { x: 88, y: 4.0, z: 8, sx: 98, sz: 62, op: 0.2 },
    { x: 18, y: 4.5, z: 86, sx: 112, sz: 64, op: 0.2 },
  ];

  mistPatches.forEach((p, idx) => {
    const m = new THREE.Mesh(mistGeo, makeMistMat(p.op, 0.12 + idx * 0.015, idx * 1.3));
    m.rotation.x = -Math.PI / 2;
    m.position.set(p.x, p.y, p.z);
    m.scale.set(p.sx, p.sz, 1);
    vistaGroup.add(m);
  });

  // Soft vertical mountain-foothill haze veil around the outer valley perimeter (r = 128)
  const veilGeo = new THREE.CylinderGeometry(128, 128, 22, 48, 1, true);
  const veilMat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(0x637c9e) },
      uOpacity: { value: 0.3 },
      uTime: { value: 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uOpacity;
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        float vertFade = smoothstep(0.0, 0.22, vUv.y) * smoothstep(1.0, 0.24, vUv.y);
        float wave = 0.8 + 0.2 * sin(vUv.x * 25.13 + uTime * 0.08);
        float alpha = vertFade * wave * uOpacity;
        if (alpha < 0.004) discard;
        gl_FragColor = vec4(uColor, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.BackSide,
    fog: false,
  });
  const veilMesh = new THREE.Mesh(veilGeo, veilMat);
  veilMesh.position.y = 10.0;
  vistaGroup.add(veilMesh);
  mistMaterials.push(veilMat);

  scene.add(vistaGroup);
  return { group: vistaGroup, mistMaterials, mtnUniforms };
}

/**
 * Builds crisp sharp triangular multi-blade grass tuft geometry (5 angled blades)
 * with upward-blended matte normals so blades catch cool sky & warm firelight
 * cleanly on BOTH sides without crushing to pitch black.
 */
function buildTriangularGrassTuftGeo() {
  const blades = [
    { rotY: 0.0, lean: 0.24, w: 0.11, h: 0.64, ox: 0.0, oz: 0.0 },
    { rotY: 1.25, lean: 0.32, w: 0.1, h: 0.54, ox: 0.08, oz: 0.05 },
    { rotY: 2.55, lean: 0.28, w: 0.1, h: 0.58, ox: -0.09, oz: 0.06 },
    { rotY: 3.85, lean: 0.34, w: 0.095, h: 0.48, ox: -0.06, oz: -0.09 },
    { rotY: 5.1, lean: 0.26, w: 0.105, h: 0.56, ox: 0.09, oz: -0.07 },
  ];

  const pos = [];
  const norm = [];
  for (const b of blades) {
    const c = Math.cos(b.rotY);
    const s = Math.sin(b.rotY);
    const lx = -b.w * c + b.ox;
    const lz = -b.w * s + b.oz;
    const rx = b.w * c + b.ox;
    const rz = b.w * s + b.oz;
    const nx = -s;
    const nz = c;
    const tx = b.ox + nx * b.h * b.lean;
    const ty = b.h;
    const tz = b.oz + nz * b.h * b.lean;

    pos.push(lx, 0, lz, rx, 0, rz, tx, ty, tz);

    // Upward-biased faceted normal so both faces catch cool violet skylight + warm firelight evenly
    const vN = new THREE.Vector3(nx * 0.42, 0.9, nz * 0.42).normalize();
    norm.push(vN.x, vN.y, vN.z, vN.x, vN.y, vN.z, vN.x, vN.y, vN.z);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  return geo;
}

/**
 * Builds GPU-instanced flat-shaded stylized ground cover:
 *  - 2,600 sharp triangular multi-blade grass tufts (hugging trails & boulder rims)
 *  - 520 angular low-poly forest ferns
 *  - 140 tasteful vivid orange-red foreground berry/blossom accents (#E04819 / #F26029)
 *  - 220 angular slate-grey path & shoreline boulder accents (#5A5F72)
 *  - 90 matte fallen woodland logs
 */
export function buildInstancedForestFlora(scene) {
  const rng = createSeededRng(20261203);
  const floraGroup = new THREE.Group();
  floraGroup.name = 'instanced_flora';
  const dummy = new THREE.Object3D();

  const isClearOfLandmarks = (x, z, pad = 0) => {
    for (const lm of LANDMARKS) {
      const d = Math.hypot(x - lm.x, z - lm.z);
      if (d < lm.clearRadius * 0.62 + pad) return false;
    }
    return true;
  };

  // 1. 2,600 SHARP TRIANGULAR MULTI-BLADE GRASS TUFTS
  const grassGeo = buildTriangularGrassTuftGeo();
  const grassMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.92,
    metalness: 0.0,
    flatShading: false, // Preserves our custom upward-biased faceted normals so backfaces never turn black!
    side: THREE.DoubleSide,
  });
  const grassCount = 2600;
  const grassMesh = new THREE.InstancedMesh(grassGeo, grassMat, grassCount);
  grassMesh.receiveShadow = true;

  const gColor = new THREE.Color();
  const cGrassA = new THREE.Color(0x2c4a35);
  const cGrassB = new THREE.Color(0x415f3b);
  const cGrassWarm = new THREE.Color(0x55693d);

  let placed = 0;
  for (let attempt = 0; attempt < grassCount * 4 && placed < grassCount; attempt++) {
    const a = rng() * Math.PI * 2;
    const dist = attempt < 650 ? 3.5 + rng() * 28 : 4 + Math.sqrt(rng()) * (WORLD_RADIUS - 6);
    const x = Math.cos(a) * dist;
    const z = Math.sin(a) * dist;
    if (isWater(x, z)) continue;

    const tDist = getTrailDistance(x, z);
    if (tDist < 1.55) continue;
    if (Math.hypot(x - 6.4, z - 4.6) < 3.6) continue;

    const y = getTerrainHeight(x, z);
    if (y < WATER_LEVEL + 0.18 || y > 9.5) continue;
    if (getTerrainSlope(x, z) > 0.34) continue;

    const onTrailEdge = tDist >= 1.55 && tDist <= 4.0;

    dummy.position.set(x, y - 0.04, z);
    dummy.rotation.set((rng() - 0.5) * 0.16, rng() * Math.PI * 2, (rng() - 0.5) * 0.16);
    const sx = (onTrailEdge ? 0.92 : 0.72) + rng() * 0.9;
    const sy = (onTrailEdge ? 0.86 : 0.65) + rng() * 1.0;
    dummy.scale.set(sx, sy, sx);
    dummy.updateMatrix();
    grassMesh.setMatrixAt(placed, dummy.matrix);

    const mix = rng();
    gColor.copy(cGrassA).lerp(mix > 0.78 ? cGrassWarm : cGrassB, mix);
    grassMesh.setColorAt(placed, gColor);
    placed++;
  }
  grassMesh.count = placed;
  grassMesh.instanceMatrix.needsUpdate = true;
  if (grassMesh.instanceColor) grassMesh.instanceColor.needsUpdate = true;
  floraGroup.add(grassMesh);

  // 2. 520 ANGULAR LOW-POLY FOREST FERNS
  const fernGeo = new THREE.DodecahedronGeometry(0.56, 0).toNonIndexed();
  fernGeo.scale(1.52, 0.38, 1.52);
  fernGeo.translate(0, 0.19, 0);
  fernGeo.computeVertexNormals();
  const fernMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.92,
    metalness: 0.0,
    flatShading: true,
  });
  const fernCount = 520;
  const fernMesh = new THREE.InstancedMesh(fernGeo, fernMat, fernCount);
  fernMesh.receiveShadow = true;

  const cFernA = new THREE.Color(0x264133);
  const cFernB = new THREE.Color(0x39563a);
  let fernsPlaced = 0;
  for (let attempt = 0; attempt < fernCount * 3 && fernsPlaced < fernCount; attempt++) {
    const a = rng() * Math.PI * 2;
    const dist = 9 + Math.sqrt(rng()) * (WORLD_RADIUS - 12);
    const x = Math.cos(a) * dist;
    const z = Math.sin(a) * dist;
    if (isWater(x, z) || !isClearOfLandmarks(x, z, -1.5)) continue;
    if (getTrailDistance(x, z) < 2.2) continue;
    const y = getTerrainHeight(x, z);
    if (y < WATER_LEVEL + 0.18 || y > 6.5) continue;
    if (getTerrainSlope(x, z) > 0.28) continue;

    dummy.position.set(x, y - 0.03, z);
    dummy.rotation.set((rng() - 0.5) * 0.14, rng() * Math.PI * 2, (rng() - 0.5) * 0.14);
    const s = 0.72 + rng() * 0.9;
    dummy.scale.set(s, s * (0.8 + rng() * 0.45), s);
    dummy.updateMatrix();
    fernMesh.setMatrixAt(fernsPlaced, dummy.matrix);

    gColor.copy(cFernA).lerp(cFernB, rng());
    fernMesh.setColorAt(fernsPlaced, gColor);
    fernsPlaced++;
  }
  fernMesh.count = fernsPlaced;
  fernMesh.instanceMatrix.needsUpdate = true;
  if (fernMesh.instanceColor) fernMesh.instanceColor.needsUpdate = true;
  floraGroup.add(fernMesh);

  // 3. 140 TASTEFUL FOREGROUND ORANGE-RED BERRY & BLOSSOM ACCENTS (#E04819 / #F26029)
  const stemParts = [
    new THREE.ConeGeometry(0.032, 0.46, 4),
    new THREE.ConeGeometry(0.028, 0.38, 4),
    new THREE.ConeGeometry(0.028, 0.42, 4),
  ];
  stemParts[0].translate(0, 0.22, 0);
  stemParts[1].rotateZ(0.28);
  stemParts[1].translate(-0.09, 0.18, 0.05);
  stemParts[2].rotateZ(-0.24);
  stemParts[2].translate(0.1, 0.2, -0.05);
  const stemGeo = mergeNonIndexedGeometries(stemParts);
  const stemMat = flatMat(0x284231, { roughness: 0.92, metalness: 0.0 });

  const blossomParts = [
    new THREE.IcosahedronGeometry(0.068, 0),
    new THREE.IcosahedronGeometry(0.056, 0),
    new THREE.IcosahedronGeometry(0.06, 0),
    new THREE.IcosahedronGeometry(0.05, 0),
  ];
  blossomParts[0].translate(0.0, 0.44, 0.0);
  blossomParts[1].translate(-0.14, 0.35, 0.06);
  blossomParts[2].translate(0.14, 0.39, -0.05);
  blossomParts[3].translate(0.04, 0.31, 0.1);
  const blossomGeo = mergeNonIndexedGeometries(blossomParts);
  const blossomMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.86,
    metalness: 0.0,
    flatShading: true,
  });

  const accentCount = 140;
  const stemMesh = new THREE.InstancedMesh(stemGeo, stemMat, accentCount);
  const blossomMesh = new THREE.InstancedMesh(blossomGeo, blossomMat, accentCount);

  const cBerryA = new THREE.Color(0xe04819);
  const cBerryB = new THREE.Color(0xf4682b);
  let accentsPlaced = 0;

  for (let attempt = 0; attempt < accentCount * 10 && accentsPlaced < accentCount; attempt++) {
    const a = rng() * Math.PI * 2;
    const dist = attempt < 300 ? 5.2 + rng() * 34 : 6 + Math.sqrt(rng()) * (WORLD_RADIUS - 10);
    const x = Math.cos(a) * dist;
    const z = Math.sin(a) * dist;
    if (isWater(x, z)) continue;

    const tDist = getTrailDistance(x, z);
    const fireDist = Math.hypot(x - 6.4, z - 4.6);
    if (tDist < 1.85 || fireDist < 5.0) continue;

    // Place selectively right along trail edges & rocky clearings as small vivid accents
    const nearEdge = (tDist >= 1.85 && tDist <= 4.1) || (fireDist >= 5.2 && fireDist <= 11.5);
    if (!nearEdge && rng() > 0.18) continue;

    const y = getTerrainHeight(x, z);
    if (y < WATER_LEVEL + 0.2 || y > 7.5 || getTerrainSlope(x, z) > 0.3) continue;

    dummy.position.set(x, y - 0.02, z);
    dummy.rotation.set((rng() - 0.5) * 0.14, rng() * Math.PI * 2, (rng() - 0.5) * 0.14);
    const sc = 0.58 + rng() * 0.42;
    dummy.scale.set(sc, sc * (0.85 + rng() * 0.3), sc);
    dummy.updateMatrix();
    stemMesh.setMatrixAt(accentsPlaced, dummy.matrix);
    blossomMesh.setMatrixAt(accentsPlaced, dummy.matrix);

    gColor.copy(cBerryA).lerp(cBerryB, rng());
    blossomMesh.setColorAt(accentsPlaced, gColor);
    accentsPlaced++;
  }
  stemMesh.count = accentsPlaced;
  blossomMesh.count = accentsPlaced;
  stemMesh.instanceMatrix.needsUpdate = true;
  blossomMesh.instanceMatrix.needsUpdate = true;
  if (blossomMesh.instanceColor) blossomMesh.instanceColor.needsUpdate = true;
  floraGroup.add(stemMesh);
  floraGroup.add(blossomMesh);

  // 4. 90 MATTE FALLEN WOODLAND LOGS
  const logGeo = new THREE.CylinderGeometry(0.21, 0.27, 3.5, 6).toNonIndexed();
  logGeo.rotateZ(Math.PI / 2);
  logGeo.translate(0, 0.15, 0);
  logGeo.computeVertexNormals();
  const logMat = flatMat(0x523929, { roughness: 0.94, metalness: 0.0 });
  const logCount = 90;
  const logMesh = new THREE.InstancedMesh(logGeo, logMat, logCount);
  logMesh.castShadow = true;
  logMesh.receiveShadow = true;

  let logsPlaced = 0;
  for (let attempt = 0; attempt < logCount * 4 && logsPlaced < logCount; attempt++) {
    const a = rng() * Math.PI * 2;
    const dist = 14 + Math.sqrt(rng()) * (WORLD_RADIUS - 18);
    const x = Math.cos(a) * dist;
    const z = Math.sin(a) * dist;
    if (isWater(x, z) || !isClearOfLandmarks(x, z, 2) || getTrailDistance(x, z) < 2.8) continue;
    const y = getTerrainHeight(x, z);
    if (y < WATER_LEVEL + 0.35 || getTerrainSlope(x, z) > 0.22) continue;

    dummy.position.set(x, y, z);
    dummy.rotation.set((rng() - 0.5) * 0.1, rng() * Math.PI * 2, (rng() - 0.5) * 0.12);
    const s = 0.75 + rng() * 0.72;
    dummy.scale.set(s, s, s);
    dummy.updateMatrix();
    logMesh.setMatrixAt(logsPlaced, dummy.matrix);
    logsPlaced++;
  }
  logMesh.count = logsPlaced;
  logMesh.instanceMatrix.needsUpdate = true;
  floraGroup.add(logMesh);

  // 5. 220 ANGULAR SLATE-GREY TRAIL & SHORE ROCKS (#5A5F72)
  const pebbleGeo = new THREE.DodecahedronGeometry(0.48, 0).toNonIndexed();
  pebbleGeo.scale(1.28, 0.62, 1.06);
  pebbleGeo.computeVertexNormals();
  const pebbleMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.92,
    metalness: 0.0,
    flatShading: true,
  });
  const pebbleCount = 220;
  const pebbleMesh = new THREE.InstancedMesh(pebbleGeo, pebbleMat, pebbleCount);
  pebbleMesh.castShadow = true;
  pebbleMesh.receiveShadow = true;

  const cRockA = new THREE.Color(0x505569);
  const cRockB = new THREE.Color(0x646a7f);
  let pebPlaced = 0;
  for (let attempt = 0; attempt < pebbleCount * 6 && pebPlaced < pebbleCount; attempt++) {
    const a = rng() * Math.PI * 2;
    const dist = 5 + Math.sqrt(rng()) * (WORLD_RADIUS - 8);
    const x = Math.cos(a) * dist;
    const z = Math.sin(a) * dist;
    const tDist = getTrailDistance(x, z);
    if (tDist < 1.75 || Math.hypot(x - 6.4, z - 4.6) < 3.8) continue;

    const y = getTerrainHeight(x, z);
    const nearShore = y > WATER_LEVEL - 0.25 && y < WATER_LEVEL + 1.25;
    const nearTrail = tDist >= 1.75 && tDist <= 5.0;
    const onRidge = y > 3.2;
    if (!nearShore && !nearTrail && !onRidge && rng() > 0.2) continue;

    dummy.position.set(x, y + 0.04, z);
    dummy.rotation.set(rng() * 0.45, rng() * Math.PI * 2, rng() * 0.45);
    const s = 0.55 + rng() * 1.25;
    dummy.scale.set(s, s * (0.75 + rng() * 0.4), s);
    dummy.updateMatrix();
    pebbleMesh.setMatrixAt(pebPlaced, dummy.matrix);

    gColor.copy(cRockA).lerp(cRockB, rng());
    pebbleMesh.setColorAt(pebPlaced, gColor);
    pebPlaced++;
  }
  pebbleMesh.count = pebPlaced;
  pebbleMesh.instanceMatrix.needsUpdate = true;
  if (pebbleMesh.instanceColor) pebbleMesh.instanceColor.needsUpdate = true;
  floraGroup.add(pebbleMesh);

  scene.add(floraGroup);
  return floraGroup;
}

/**
 * First-Person Viewmodel Rig supporting all 4 hotbar weapons with flat-shaded matte wood
 * and select metal blade highlights + 3-layer animated low-poly torch flames.
 */
export function createFirstPersonWeaponRig() {
  const rig = new THREE.Group();
  rig.name = 'fp_weapon_rig';

  const makeMesh = (geo, mat) => {
    const flatGeo = geo.index ? geo.toNonIndexed() : geo;
    flatGeo.computeVertexNormals();
    return new THREE.Mesh(flatGeo, mat);
  };

  // 1. SURVIVAL AXE (Right Hand)
  const axeGroup = new THREE.Group();
  const axeHaft = makeMesh(
    new THREE.CylinderGeometry(0.022, 0.028, 0.65, 6),
    flatMat(0x735037, { roughness: 0.92, metalness: 0.0 })
  );
  axeHaft.position.set(0, 0.14, 0);
  axeGroup.add(axeHaft);
  const axeGrip = makeMesh(
    new THREE.CylinderGeometry(0.029, 0.031, 0.18, 6),
    flatMat(0x362a24, { roughness: 0.95, metalness: 0.0 })
  );
  axeGrip.position.set(0, -0.09, 0);
  axeGroup.add(axeGrip);
  // Metal prop exception: steel axe blade
  const axeHead = makeMesh(
    new THREE.BoxGeometry(0.045, 0.16, 0.2),
    flatMat(0x8894a6, { roughness: 0.36, metalness: 0.82 })
  );
  axeHead.position.set(0, 0.4, -0.06);
  axeGroup.add(axeHead);
  const axeEdge = makeMesh(
    new THREE.ConeGeometry(0.085, 0.15, 4),
    flatMat(0xc3cedc, { roughness: 0.28, metalness: 0.86 })
  );
  axeEdge.rotation.set(-Math.PI / 2, Math.PI / 4, 0);
  axeEdge.scale.set(0.35, 1.0, 1.0);
  axeEdge.position.set(0, 0.4, -0.18);
  axeGroup.add(axeEdge);
  rig.add(axeGroup);

  // 2. CRAFTED WOODEN SPEAR (Right Hand)
  const spearGroup = new THREE.Group();
  const spearShaft = makeMesh(
    new THREE.CylinderGeometry(0.018, 0.022, 1.35, 6),
    flatMat(0x735037, { roughness: 0.92, metalness: 0.0 })
  );
  spearShaft.rotation.x = -Math.PI / 2;
  spearShaft.position.set(0, 0, -0.2);
  spearGroup.add(spearShaft);
  const spearBinding = makeMesh(
    new THREE.CylinderGeometry(0.026, 0.026, 0.14, 6),
    flatMat(0x362a24, { roughness: 0.95, metalness: 0.0 })
  );
  spearBinding.rotation.x = -Math.PI / 2;
  spearBinding.position.set(0, 0, -0.78);
  spearGroup.add(spearBinding);
  const spearTip = makeMesh(
    new THREE.ConeGeometry(0.045, 0.26, 4),
    flatMat(0xb6c2d0, { roughness: 0.32, metalness: 0.8 })
  );
  spearTip.rotation.x = -Math.PI / 2;
  spearTip.position.set(0, 0, -0.98);
  spearGroup.add(spearTip);
  spearGroup.visible = false;
  rig.add(spearGroup);

  // 3. HUNTING BOW (Aim Stance + Drawable Arrow)
  const bowGroup = new THREE.Group();
  const upperLimb = makeMesh(
    new THREE.CylinderGeometry(0.015, 0.022, 0.48, 6),
    flatMat(0x755036, { roughness: 0.91, metalness: 0.0 })
  );
  upperLimb.position.set(0, 0.22, -0.05);
  upperLimb.rotation.x = 0.28;
  bowGroup.add(upperLimb);
  const lowerLimb = makeMesh(
    new THREE.CylinderGeometry(0.022, 0.015, 0.48, 6),
    flatMat(0x755036, { roughness: 0.91, metalness: 0.0 })
  );
  lowerLimb.position.set(0, -0.22, -0.05);
  lowerLimb.rotation.x = -0.28;
  bowGroup.add(lowerLimb);
  const bowGrip = makeMesh(
    new THREE.CylinderGeometry(0.024, 0.024, 0.14, 6),
    flatMat(0x382a23, { roughness: 0.95, metalness: 0.0 })
  );
  bowGroup.add(bowGrip);

  const bowString = new THREE.Mesh(
    new THREE.CylinderGeometry(0.004, 0.004, 0.84, 4),
    new THREE.MeshBasicMaterial({ color: 0xded6c5 })
  );
  bowString.position.set(0, 0, 0.09);
  bowGroup.add(bowString);

  const arrowGroup = new THREE.Group();
  const arrowShaft = makeMesh(
    new THREE.CylinderGeometry(0.008, 0.008, 0.65, 5),
    flatMat(0x8c6547, { roughness: 0.91, metalness: 0.0 })
  );
  arrowShaft.rotation.x = -Math.PI / 2;
  arrowShaft.position.set(0, 0, -0.22);
  arrowGroup.add(arrowShaft);
  const arrowHead = makeMesh(
    new THREE.ConeGeometry(0.022, 0.09, 4),
    flatMat(0xbcc7d4, { metalness: 0.82, roughness: 0.3 })
  );
  arrowHead.rotation.x = -Math.PI / 2;
  arrowHead.position.set(0, 0, -0.56);
  arrowGroup.add(arrowHead);
  const arrowFletch = makeMesh(
    new THREE.BoxGeometry(0.045, 0.01, 0.1),
    flatMat(0xe04819, { roughness: 0.88, metalness: 0.0 })
  );
  arrowFletch.position.set(0, 0, 0.06);
  arrowGroup.add(arrowFletch);
  bowGroup.add(arrowGroup);
  bowGroup.visible = false;
  rig.add(bowGroup);

  // 4. SURVIVAL TORCH with 3-Layer Low-Poly Flame (#FFF2A6 / #FF881E / #E04819)
  const torchGroup = new THREE.Group();
  const stick = makeMesh(
    new THREE.CylinderGeometry(0.022, 0.026, 0.56, 6),
    flatMat(0x5c3e2b, { roughness: 0.94, metalness: 0.0 })
  );
  stick.position.set(0, 0.12, 0);
  torchGroup.add(stick);
  const clothWrap = makeMesh(
    new THREE.CylinderGeometry(0.048, 0.038, 0.15, 6),
    flatMat(0x3f302a, { roughness: 0.95, metalness: 0.0 })
  );
  clothWrap.position.set(0, 0.38, 0);
  torchGroup.add(clothWrap);

  const torchFire = createLayeredLowPolyFire(0.24);
  torchFire.position.set(0, 0.42, 0);
  torchGroup.add(torchFire);
  torchGroup.visible = false;
  rig.add(torchGroup);

  return {
    rig,
    axeGroup,
    spearGroup,
    bowGroup,
    arrowGroup,
    bowString,
    torchGroup,
    torchFire,
  };
}
