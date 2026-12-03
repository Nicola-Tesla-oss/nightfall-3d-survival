import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { LANDMARKS, MODEL_NAMES, WATER_LEVEL, WORLD_RADIUS } from '/shared/constants.js';
import { getTerrainHeight, getTerrainSlope, isWater } from '/shared/terrain.js';

function flatMat(color, opts = {}) {
  return new THREE.MeshStandardMaterial({
    color,
    roughness: opts.roughness ?? 0.86,
    metalness: opts.metalness ?? 0.05,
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

function buildProceduralFallback(name) {
  const g = new THREE.Group();
  g.name = `${name}_fallback`;

  const add = (geo, mat, pos = [0, 0, 0], rot = [0, 0, 0], partName = '') => {
    const m = new THREE.Mesh(geo, mat);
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
      add(new THREE.CylinderGeometry(0.16, 0.34, 3.8, 6), flatMat(0x4b3322), [0, 1.8, 0]);
      add(new THREE.ConeGeometry(2.1, 2.5, 7), flatMat(0x193f25), [0, 3.0, 0]);
      add(new THREE.ConeGeometry(1.6, 2.3, 7), flatMat(0x235432), [0, 4.6, 0]);
      add(new THREE.ConeGeometry(1.0, 2.0, 7), flatMat(0x2e6b3e), [0, 6.2, 0]);
      break;
    case 'rock':
      add(new THREE.DodecahedronGeometry(1.05, 0), flatMat(0x676d72), [0, 0.55, 0]);
      break;
    case 'bush':
      add(new THREE.DodecahedronGeometry(0.62, 0), flatMat(0x2a5c2c), [0, 0.45, 0]);
      add(new THREE.IcosahedronGeometry(0.1, 0), flatMat(0xd92b32, { emissive: 0x3a0808 }), [0.35, 0.65, 0.35]);
      break;
    case 'survivor':
      add(new THREE.BoxGeometry(0.45, 0.7, 0.25), flatMat(0x394450), [0, 0.38, 0]);
      add(new THREE.BoxGeometry(0.54, 0.62, 0.3), flatMat(0xe6e8eb), [0, 1.07, 0], [0, 0, 0], 'survivor_accent');
      add(new THREE.BoxGeometry(0.32, 0.34, 0.32), flatMat(0xdcb08e), [0, 1.56, -0.02]);
      break;
    case 'stalker':
      add(new THREE.BoxGeometry(0.38, 0.62, 0.26), flatMat(0x3b393c), [0, 0.95, -0.2], [0.65, 0, 0]);
      add(new THREE.IcosahedronGeometry(0.05, 0), flatMat(0xffd233, { emissive: 0xffaa00, emissiveIntensity: 2.5 }), [-0.08, 1.32, -0.65], [0, 0, 0], 'monster_eyes');
      add(new THREE.IcosahedronGeometry(0.05, 0), flatMat(0xffd233, { emissive: 0xffaa00, emissiveIntensity: 2.5 }), [0.08, 1.32, -0.65], [0, 0, 0], 'monster_eyes');
      break;
    case 'brute':
      add(new THREE.DodecahedronGeometry(0.75, 0), flatMat(0x8f7e75), [0, 1.2, 0]);
      add(new THREE.IcosahedronGeometry(0.08, 0), flatMat(0xff6b14, { emissive: 0xff3b00, emissiveIntensity: 2.6 }), [-0.12, 1.68, -0.7], [0, 0, 0], 'monster_eyes');
      add(new THREE.IcosahedronGeometry(0.08, 0), flatMat(0xff6b14, { emissive: 0xff3b00, emissiveIntensity: 2.6 }), [0.12, 1.68, -0.7], [0, 0, 0], 'monster_eyes');
      break;
    case 'cannibal':
      add(new THREE.BoxGeometry(0.46, 0.72, 0.28), flatMat(0x7d756d), [0, 1.12, -0.1], [0.28, 0, 0]);
      add(new THREE.IcosahedronGeometry(0.05, 0), flatMat(0xff451f, { emissive: 0xff220a, emissiveIntensity: 2.5 }), [-0.08, 1.63, -0.48], [0, 0, 0], 'monster_eyes');
      add(new THREE.IcosahedronGeometry(0.05, 0), flatMat(0xff451f, { emissive: 0xff220a, emissiveIntensity: 2.5 }), [0.08, 1.63, -0.48], [0, 0, 0], 'monster_eyes');
      break;
    case 'gate':
      add(new THREE.CylinderGeometry(0.22, 0.24, 3.0, 6), flatMat(0x523721), [-1.4, 1.5, 0]);
      add(new THREE.CylinderGeometry(0.22, 0.24, 3.0, 6), flatMat(0x523721), [1.4, 1.5, 0]);
      add(new THREE.BoxGeometry(2.4, 2.2, 0.16), flatMat(0x7a5534), [0, 1.15, 0], [0, 0, 0], 'gate_door');
      break;
    case 'watchtower':
      add(new THREE.BoxGeometry(3.8, 0.26, 3.8), flatMat(0x765233), [0, 3.74, 0]);
      add(new THREE.ConeGeometry(3.0, 1.6, 4), flatMat(0x3b281b), [0, 6.7, 0], [0, Math.PI / 4, 0]);
      break;
    case 'spike_trap':
      add(new THREE.BoxGeometry(2.0, 0.14, 1.6), flatMat(0x4b3320), [0, 0.08, 0]);
      add(new THREE.ConeGeometry(0.14, 0.85, 5), flatMat(0x87613e), [0, 0.45, 0]);
      break;
    case 'torch_stand':
      add(new THREE.CylinderGeometry(0.09, 0.12, 2.55, 6), flatMat(0x543822), [0, 1.25, 0]);
      add(new THREE.DodecahedronGeometry(0.24, 0), flatMat(0xff8c1a, { emissive: 0xff4b08 }), [0, 2.7, 0]);
      break;
    case 'campfire':
      add(new THREE.ConeGeometry(0.45, 0.65, 6), flatMat(0x472d1d), [0, 0.32, 0]);
      add(new THREE.ConeGeometry(0.26, 0.5, 6), flatMat(0xff8c1a, { emissive: 0xff4b08 }), [0, 0.42, 0]);
      break;
    case 'barricade':
      add(new THREE.BoxGeometry(2.8, 2.2, 0.35), flatMat(0x6b4a2e), [0, 1.1, 0]);
      break;
    case 'cabin':
      add(new THREE.BoxGeometry(4.2, 2.3, 3.8), flatMat(0x6f4b2e), [0, 1.15, 0]);
      break;
    case 'crate':
      add(new THREE.BoxGeometry(1.06, 0.78, 0.84), flatMat(0xc98224), [0, 0.39, 0]);
      break;
    case 'plane_wreck':
      add(new THREE.CylinderGeometry(1.65, 1.75, 10.6, 10), flatMat(0xc9d1d8), [0, 1.5, 0], [Math.PI / 2, 0, 0.16]);
      break;
    case 'tent':
      add(new THREE.ConeGeometry(1.6, 1.9, 4), flatMat(0x8f7d58), [0, 0.95, 0]);
      break;
    case 'cave_arch':
      add(new THREE.DodecahedronGeometry(3.5, 0), flatMat(0x454a4f), [0, 2.6, 0]);
      break;
    default:
      add(new THREE.BoxGeometry(1, 1, 1), flatMat(0x888888), [0, 0.5, 0]);
  }
  return g;
}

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
            if (obj.isMesh) {
              obj.castShadow = true;
              obj.receiveShadow = true;
              if (obj.material) {
                if (obj.name.includes('monster_eyes') || obj.name.includes('cave_glow')) {
                  obj.material.emissiveIntensity = 3.0;
                } else if (
                  obj.name.includes('campfire_embers') ||
                  obj.name.includes('wreck_beacon') ||
                  obj.name.includes('lantern')
                ) {
                  obj.material.emissiveIntensity = 2.1;
                }
              }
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
 * Builds GPU-instanced lush ground cover (1,400 grass tufts, 380 forest ferns,
 * 130 mossy fallen logs & shoreline pebbles) so the forest floor feels rich & dense
 * at 60 FPS with minimal draw calls.
 */
export function buildInstancedForestFlora(scene) {
  const rng = createSeededRng(20261203);
  const floraGroup = new THREE.Group();
  floraGroup.name = 'instanced_flora';
  const dummy = new THREE.Object3D();

  const isClearOfLandmarks = (x, z, pad = 0) => {
    for (const lm of LANDMARKS) {
      const d = Math.hypot(x - lm.x, z - lm.z);
      if (d < (lm.clearRadius * 0.65) + pad) return false;
    }
    return true;
  };

  // 1. 2,200 Crossed Multi-Blade Forest Grass Tufts
  const grassGeo = new THREE.ConeGeometry(0.32, 0.72, 4);
  grassGeo.translate(0, 0.32, 0);
  const grassMat = new THREE.MeshStandardMaterial({
    color: 0x3b6c30,
    roughness: 0.92,
    flatShading: true,
  });
  const grassCount = 2200;
  const grassMesh = new THREE.InstancedMesh(grassGeo, grassMat, grassCount);
  grassMesh.receiveShadow = true;

  const gColor = new THREE.Color();
  let placed = 0;
  for (let attempt = 0; attempt < grassCount * 3 && placed < grassCount; attempt++) {
    const a = rng() * Math.PI * 2;
    const dist = 4 + Math.sqrt(rng()) * (WORLD_RADIUS - 6);
    const x = Math.cos(a) * dist;
    const z = Math.sin(a) * dist;
    if (isWater(x, z)) continue;
    const y = getTerrainHeight(x, z);
    if (y < WATER_LEVEL + 0.2 || y > 9.5) continue;
    if (getTerrainSlope(x, z) > 0.31) continue;

    dummy.position.set(x, y - 0.04, z);
    dummy.rotation.set((rng() - 0.5) * 0.2, rng() * Math.PI * 2, (rng() - 0.5) * 0.2);
    const sx = 0.75 + rng() * 1.15;
    const sy = 0.65 + rng() * 1.3;
    dummy.scale.set(sx, sy, sx);
    dummy.updateMatrix();
    grassMesh.setMatrixAt(placed, dummy.matrix);

    gColor.setHSL(0.27 + (rng() - 0.5) * 0.05, 0.42 + rng() * 0.14, 0.22 + rng() * 0.11);
    grassMesh.setColorAt(placed, gColor);
    placed++;
  }
  grassMesh.count = placed;
  grassMesh.instanceMatrix.needsUpdate = true;
  if (grassMesh.instanceColor) grassMesh.instanceColor.needsUpdate = true;
  floraGroup.add(grassMesh);

  // 2. 600 Wide Forest Fern Frond Clusters
  const fernGeo = new THREE.DodecahedronGeometry(0.58, 0);
  fernGeo.scale(1.55, 0.44, 1.55);
  fernGeo.translate(0, 0.22, 0);
  const fernMat = new THREE.MeshStandardMaterial({
    color: 0x265c29,
    roughness: 0.9,
    flatShading: true,
  });
  const fernCount = 600;
  const fernMesh = new THREE.InstancedMesh(fernGeo, fernMat, fernCount);
  fernMesh.receiveShadow = true;

  let fernsPlaced = 0;
  for (let attempt = 0; attempt < fernCount * 3 && fernsPlaced < fernCount; attempt++) {
    const a = rng() * Math.PI * 2;
    const dist = 10 + Math.sqrt(rng()) * (WORLD_RADIUS - 12);
    const x = Math.cos(a) * dist;
    const z = Math.sin(a) * dist;
    if (isWater(x, z) || !isClearOfLandmarks(x, z, -2)) continue;
    const y = getTerrainHeight(x, z);
    if (y < WATER_LEVEL + 0.15 || y > 6.5) continue;
    if (getTerrainSlope(x, z) > 0.28) continue;

    dummy.position.set(x, y - 0.03, z);
    dummy.rotation.set((rng() - 0.5) * 0.15, rng() * Math.PI * 2, (rng() - 0.5) * 0.15);
    const s = 0.75 + rng() * 0.95;
    dummy.scale.set(s, s * (0.8 + rng() * 0.5), s);
    dummy.updateMatrix();
    fernMesh.setMatrixAt(fernsPlaced, dummy.matrix);

    gColor.setHSL(0.31 + (rng() - 0.5) * 0.04, 0.45 + rng() * 0.12, 0.19 + rng() * 0.09);
    fernMesh.setColorAt(fernsPlaced, gColor);
    fernsPlaced++;
  }
  fernMesh.count = fernsPlaced;
  fernMesh.instanceMatrix.needsUpdate = true;
  if (fernMesh.instanceColor) fernMesh.instanceColor.needsUpdate = true;
  floraGroup.add(fernMesh);

  // 3. 95 Mossy Fallen Logs across the woodland floor
  const logGeo = new THREE.CylinderGeometry(0.22, 0.28, 3.6, 6);
  logGeo.rotateZ(Math.PI / 2);
  logGeo.translate(0, 0.16, 0);
  const logMat = new THREE.MeshStandardMaterial({
    color: 0x453121,
    roughness: 0.95,
    flatShading: true,
  });
  const logCount = 95;
  const logMesh = new THREE.InstancedMesh(logGeo, logMat, logCount);
  logMesh.castShadow = true;
  logMesh.receiveShadow = true;

  let logsPlaced = 0;
  for (let attempt = 0; attempt < logCount * 4 && logsPlaced < logCount; attempt++) {
    const a = rng() * Math.PI * 2;
    const dist = 14 + Math.sqrt(rng()) * (WORLD_RADIUS - 18);
    const x = Math.cos(a) * dist;
    const z = Math.sin(a) * dist;
    if (isWater(x, z) || !isClearOfLandmarks(x, z, 2)) continue;
    const y = getTerrainHeight(x, z);
    if (y < WATER_LEVEL + 0.35 || getTerrainSlope(x, z) > 0.22) continue;

    dummy.position.set(x, y, z);
    dummy.rotation.set((rng() - 0.5) * 0.1, rng() * Math.PI * 2, (rng() - 0.5) * 0.12);
    const s = 0.75 + rng() * 0.75;
    dummy.scale.set(s, s, s);
    dummy.updateMatrix();
    logMesh.setMatrixAt(logsPlaced, dummy.matrix);
    logsPlaced++;
  }
  logMesh.count = logsPlaced;
  logMesh.instanceMatrix.needsUpdate = true;
  floraGroup.add(logMesh);

  // 4. 160 Shoreline Pebbles & Forest Stones
  const pebbleGeo = new THREE.DodecahedronGeometry(0.42, 0);
  pebbleGeo.scale(1.25, 0.58, 1.05);
  const pebbleMat = new THREE.MeshStandardMaterial({
    color: 0x62686d,
    roughness: 0.92,
    flatShading: true,
  });
  const pebbleCount = 160;
  const pebbleMesh = new THREE.InstancedMesh(pebbleGeo, pebbleMat, pebbleCount);
  pebbleMesh.receiveShadow = true;

  let pebPlaced = 0;
  for (let attempt = 0; attempt < pebbleCount * 5 && pebPlaced < pebbleCount; attempt++) {
    const a = rng() * Math.PI * 2;
    const dist = 6 + Math.sqrt(rng()) * (WORLD_RADIUS - 8);
    const x = Math.cos(a) * dist;
    const z = Math.sin(a) * dist;
    const y = getTerrainHeight(x, z);
    // Concentrate pebbles near water shorelines or rocky ridges
    const nearShore = y > WATER_LEVEL - 0.35 && y < WATER_LEVEL + 1.1;
    const onRidge = y > 3.2;
    if (!nearShore && !onRidge && rng() > 0.25) continue;

    dummy.position.set(x, y + 0.05, z);
    dummy.rotation.set(rng() * 0.5, rng() * Math.PI * 2, rng() * 0.5);
    const s = 0.55 + rng() * 1.15;
    dummy.scale.set(s, s, s);
    dummy.updateMatrix();
    pebbleMesh.setMatrixAt(pebPlaced, dummy.matrix);
    pebPlaced++;
  }
  pebbleMesh.count = pebPlaced;
  pebbleMesh.instanceMatrix.needsUpdate = true;
  floraGroup.add(pebbleMesh);

  scene.add(floraGroup);
  return floraGroup;
}

/**
 * First-Person Viewmodel Rig supporting all 4 hotbar weapons:
 * 1) Survival Axe (with Block/Parry stance)
 * 2) Crafted Spear (with thrust & Block stance)
 * 3) Hunting Bow (with animated arrow pullback when charging!)
 * 4) Flaming Torch (offhand OR mainhand torch)
 */
export function createFirstPersonWeaponRig() {
  const rig = new THREE.Group();
  rig.name = 'fp_weapon_rig';

  // 1. SURVIVAL AXE (Right Hand)
  const axeGroup = new THREE.Group();
  const axeHaft = new THREE.Mesh(
    new THREE.CylinderGeometry(0.022, 0.028, 0.65, 7),
    flatMat(0x6e4a2d, { roughness: 0.9 })
  );
  axeHaft.position.set(0, 0.14, 0);
  axeGroup.add(axeHaft);
  const axeGrip = new THREE.Mesh(
    new THREE.CylinderGeometry(0.029, 0.031, 0.18, 7),
    flatMat(0x2d221b, { roughness: 0.95 })
  );
  axeGrip.position.set(0, -0.09, 0);
  axeGroup.add(axeGrip);
  const axeHead = new THREE.Mesh(
    new THREE.BoxGeometry(0.045, 0.16, 0.2),
    flatMat(0x8e98a2, { roughness: 0.35, metalness: 0.78 })
  );
  axeHead.position.set(0, 0.4, -0.06);
  axeGroup.add(axeHead);
  const axeEdge = new THREE.Mesh(
    new THREE.ConeGeometry(0.085, 0.15, 4),
    flatMat(0xcbd4dc, { roughness: 0.25, metalness: 0.85 })
  );
  axeEdge.rotation.set(-Math.PI / 2, Math.PI / 4, 0);
  axeEdge.scale.set(0.35, 1.0, 1.0);
  axeEdge.position.set(0, 0.4, -0.18);
  axeGroup.add(axeEdge);
  rig.add(axeGroup);

  // 2. CRAFTED WOODEN SPEAR (Right Hand)
  const spearGroup = new THREE.Group();
  const spearShaft = new THREE.Mesh(
    new THREE.CylinderGeometry(0.018, 0.022, 1.35, 7),
    flatMat(0x6b472a, { roughness: 0.9 })
  );
  spearShaft.rotation.x = -Math.PI / 2;
  spearShaft.position.set(0, 0, -0.2);
  spearGroup.add(spearShaft);
  const spearBinding = new THREE.Mesh(
    new THREE.CylinderGeometry(0.026, 0.026, 0.14, 7),
    flatMat(0x2c2019, { roughness: 0.95 })
  );
  spearBinding.rotation.x = -Math.PI / 2;
  spearBinding.position.set(0, 0, -0.78);
  spearGroup.add(spearBinding);
  const spearTip = new THREE.Mesh(
    new THREE.ConeGeometry(0.045, 0.26, 4),
    flatMat(0xbac4cc, { roughness: 0.3, metalness: 0.75 })
  );
  spearTip.rotation.x = -Math.PI / 2;
  spearTip.position.set(0, 0, -0.98);
  spearGroup.add(spearTip);
  spearGroup.visible = false;
  rig.add(spearGroup);

  // 3. HUNTING BOW (Left/Center-Right Aim Stance + Drawable Arrow)
  const bowGroup = new THREE.Group();
  const upperLimb = new THREE.Mesh(
    new THREE.CylinderGeometry(0.015, 0.022, 0.48, 6),
    flatMat(0x734b28, { roughness: 0.86 })
  );
  upperLimb.position.set(0, 0.22, -0.05);
  upperLimb.rotation.x = 0.28;
  bowGroup.add(upperLimb);
  const lowerLimb = new THREE.Mesh(
    new THREE.CylinderGeometry(0.022, 0.015, 0.48, 6),
    flatMat(0x734b28, { roughness: 0.86 })
  );
  lowerLimb.position.set(0, -0.22, -0.05);
  lowerLimb.rotation.x = -0.28;
  bowGroup.add(lowerLimb);
  const bowGrip = new THREE.Mesh(
    new THREE.CylinderGeometry(0.024, 0.024, 0.14, 7),
    flatMat(0x2f231a, { roughness: 0.95 })
  );
  bowGroup.add(bowGrip);

  const bowString = new THREE.Mesh(
    new THREE.CylinderGeometry(0.004, 0.004, 0.84, 4),
    new THREE.MeshBasicMaterial({ color: 0xded6c5 })
  );
  bowString.position.set(0, 0, 0.09);
  bowGroup.add(bowString);

  // Nocked Arrow (pulls back smoothly as charge increases!)
  const arrowGroup = new THREE.Group();
  const arrowShaft = new THREE.Mesh(
    new THREE.CylinderGeometry(0.008, 0.008, 0.65, 5),
    flatMat(0x8c633a)
  );
  arrowShaft.rotation.x = -Math.PI / 2;
  arrowShaft.position.set(0, 0, -0.22);
  arrowGroup.add(arrowShaft);
  const arrowHead = new THREE.Mesh(
    new THREE.ConeGeometry(0.022, 0.09, 4),
    flatMat(0xc5ced6, { metalness: 0.8, roughness: 0.25 })
  );
  arrowHead.rotation.x = -Math.PI / 2;
  arrowHead.position.set(0, 0, -0.56);
  arrowGroup.add(arrowHead);
  const arrowFletch = new THREE.Mesh(
    new THREE.BoxGeometry(0.045, 0.01, 0.1),
    flatMat(0xd93529)
  );
  arrowFletch.position.set(0, 0, 0.06);
  arrowGroup.add(arrowFletch);
  bowGroup.add(arrowGroup);
  bowGroup.visible = false;
  rig.add(bowGroup);

  // 4. SURVIVAL TORCH (Left Hand — visible whenever torchOn OR torch weapon active)
  const torchGroup = new THREE.Group();
  const stick = new THREE.Mesh(
    new THREE.CylinderGeometry(0.022, 0.026, 0.56, 6),
    flatMat(0x523622, { roughness: 0.94 })
  );
  stick.position.set(0, 0.12, 0);
  torchGroup.add(stick);
  const clothWrap = new THREE.Mesh(
    new THREE.CylinderGeometry(0.048, 0.038, 0.15, 7),
    flatMat(0x3a2b24, { roughness: 0.96 })
  );
  clothWrap.position.set(0, 0.38, 0);
  torchGroup.add(clothWrap);
  const outerFlame = new THREE.Mesh(
    new THREE.ConeGeometry(0.072, 0.24, 6),
    new THREE.MeshBasicMaterial({ color: 0xff7b1a, transparent: true, opacity: 0.92 })
  );
  outerFlame.position.set(0, 0.54, 0);
  torchGroup.add(outerFlame);
  const innerFlame = new THREE.Mesh(
    new THREE.ConeGeometry(0.038, 0.15, 5),
    new THREE.MeshBasicMaterial({ color: 0xffe484 })
  );
  innerFlame.position.set(0, 0.51, 0);
  torchGroup.add(innerFlame);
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
    outerFlame,
    innerFlame,
  };
}
