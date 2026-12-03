import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUTPUT_DIR = path.resolve(__dirname, '../public/models');

/**
 * Deterministic PRNG (Mulberry32) so every generated .glb is reproducible.
 */
function createRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function hexToLinearRgb(hex) {
  const r = ((hex >> 16) & 0xff) / 255;
  const g = ((hex >> 8) & 0xff) / 255;
  const b = (hex & 0xff) / 255;
  return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
}

/**
 * Transforms a BufferGeometry into non-indexed flat-shaded geometry with fresh
 * vertex normals so low-poly facets catch sunlight and torchlight crisply.
 */
function preparePartGeometry(rawGeo, options = {}) {
  const {
    pos = [0, 0, 0],
    rot = [0, 0, 0],
    scale = [1, 1, 1],
    jitter = 0,
    seed = 1,
  } = options;

  let geo = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo.clone();

  if (jitter > 0) {
    const rng = createRng(seed);
    const posAttr = geo.attributes.position;
    const offsets = new Map();
    for (let i = 0; i < posAttr.count; i++) {
      const vx = posAttr.getX(i);
      const vy = posAttr.getY(i);
      const vz = posAttr.getZ(i);
      const key = `${Math.round(vx * 1000)}_${Math.round(vy * 1000)}_${Math.round(vz * 1000)}`;
      let delta = offsets.get(key);
      if (!delta) {
        delta = [
          (rng() - 0.5) * 2 * jitter,
          (rng() - 0.5) * 2 * jitter,
          (rng() - 0.5) * 2 * jitter,
        ];
        offsets.set(key, delta);
      }
      posAttr.setXYZ(i, vx + delta[0], vy + delta[1], vz + delta[2]);
    }
    posAttr.needsUpdate = true;
  }

  const matrix = new THREE.Matrix4().compose(
    new THREE.Vector3(pos[0], pos[1], pos[2]),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2], 'YXZ')),
    new THREE.Vector3(scale[0], scale[1], scale[2])
  );
  geo.applyMatrix4(matrix);
  geo.computeVertexNormals();
  rawGeo.dispose();
  return geo;
}

/**
 * Merges multiple non-indexed BufferGeometries sharing the same material into one.
 */
function mergePartGeometries(geometries) {
  let totalVertices = 0;
  for (const g of geometries) {
    totalVertices += g.attributes.position.count;
  }
  const positions = new Float32Array(totalVertices * 3);
  const normals = new Float32Array(totalVertices * 3);

  let offset = 0;
  for (const g of geometries) {
    const p = g.attributes.position.array;
    const n = g.attributes.normal.array;
    positions.set(p, offset);
    normals.set(n, offset);
    offset += p.length;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  return merged;
}

/**
 * ModelBuilder collects named mesh parts with PBR materials and encodes them into
 * a strict, 4-byte-aligned glTF 2.0 binary (.glb) buffer.
 */
class GlbModelBuilder {
  constructor(name) {
    this.name = name;
    this.parts = [];
  }

  addPart(partName, geometries, materialDef) {
    const list = Array.isArray(geometries) ? geometries : [geometries];
    const merged = list.length === 1 ? list[0] : mergePartGeometries(list);
    this.parts.push({
      name: partName,
      geometry: merged,
      material: {
        color: materialDef.color ?? 0xffffff,
        roughness: materialDef.roughness ?? 0.85,
        metallic: materialDef.metallic ?? 0.04,
        emissive: materialDef.emissive ?? null,
        doubleSided: materialDef.doubleSided ?? false,
      },
    });
  }

  buildGlbBuffer() {
    const binChunks = [];
    let binByteLength = 0;

    const bufferViews = [];
    const accessors = [];
    const materials = [];
    const meshes = [];
    const nodes = [
      {
        name: this.name,
        children: [],
      },
    ];

    const appendBin = (typedArray) => {
      const raw = Buffer.from(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
      const pad = (4 - (raw.length % 4)) % 4;
      const byteOffset = binByteLength;
      binChunks.push(raw);
      if (pad > 0) {
        binChunks.push(Buffer.alloc(pad, 0));
      }
      binByteLength += raw.length + pad;
      return { byteOffset, byteLength: raw.length };
    };

    for (let i = 0; i < this.parts.length; i++) {
      const part = this.parts[i];
      const posAttr = part.geometry.attributes.position;
      const normAttr = part.geometry.attributes.normal;
      const posArray = new Float32Array(posAttr.array);
      const normArray = new Float32Array(normAttr.array);
      const vertexCount = posAttr.count;

      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let v = 0; v < vertexCount; v++) {
        const x = posArray[v * 3];
        const y = posArray[v * 3 + 1];
        const z = posArray[v * 3 + 2];
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }

      const posSpan = appendBin(posArray);
      const posViewIdx = bufferViews.length;
      bufferViews.push({
        buffer: 0,
        byteOffset: posSpan.byteOffset,
        byteLength: posSpan.byteLength,
        target: 34962, // ARRAY_BUFFER
      });

      const posAccessorIdx = accessors.length;
      accessors.push({
        bufferView: posViewIdx,
        componentType: 5126, // FLOAT
        count: vertexCount,
        type: 'VEC3',
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
      });

      const normSpan = appendBin(normArray);
      const normViewIdx = bufferViews.length;
      bufferViews.push({
        buffer: 0,
        byteOffset: normSpan.byteOffset,
        byteLength: normSpan.byteLength,
        target: 34962, // ARRAY_BUFFER
      });

      const normAccessorIdx = accessors.length;
      accessors.push({
        bufferView: normViewIdx,
        componentType: 5126, // FLOAT
        count: vertexCount,
        type: 'VEC3',
      });

      const [r, g, b] = hexToLinearRgb(part.material.color);
      const matJson = {
        name: `${this.name}_${part.name}_mat`,
        pbrMetallicRoughness: {
          baseColorFactor: [r, g, b, 1.0],
          metallicFactor: part.material.metallic,
          roughnessFactor: part.material.roughness,
        },
        doubleSided: part.material.doubleSided,
      };
      if (part.material.emissive !== null) {
        matJson.emissiveFactor = hexToLinearRgb(part.material.emissive);
      }

      const matIdx = materials.length;
      materials.push(matJson);

      const meshIdx = meshes.length;
      meshes.push({
        name: `${this.name}_${part.name}_mesh`,
        primitives: [
          {
            attributes: {
              POSITION: posAccessorIdx,
              NORMAL: normAccessorIdx,
            },
            material: matIdx,
            mode: 4, // TRIANGLES
          },
        ],
      });

      const nodeIdx = nodes.length;
      nodes.push({
        name: part.name,
        mesh: meshIdx,
      });
      nodes[0].children.push(nodeIdx);

      part.geometry.dispose();
    }

    const gltf = {
      asset: {
        version: '2.0',
        generator: 'nightfall-3d-survival procedural glb generator',
      },
      scene: 0,
      scenes: [
        {
          name: this.name,
          nodes: [0],
        },
      ],
      nodes,
      meshes,
      materials,
      accessors,
      bufferViews,
      buffers: [
        {
          byteLength: binByteLength,
        },
      ],
    };

    const jsonRaw = Buffer.from(JSON.stringify(gltf), 'utf8');
    const jsonPad = (4 - (jsonRaw.length % 4)) % 4;
    const jsonChunk = jsonPad > 0 ? Buffer.concat([jsonRaw, Buffer.alloc(jsonPad, 0x20)]) : jsonRaw;
    const binChunk = Buffer.concat(binChunks);

    const totalLength = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
    const header = Buffer.alloc(12);
    header.writeUInt32LE(0x46546c67, 0); // 'glTF'
    header.writeUInt32LE(2, 4); // version 2
    header.writeUInt32LE(totalLength, 8);

    const jsonHeader = Buffer.alloc(8);
    jsonHeader.writeUInt32LE(jsonChunk.length, 0);
    jsonHeader.writeUInt32LE(0x4e4f534a, 4); // 'JSON'

    const binHeader = Buffer.alloc(8);
    binHeader.writeUInt32LE(binChunk.length, 0);
    binHeader.writeUInt32LE(0x004e4942, 4); // 'BIN\0'

    return Buffer.concat([header, jsonHeader, jsonChunk, binHeader, binChunk]);
  }
}

/* ============================================================================
 * 10 PROCEDURAL LOW-POLY MODELS (Front facing -Z, grounded at y = 0)
 * ============================================================================ */

function buildPineTree() {
  const b = new GlbModelBuilder('pine_tree');

  const trunkParts = [
    preparePartGeometry(new THREE.CylinderGeometry(0.16, 0.34, 3.1, 7), {
      pos: [0, 1.35, 0],
      jitter: 0.03,
      seed: 101,
    }),
  ];
  // Exposed gnarled roots
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.3;
    trunkParts.push(
      preparePartGeometry(new THREE.ConeGeometry(0.17, 0.95, 5), {
        pos: [Math.cos(a) * 0.35, 0.14, Math.sin(a) * 0.35],
        rot: [0, -a, -0.82],
        jitter: 0.02,
        seed: 110 + i,
      })
    );
  }
  b.addPart('trunk', trunkParts, { color: 0x4b3322, roughness: 0.94 });

  // 4 layered alpine bough tiers
  const tiers = [
    { name: 'foliage_base', radius: 1.95, height: 2.35, y: 2.65, color: 0x1b4228, seed: 201 },
    { name: 'foliage_mid', radius: 1.58, height: 2.25, y: 4.05, color: 0x225130, seed: 202 },
    { name: 'foliage_upper', radius: 1.18, height: 2.05, y: 5.35, color: 0x296037, seed: 203 },
    { name: 'foliage_crown', radius: 0.72, height: 1.75, y: 6.55, color: 0x316f3f, seed: 204 },
  ];
  tiers.forEach((t, idx) => {
    const cone = preparePartGeometry(new THREE.ConeGeometry(t.radius, t.height, 7), {
      pos: [0, t.y, 0],
      rot: [0, idx * 0.48, 0],
      jitter: 0.11,
      seed: t.seed,
    });
    b.addPart(t.name, cone, { color: t.color, roughness: 0.88 });
  });

  return b.buildGlbBuffer();
}

function buildRock() {
  const b = new GlbModelBuilder('rock');

  const mainBoulder = preparePartGeometry(new THREE.DodecahedronGeometry(1.05, 0), {
    pos: [0, 0.56, 0],
    scale: [1.18, 0.82, 1.05],
    rot: [0.18, 0.4, 0.1],
    jitter: 0.14,
    seed: 301,
  });
  b.addPart('boulder_main', mainBoulder, { color: 0x676d72, roughness: 0.92 });

  const sideCrags = [
    preparePartGeometry(new THREE.DodecahedronGeometry(0.68, 0), {
      pos: [0.85, 0.34, 0.32],
      scale: [1.0, 0.78, 0.92],
      rot: [0.3, 1.2, 0.2],
      jitter: 0.1,
      seed: 302,
    }),
    preparePartGeometry(new THREE.DodecahedronGeometry(0.54, 0), {
      pos: [-0.72, 0.25, -0.45],
      scale: [1.15, 0.72, 0.9],
      rot: [0.1, 2.1, -0.25],
      jitter: 0.08,
      seed: 303,
    }),
  ];
  b.addPart('boulder_side', sideCrags, { color: 0x555b60, roughness: 0.95 });

  const mossCap = preparePartGeometry(new THREE.DodecahedronGeometry(0.52, 0), {
    pos: [-0.12, 1.06, 0.08],
    scale: [1.3, 0.32, 1.1],
    jitter: 0.05,
    seed: 304,
  });
  b.addPart('moss_cap', mossCap, { color: 0x3b5832, roughness: 0.93 });

  return b.buildGlbBuffer();
}

function buildBush() {
  const b = new GlbModelBuilder('bush');

  const darkFoliage = [
    preparePartGeometry(new THREE.DodecahedronGeometry(0.62, 0), {
      pos: [0, 0.46, 0],
      scale: [1.22, 0.9, 1.15],
      jitter: 0.08,
      seed: 401,
    }),
    preparePartGeometry(new THREE.DodecahedronGeometry(0.45, 0), {
      pos: [-0.5, 0.36, 0.22],
      scale: [1.05, 0.85, 1.0],
      jitter: 0.07,
      seed: 402,
    }),
  ];
  b.addPart('foliage_dark', darkFoliage, { color: 0x244f28, roughness: 0.9 });

  const brightFoliage = [
    preparePartGeometry(new THREE.DodecahedronGeometry(0.46, 0), {
      pos: [0.46, 0.42, -0.2],
      scale: [1.08, 0.88, 1.05],
      jitter: 0.07,
      seed: 403,
    }),
    preparePartGeometry(new THREE.DodecahedronGeometry(0.4, 0), {
      pos: [0.05, 0.72, 0.14],
      scale: [1.1, 0.76, 1.0],
      jitter: 0.06,
      seed: 404,
    }),
  ];
  b.addPart('foliage_bright', brightFoliage, { color: 0x336b32, roughness: 0.86 });

  // Bright wild red forest berries
  const berryPositions = [
    [0.54, 0.58, 0.28],
    [-0.44, 0.56, 0.45],
    [0.14, 0.92, -0.18],
    [-0.28, 0.72, -0.44],
    [0.62, 0.44, -0.35],
    [-0.62, 0.42, -0.05],
    [0.24, 0.68, 0.48],
  ];
  const berries = berryPositions.map((p, idx) =>
    preparePartGeometry(new THREE.IcosahedronGeometry(0.085, 0), {
      pos: p,
      seed: 420 + idx,
    })
  );
  b.addPart('berries', berries, {
    color: 0xd92b32,
    roughness: 0.35,
    emissive: 0x380808,
  });

  return b.buildGlbBuffer();
}

function buildSurvivor() {
  const b = new GlbModelBuilder('survivor');

  // Boots
  const boots = [
    preparePartGeometry(new THREE.BoxGeometry(0.18, 0.22, 0.28), { pos: [-0.15, 0.11, -0.03] }),
    preparePartGeometry(new THREE.BoxGeometry(0.18, 0.22, 0.28), { pos: [0.15, 0.11, -0.03] }),
  ];
  b.addPart('boots', boots, { color: 0x2b211b, roughness: 0.92 });

  // Legs
  const legs = [
    preparePartGeometry(new THREE.BoxGeometry(0.19, 0.56, 0.2), { pos: [-0.15, 0.48, 0] }),
    preparePartGeometry(new THREE.BoxGeometry(0.19, 0.56, 0.2), { pos: [0.15, 0.48, 0] }),
  ];
  b.addPart('trousers', legs, { color: 0x394450, roughness: 0.88 });

  // Jacket torso + sleeves (named 'survivor_accent' for dynamic per-player color tinting!)
  const jacket = [
    preparePartGeometry(new THREE.BoxGeometry(0.54, 0.62, 0.3), { pos: [0, 1.07, 0] }),
    preparePartGeometry(new THREE.BoxGeometry(0.16, 0.48, 0.16), {
      pos: [-0.36, 1.06, -0.03],
      rot: [0.12, 0, 0.1],
    }),
    preparePartGeometry(new THREE.BoxGeometry(0.16, 0.48, 0.16), {
      pos: [0.36, 1.06, -0.08],
      rot: [0.35, 0, -0.1],
    }),
  ];
  b.addPart('survivor_accent', jacket, { color: 0xe6e8eb, roughness: 0.8 });

  // Hiking backpack on +Z (back)
  const pack = [
    preparePartGeometry(new THREE.BoxGeometry(0.42, 0.5, 0.24), { pos: [0, 1.1, 0.24] }),
    preparePartGeometry(new THREE.CylinderGeometry(0.1, 0.1, 0.44, 6), {
      pos: [0, 1.4, 0.24],
      rot: [0, 0, Math.PI / 2],
    }),
  ];
  b.addPart('backpack', pack, { color: 0x5c4b37, roughness: 0.9 });

  // Head & hands
  const skin = [
    preparePartGeometry(new THREE.BoxGeometry(0.32, 0.34, 0.32), { pos: [0, 1.56, -0.02] }),
    preparePartGeometry(new THREE.BoxGeometry(0.13, 0.13, 0.13), { pos: [-0.38, 0.8, -0.08] }),
    preparePartGeometry(new THREE.BoxGeometry(0.13, 0.13, 0.13), { pos: [0.38, 0.84, -0.2] }),
  ];
  b.addPart('skin', skin, { color: 0xdcb08e, roughness: 0.82 });

  // Beanie hat + headlamp facing -Z
  const beanie = preparePartGeometry(new THREE.CylinderGeometry(0.15, 0.2, 0.16, 7), {
    pos: [0, 1.76, -0.01],
  });
  b.addPart('beanie', beanie, { color: 0x262e36, roughness: 0.9 });

  const headlamp = preparePartGeometry(new THREE.BoxGeometry(0.1, 0.07, 0.06), {
    pos: [0, 1.7, -0.19],
  });
  b.addPart('headlamp', headlamp, {
    color: 0xfff0c2,
    emissive: 0x55421a,
    roughness: 0.3,
  });

  // Survival axe in right hand (facing forward -Z)
  const axeHandle = preparePartGeometry(new THREE.CylinderGeometry(0.028, 0.032, 0.72, 6), {
    pos: [0.4, 0.98, -0.34],
    rot: [-0.85, 0, 0],
  });
  b.addPart('axe_handle', axeHandle, { color: 0x6f4a2d, roughness: 0.88 });

  const axeBlade = preparePartGeometry(new THREE.BoxGeometry(0.05, 0.18, 0.22), {
    pos: [0.4, 1.2, -0.58],
    rot: [-0.85, 0, 0],
  });
  b.addPart('axe_blade', axeBlade, { color: 0x9aa4ad, roughness: 0.42, metallic: 0.72 });

  return b.buildGlbBuffer();
}

function buildCannibal() {
  const b = new GlbModelBuilder('cannibal');

  // Gaunt, hunched forest stalker body (facing -Z)
  const flesh = [
    // Bent legs
    preparePartGeometry(new THREE.BoxGeometry(0.16, 0.58, 0.16), {
      pos: [-0.18, 0.3, 0.04],
      rot: [-0.16, 0, 0.04],
    }),
    preparePartGeometry(new THREE.BoxGeometry(0.16, 0.58, 0.16), {
      pos: [0.18, 0.3, 0.04],
      rot: [-0.16, 0, -0.04],
    }),
    preparePartGeometry(new THREE.BoxGeometry(0.17, 0.5, 0.18), {
      pos: [-0.17, 0.72, -0.03],
      rot: [0.22, 0, 0],
    }),
    preparePartGeometry(new THREE.BoxGeometry(0.17, 0.5, 0.18), {
      pos: [0.17, 0.72, -0.03],
      rot: [0.22, 0, 0],
    }),
    // Hunched ribcage torso
    preparePartGeometry(new THREE.BoxGeometry(0.5, 0.64, 0.28), {
      pos: [0, 1.18, -0.14],
      rot: [0.34, 0, 0],
      jitter: 0.025,
      seed: 501,
    }),
    // Elongated predatory arms reaching forward (-Z)
    preparePartGeometry(new THREE.BoxGeometry(0.14, 0.68, 0.14), {
      pos: [-0.36, 1.12, -0.34],
      rot: [0.85, 0.12, 0.14],
    }),
    preparePartGeometry(new THREE.BoxGeometry(0.14, 0.68, 0.14), {
      pos: [0.36, 1.12, -0.34],
      rot: [0.85, -0.12, -0.14],
    }),
    // Angular predatory head
    preparePartGeometry(new THREE.DodecahedronGeometry(0.22, 0), {
      pos: [0, 1.62, -0.32],
      scale: [0.95, 1.1, 1.05],
      jitter: 0.02,
      seed: 502,
    }),
  ];
  b.addPart('body', flesh, { color: 0x7d756d, roughness: 0.9 });

  // Tribal war-paint rags & dark tattered wrap
  const rags = [
    preparePartGeometry(new THREE.CylinderGeometry(0.24, 0.29, 0.34, 7), {
      pos: [0, 0.88, -0.04],
      jitter: 0.02,
      seed: 503,
    }),
    preparePartGeometry(new THREE.BoxGeometry(0.54, 0.14, 0.32), {
      pos: [0, 1.32, -0.18],
      rot: [0.34, 0, 0.18],
    }),
  ];
  b.addPart('war_wrap', rags, { color: 0x2a1816, roughness: 0.95 });

  // Tribal bone spikes / skull trophy effigy on shoulders
  const bones = [
    preparePartGeometry(new THREE.ConeGeometry(0.055, 0.36, 5), {
      pos: [-0.28, 1.56, -0.08],
      rot: [-0.3, 0, 0.45],
    }),
    preparePartGeometry(new THREE.ConeGeometry(0.055, 0.36, 5), {
      pos: [0.28, 1.56, -0.08],
      rot: [-0.3, 0, -0.45],
    }),
    preparePartGeometry(new THREE.ConeGeometry(0.045, 0.32, 5), {
      pos: [0, 1.55, 0.04],
      rot: [-0.55, 0, 0],
    }),
  ];
  b.addPart('bones', bones, { color: 0xd9ceba, roughness: 0.78 });

  // Piercing glowing nocturnal eyes (facing -Z)
  const eyes = [
    preparePartGeometry(new THREE.IcosahedronGeometry(0.048, 0), {
      pos: [-0.085, 1.65, -0.52],
    }),
    preparePartGeometry(new THREE.IcosahedronGeometry(0.048, 0), {
      pos: [0.085, 1.65, -0.52],
    }),
  ];
  b.addPart('cannibal_eyes', eyes, {
    color: 0xff5a1f,
    emissive: 0xff2b0a,
    roughness: 0.2,
  });

  return b.buildGlbBuffer();
}

function buildCampfire() {
  const b = new GlbModelBuilder('campfire');

  // Ring of 10 river stones
  const stones = [];
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    stones.push(
      preparePartGeometry(new THREE.DodecahedronGeometry(0.24, 0), {
        pos: [Math.cos(a) * 0.95, 0.14, Math.sin(a) * 0.95],
        scale: [1.15, 0.72, 0.95],
        rot: [0.2 * i, a, 0.15 * i],
        jitter: 0.03,
        seed: 600 + i,
      })
    );
  }
  b.addPart('stone_ring', stones, { color: 0x5c6166, roughness: 0.94 });

  // Charred ash bed
  const ash = preparePartGeometry(new THREE.CylinderGeometry(0.84, 0.9, 0.08, 10), {
    pos: [0, 0.04, 0],
  });
  b.addPart('ash_bed', ash, { color: 0x262220, roughness: 0.98 });

  // Crossed firewood logs stacked in a teepee
  const logs = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.2;
    logs.push(
      preparePartGeometry(new THREE.CylinderGeometry(0.075, 0.095, 1.15, 6), {
        pos: [Math.cos(a) * 0.34, 0.34, Math.sin(a) * 0.34],
        rot: [Math.sin(a) * 0.65, 0, -Math.cos(a) * 0.65],
        jitter: 0.015,
        seed: 620 + i,
      })
    );
  }
  b.addPart('firewood', logs, { color: 0x472d1d, roughness: 0.92 });

  // Glowing ember core
  const embers = [
    preparePartGeometry(new THREE.DodecahedronGeometry(0.32, 0), {
      pos: [0, 0.2, 0],
      scale: [1.3, 0.55, 1.3],
      jitter: 0.04,
      seed: 640,
    }),
    preparePartGeometry(new THREE.ConeGeometry(0.26, 0.48, 6), {
      pos: [0, 0.42, 0],
      jitter: 0.04,
      seed: 641,
    }),
  ];
  b.addPart('campfire_embers', embers, {
    color: 0xff8c1a,
    emissive: 0xff4b08,
    roughness: 0.4,
  });

  return b.buildGlbBuffer();
}

function buildBarricade() {
  const b = new GlbModelBuilder('barricade');

  // 7 sharpened vertical palisade logs along X axis, facing -Z
  const stakes = [];
  for (let i = -3; i <= 3; i++) {
    const h = 1.9 + (Math.abs(i) % 2) * 0.24;
    stakes.push(
      preparePartGeometry(new THREE.CylinderGeometry(0.13, 0.16, h, 6), {
        pos: [i * 0.38, h * 0.5 - 0.1, (i % 2) * 0.04],
        jitter: 0.02,
        seed: 700 + i + 10,
      })
    );
    stakes.push(
      preparePartGeometry(new THREE.ConeGeometry(0.135, 0.42, 6), {
        pos: [i * 0.38, h + 0.1, (i % 2) * 0.04],
      })
    );
  }
  b.addPart('stakes', stakes, { color: 0x6b4a2e, roughness: 0.9 });

  // Horizontal crossbeams + rear support braces
  const braces = [
    preparePartGeometry(new THREE.CylinderGeometry(0.08, 0.08, 2.75, 6), {
      pos: [0, 0.65, 0.16],
      rot: [0, 0, Math.PI / 2],
    }),
    preparePartGeometry(new THREE.CylinderGeometry(0.08, 0.08, 2.75, 6), {
      pos: [0, 1.45, 0.16],
      rot: [0, 0, Math.PI / 2],
    }),
    preparePartGeometry(new THREE.CylinderGeometry(0.09, 0.11, 1.75, 6), {
      pos: [-0.85, 0.72, 0.65],
      rot: [-0.62, 0, 0],
    }),
    preparePartGeometry(new THREE.CylinderGeometry(0.09, 0.11, 1.75, 6), {
      pos: [0.85, 0.72, 0.65],
      rot: [-0.62, 0, 0],
    }),
  ];
  b.addPart('braces', braces, { color: 0x4c331e, roughness: 0.93 });

  // Outward defensive spikes pointing toward -Z
  const spikes = [-0.95, 0, 0.95].map((xPos, idx) =>
    preparePartGeometry(new THREE.ConeGeometry(0.085, 1.1, 5), {
      pos: [xPos, 0.98, -0.48],
      rot: [-1.18, 0, 0],
      seed: 730 + idx,
    })
  );
  b.addPart('spikes', spikes, { color: 0x825f3e, roughness: 0.86 });

  return b.buildGlbBuffer();
}

function buildCabin() {
  const b = new GlbModelBuilder('cabin');

  // Heavy timber floor foundation
  const foundation = preparePartGeometry(new THREE.BoxGeometry(4.2, 0.34, 3.8), {
    pos: [0, 0.12, 0],
  });
  b.addPart('foundation', foundation, { color: 0x46301f, roughness: 0.94 });

  // Stacked log walls (left, right, back, and front doorway sides — entrance on -Z)
  const wallLogs = [];
  const wallRows = 7;
  for (let row = 0; row < wallRows; row++) {
    const y = 0.42 + row * 0.28;
    // Back wall (+Z)
    wallLogs.push(
      preparePartGeometry(new THREE.CylinderGeometry(0.145, 0.145, 4.3, 6), {
        pos: [0, y, 1.72],
        rot: [0, 0, Math.PI / 2],
      })
    );
    // Left wall (-X)
    wallLogs.push(
      preparePartGeometry(new THREE.CylinderGeometry(0.145, 0.145, 3.9, 6), {
        pos: [-1.92, y, 0],
        rot: [Math.PI / 2, 0, 0],
      })
    );
    // Right wall (+X)
    wallLogs.push(
      preparePartGeometry(new THREE.CylinderGeometry(0.145, 0.145, 3.9, 6), {
        pos: [1.92, y, 0],
        rot: [Math.PI / 2, 0, 0],
      })
    );
    // Front doorway flanking logs (-Z)
    if (row < 6) {
      wallLogs.push(
        preparePartGeometry(new THREE.CylinderGeometry(0.14, 0.14, 1.35, 6), {
          pos: [-1.42, y, -1.72],
          rot: [0, 0, Math.PI / 2],
        })
      );
      wallLogs.push(
        preparePartGeometry(new THREE.CylinderGeometry(0.14, 0.14, 1.35, 6), {
          pos: [1.42, y, -1.72],
          rot: [0, 0, Math.PI / 2],
        })
      );
    } else {
      // Lintel beam above doorway
      wallLogs.push(
        preparePartGeometry(new THREE.CylinderGeometry(0.145, 0.145, 4.3, 6), {
          pos: [0, y, -1.72],
          rot: [0, 0, Math.PI / 2],
        })
      );
    }
  }
  b.addPart('log_walls', wallLogs, { color: 0x6f4b2e, roughness: 0.9 });

  // Gable triangles + pitched timber plank roof
  const roof = [
    preparePartGeometry(new THREE.BoxGeometry(2.75, 0.18, 4.45), {
      pos: [-1.18, 2.86, 0],
      rot: [0, 0, 0.56],
    }),
    preparePartGeometry(new THREE.BoxGeometry(2.75, 0.18, 4.45), {
      pos: [1.18, 2.86, 0],
      rot: [0, 0, -0.56],
    }),
    // Ridge beam
    preparePartGeometry(new THREE.CylinderGeometry(0.14, 0.14, 4.6, 6), {
      pos: [0, 3.55, 0],
      rot: [Math.PI / 2, 0, 0],
    }),
    // Back gable fill
    preparePartGeometry(new THREE.ConeGeometry(2.0, 1.25, 4), {
      pos: [0, 2.88, 1.72],
      rot: [0, Math.PI / 4, 0],
      scale: [1.4, 1.0, 0.14],
    }),
  ];
  b.addPart('roof', roof, { color: 0x3b281b, roughness: 0.94 });

  // Warm shelter lantern glow inside doorway + bedroll
  const lantern = preparePartGeometry(new THREE.BoxGeometry(0.26, 0.34, 0.26), {
    pos: [0.9, 2.05, -1.35],
  });
  b.addPart('cabin_lantern', lantern, {
    color: 0xffc86b,
    emissive: 0xd97706,
    roughness: 0.3,
  });

  const bedroll = preparePartGeometry(new THREE.BoxGeometry(1.15, 0.22, 1.9), {
    pos: [-0.95, 0.4, 0.4],
  });
  b.addPart('bedroll', bedroll, { color: 0x7a382c, roughness: 0.92 });

  return b.buildGlbBuffer();
}

function buildCrate() {
  const b = new GlbModelBuilder('crate');

  // Main emergency airline supply case
  const body = [
    preparePartGeometry(new THREE.BoxGeometry(1.06, 0.68, 0.84), { pos: [0, 0.36, 0] }),
    preparePartGeometry(new THREE.BoxGeometry(1.1, 0.14, 0.88), { pos: [0, 0.74, 0] }),
  ];
  b.addPart('crate_body', body, { color: 0xc98224, roughness: 0.76, metallic: 0.08 });

  // Reinforced dark steel corner struts & latches
  const trim = [];
  for (const sx of [-0.52, 0.52]) {
    for (const sz of [-0.41, 0.41]) {
      trim.push(
        preparePartGeometry(new THREE.BoxGeometry(0.1, 0.76, 0.1), { pos: [sx, 0.38, sz] })
      );
    }
  }
  trim.push(
    preparePartGeometry(new THREE.BoxGeometry(0.16, 0.18, 0.08), { pos: [-0.26, 0.66, -0.44] }),
    preparePartGeometry(new THREE.BoxGeometry(0.16, 0.18, 0.08), { pos: [0.26, 0.66, -0.44] })
  );
  b.addPart('metal_trim', trim, { color: 0x2c3238, roughness: 0.48, metallic: 0.65 });

  // High-contrast medical/survival cross emblem on lid
  const cross = [
    preparePartGeometry(new THREE.BoxGeometry(0.38, 0.04, 0.12), { pos: [0, 0.83, 0] }),
    preparePartGeometry(new THREE.BoxGeometry(0.12, 0.04, 0.38), { pos: [0, 0.83, 0] }),
  ];
  b.addPart('emblem', cross, { color: 0xd93529, roughness: 0.6 });

  return b.buildGlbBuffer();
}

function buildPlaneWreck() {
  const b = new GlbModelBuilder('plane_wreck');

  // Main broken airliner fuselage resting at a slight crash tilt
  const hull = [
    preparePartGeometry(new THREE.CylinderGeometry(1.65, 1.75, 10.6, 10), {
      pos: [0, 1.48, 0],
      rot: [Math.PI / 2 - 0.05, 0, 0.16],
      jitter: 0.04,
      seed: 901,
    }),
    // Tapered nose cone facing -Z
    preparePartGeometry(new THREE.ConeGeometry(1.65, 3.6, 10), {
      pos: [0.26, 1.28, -7.0],
      rot: [-Math.PI / 2 - 0.05, 0, 0.16],
      jitter: 0.03,
      seed: 902,
    }),
    // Torn starboard wing stub extending +X
    preparePartGeometry(new THREE.BoxGeometry(6.2, 0.34, 2.8), {
      pos: [4.1, 0.92, -0.5],
      rot: [0.06, -0.24, -0.22],
      jitter: 0.05,
      seed: 903,
    }),
    // Shorter snapped port wing stub (-X)
    preparePartGeometry(new THREE.BoxGeometry(2.6, 0.32, 2.3), {
      pos: [-2.4, 1.38, -0.9],
      rot: [-0.04, 0.18, 0.28],
      jitter: 0.05,
      seed: 904,
    }),
  ];
  b.addPart('fuselage', hull, { color: 0xc9d1d8, roughness: 0.52, metallic: 0.38 });

  // Vertical tail fin with rescue crimson airline livery (+Z rear)
  const tail = [
    preparePartGeometry(new THREE.BoxGeometry(0.28, 3.4, 2.4), {
      pos: [-0.42, 3.4, 4.2],
      rot: [-0.28, 0, 0.16],
    }),
    // Horizontal stabilizer
    preparePartGeometry(new THREE.BoxGeometry(3.8, 0.2, 1.15), {
      pos: [-0.2, 2.25, 4.55],
      rot: [0.05, 0, 0.16],
    }),
  ];
  b.addPart('tail_livery', tail, { color: 0xb5372b, roughness: 0.58, metallic: 0.28 });

  // Dark cockpit windshield + passenger window strip + exposed jet engine nacelle
  const darkMetal = [
    // Cockpit visor
    preparePartGeometry(new THREE.BoxGeometry(1.75, 0.68, 1.25), {
      pos: [0.15, 2.18, -5.6],
      rot: [0.35, 0, 0.16],
    }),
    // Window strips along both sides
    preparePartGeometry(new THREE.BoxGeometry(3.48, 0.42, 7.6), {
      pos: [0, 1.85, -0.4],
      rot: [-0.05, 0, 0.16],
    }),
    // Detached jet engine turbine resting under wing
    preparePartGeometry(new THREE.CylinderGeometry(0.68, 0.62, 2.4, 9), {
      pos: [3.4, 0.62, -2.5],
      rot: [Math.PI / 2, 0.25, 0],
    }),
    // Torn dark scorched rear cabin opening
    preparePartGeometry(new THREE.CylinderGeometry(1.38, 1.38, 0.5, 10), {
      pos: [-0.15, 1.72, 5.2],
      rot: [Math.PI / 2 - 0.05, 0, 0.16],
    }),
  ];
  b.addPart('dark_details', darkMetal, { color: 0x262d35, roughness: 0.42, metallic: 0.62 });

  // Subtle amber emergency beacon light on fuselage ridge
  const beacon = preparePartGeometry(new THREE.IcosahedronGeometry(0.18, 0), {
    pos: [-0.12, 3.16, -2.1],
  });
  b.addPart('wreck_beacon', beacon, {
    color: 0xff9f1c,
    emissive: 0xff6200,
    roughness: 0.25,
  });

  return b.buildGlbBuffer();
}

const GENERATORS = [
  ['pine_tree', buildPineTree],
  ['rock', buildRock],
  ['bush', buildBush],
  ['survivor', buildSurvivor],
  ['cannibal', buildCannibal],
  ['campfire', buildCampfire],
  ['barricade', buildBarricade],
  ['cabin', buildCabin],
  ['crate', buildCrate],
  ['plane_wreck', buildPlaneWreck],
];

async function main() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
  console.log(`Generating ${GENERATORS.length} procedural glTF 2.0 (.glb) models into ${OUTPUT_DIR}...`);

  for (const [name, fn] of GENERATORS) {
    const buffer = fn();
    const outPath = path.join(OUTPUT_DIR, `${name}.glb`);
    await fs.writeFile(outPath, buffer);
    console.log(`  ✓ ${name}.glb (${(buffer.length / 1024).toFixed(1)} KB)`);
  }

  console.log('All 10 glTF 2.0 (.glb) models generated successfully.');
}

main().catch((err) => {
  console.error('Model generation failed:', err);
  process.exit(1);
});
