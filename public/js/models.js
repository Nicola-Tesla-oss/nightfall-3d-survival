import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MODEL_NAMES } from '/shared/constants.js';

function flatMat(color, opts = {}) {
  return new THREE.MeshStandardMaterial({
    color,
    roughness: opts.roughness ?? 0.88,
    metalness: opts.metalness ?? 0.05,
    emissive: opts.emissive ?? 0x000000,
    emissiveIntensity: opts.emissiveIntensity ?? 1.0,
    flatShading: true,
  });
}

/**
 * Automatic procedural Three.js fallback builders for all 10 models in case a
 * .glb asset cannot be fetched or parsed.
 */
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
      add(new THREE.CylinderGeometry(0.18, 0.34, 3.0, 6), flatMat(0x4b3322), [0, 1.35, 0], [0, 0, 0], 'trunk');
      add(new THREE.ConeGeometry(1.9, 2.4, 7), flatMat(0x1b4228), [0, 2.7, 0]);
      add(new THREE.ConeGeometry(1.5, 2.2, 7), flatMat(0x235432), [0, 4.1, 0]);
      add(new THREE.ConeGeometry(1.0, 1.9, 7), flatMat(0x2d693d), [0, 5.4, 0]);
      break;

    case 'rock':
      add(new THREE.DodecahedronGeometry(1.05, 0), flatMat(0x676d72), [0, 0.55, 0]);
      add(new THREE.DodecahedronGeometry(0.65, 0), flatMat(0x555b60), [0.8, 0.32, 0.3]);
      break;

    case 'bush':
      add(new THREE.DodecahedronGeometry(0.62, 0), flatMat(0x2a5c2c), [0, 0.45, 0]);
      add(new THREE.DodecahedronGeometry(0.42, 0), flatMat(0x356f34), [0.42, 0.4, -0.2]);
      add(new THREE.IcosahedronGeometry(0.1, 0), flatMat(0xd92b32, { emissive: 0x3a0808 }), [0.35, 0.65, 0.35], [0, 0, 0], 'berries');
      add(new THREE.IcosahedronGeometry(0.1, 0), flatMat(0xd92b32, { emissive: 0x3a0808 }), [-0.35, 0.62, 0.2], [0, 0, 0], 'berries');
      break;

    case 'survivor':
      add(new THREE.BoxGeometry(0.42, 0.68, 0.24), flatMat(0x394450), [0, 0.38, 0]);
      add(new THREE.BoxGeometry(0.54, 0.62, 0.3), flatMat(0xe6e8eb), [0, 1.07, 0], [0, 0, 0], 'survivor_accent');
      add(new THREE.BoxGeometry(0.4, 0.48, 0.22), flatMat(0x5c4b37), [0, 1.08, 0.24]);
      add(new THREE.BoxGeometry(0.32, 0.34, 0.32), flatMat(0xdcb08e), [0, 1.56, -0.02]);
      break;

    case 'cannibal':
      add(new THREE.BoxGeometry(0.46, 0.72, 0.28), flatMat(0x7d756d), [0, 1.12, -0.1], [0.28, 0, 0]);
      add(new THREE.BoxGeometry(0.38, 0.66, 0.22), flatMat(0x6e665f), [0, 0.42, 0]);
      add(new THREE.DodecahedronGeometry(0.22, 0), flatMat(0x827a72), [0, 1.6, -0.28]);
      add(
        new THREE.IcosahedronGeometry(0.05, 0),
        flatMat(0xff5a1f, { emissive: 0xff2b0a, emissiveIntensity: 2.2 }),
        [-0.08, 1.63, -0.48],
        [0, 0, 0],
        'cannibal_eyes'
      );
      add(
        new THREE.IcosahedronGeometry(0.05, 0),
        flatMat(0xff5a1f, { emissive: 0xff2b0a, emissiveIntensity: 2.2 }),
        [0.08, 1.63, -0.48],
        [0, 0, 0],
        'cannibal_eyes'
      );
      break;

    case 'campfire':
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        add(new THREE.DodecahedronGeometry(0.22, 0), flatMat(0x5c6166), [Math.cos(a) * 0.9, 0.14, Math.sin(a) * 0.9]);
      }
      add(new THREE.ConeGeometry(0.45, 0.65, 6), flatMat(0x472d1d), [0, 0.32, 0]);
      add(
        new THREE.ConeGeometry(0.26, 0.5, 6),
        flatMat(0xff8c1a, { emissive: 0xff4b08, emissiveIntensity: 1.8 }),
        [0, 0.42, 0],
        [0, 0, 0],
        'campfire_embers'
      );
      break;

    case 'barricade':
      for (let i = -3; i <= 3; i++) {
        add(new THREE.CylinderGeometry(0.14, 0.16, 2.0, 6), flatMat(0x6b4a2e), [i * 0.38, 1.0, 0]);
      }
      add(new THREE.BoxGeometry(2.7, 0.16, 0.16), flatMat(0x4c331e), [0, 1.0, 0.18]);
      break;

    case 'cabin':
      add(new THREE.BoxGeometry(4.2, 0.3, 3.8), flatMat(0x46301f), [0, 0.15, 0]);
      add(new THREE.BoxGeometry(4.1, 2.0, 0.28), flatMat(0x6f4b2e), [0, 1.25, 1.72]);
      add(new THREE.BoxGeometry(0.28, 2.0, 3.8), flatMat(0x6f4b2e), [-1.92, 1.25, 0]);
      add(new THREE.BoxGeometry(0.28, 2.0, 3.8), flatMat(0x6f4b2e), [1.92, 1.25, 0]);
      add(new THREE.BoxGeometry(2.7, 0.18, 4.3), flatMat(0x3b281b), [-1.15, 2.8, 0], [0, 0, 0.55]);
      add(new THREE.BoxGeometry(2.7, 0.18, 4.3), flatMat(0x3b281b), [1.15, 2.8, 0], [0, 0, -0.55]);
      break;

    case 'crate':
      add(new THREE.BoxGeometry(1.06, 0.78, 0.84), flatMat(0xc98224), [0, 0.39, 0]);
      add(new THREE.BoxGeometry(0.38, 0.05, 0.12), flatMat(0xd93529), [0, 0.8, 0]);
      break;

    case 'plane_wreck':
      add(new THREE.CylinderGeometry(1.65, 1.75, 10.6, 10), flatMat(0xc9d1d8, { metalness: 0.35 }), [0, 1.5, 0], [Math.PI / 2, 0, 0.16]);
      add(new THREE.BoxGeometry(6.0, 0.32, 2.6), flatMat(0xc9d1d8, { metalness: 0.35 }), [4.0, 0.95, -0.5], [0, -0.2, -0.2]);
      add(new THREE.BoxGeometry(0.28, 3.2, 2.3), flatMat(0xb5372b), [-0.4, 3.3, 4.2], [-0.25, 0, 0.16]);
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
    this.sources = new Map(); // name -> 'glb' | 'fallback'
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
                // Keep crisp faceted low-poly lighting and boost glowing emissives
                if (obj.name.includes('cannibal_eyes')) {
                  obj.material.emissiveIntensity = 2.6;
                } else if (obj.name.includes('campfire_embers') || obj.name.includes('wreck_beacon')) {
                  obj.material.emissiveIntensity = 1.9;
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
 * Builds the First-Person hand rig (Right hand: Survival Axe, Left hand: Flaming Torch)
 * attached directly to each First-Person splitscreen camera.
 */
export function createFirstPersonRig() {
  const rig = new THREE.Group();
  rig.name = 'fp_view_rig';

  // Right-hand Survival Axe
  const axeGroup = new THREE.Group();
  axeGroup.position.set(0.36, -0.34, -0.58);
  axeGroup.rotation.set(0.18, -0.25, 0.14);

  const haft = new THREE.Mesh(
    new THREE.CylinderGeometry(0.022, 0.028, 0.62, 7),
    flatMat(0x6e4a2d, { roughness: 0.9 })
  );
  haft.position.set(0, 0.14, 0);
  axeGroup.add(haft);

  const grip = new THREE.Mesh(
    new THREE.CylinderGeometry(0.029, 0.031, 0.18, 7),
    flatMat(0x2d221b, { roughness: 0.95 })
  );
  grip.position.set(0, -0.08, 0);
  axeGroup.add(grip);

  const bladeHead = new THREE.Mesh(
    new THREE.BoxGeometry(0.045, 0.15, 0.19),
    flatMat(0x8e98a2, { roughness: 0.36, metalness: 0.78 })
  );
  bladeHead.position.set(0, 0.38, -0.06);
  axeGroup.add(bladeHead);

  const bladeEdge = new THREE.Mesh(
    new THREE.ConeGeometry(0.08, 0.14, 4),
    flatMat(0xc5ced6, { roughness: 0.25, metalness: 0.85 })
  );
  bladeEdge.rotation.set(-Math.PI / 2, Math.PI / 4, 0);
  bladeEdge.scale.set(0.35, 1.0, 1.0);
  bladeEdge.position.set(0, 0.38, -0.17);
  axeGroup.add(bladeEdge);

  rig.add(axeGroup);

  // Left-hand Survival Torch
  const torchGroup = new THREE.Group();
  torchGroup.position.set(-0.38, -0.36, -0.56);
  torchGroup.rotation.set(0.14, 0.2, -0.16);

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
    new THREE.ConeGeometry(0.068, 0.22, 6),
    new THREE.MeshBasicMaterial({ color: 0xff7b1a, transparent: true, opacity: 0.9 })
  );
  outerFlame.position.set(0, 0.53, 0);
  torchGroup.add(outerFlame);

  const innerFlame = new THREE.Mesh(
    new THREE.ConeGeometry(0.036, 0.14, 5),
    new THREE.MeshBasicMaterial({ color: 0xffe484 })
  );
  innerFlame.position.set(0, 0.5, 0);
  torchGroup.add(innerFlame);

  rig.add(torchGroup);

  return {
    rig,
    axeGroup,
    torchGroup,
    outerFlame,
    innerFlame,
  };
}
