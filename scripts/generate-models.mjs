import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUTPUT_DIR = path.resolve(__dirname, '../public/models');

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

function preparePartGeometry(rawGeo, options = {}) {
  const {
    pos = [0, 0, 0],
    rot = [0, 0, 0],
    scale = [1, 1, 1],
    jitter = 0,
    seed = 1,
  } = options;

  const geo = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo.clone();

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
        roughness: materialDef.roughness ?? 0.86,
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
    const nodes = [{ name: this.name, children: [] }];

    const appendBin = (typedArray) => {
      const raw = Buffer.from(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
      const pad = (4 - (raw.length % 4)) % 4;
      const byteOffset = binByteLength;
      binChunks.push(raw);
      if (pad > 0) binChunks.push(Buffer.alloc(pad, 0));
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
        target: 34962,
      });

      const posAccessorIdx = accessors.length;
      accessors.push({
        bufferView: posViewIdx,
        componentType: 5126,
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
        target: 34962,
      });

      const normAccessorIdx = accessors.length;
      accessors.push({
        bufferView: normViewIdx,
        componentType: 5126,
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
            attributes: { POSITION: posAccessorIdx, NORMAL: normAccessorIdx },
            material: matIdx,
            mode: 4,
          },
        ],
      });

      const nodeIdx = nodes.length;
      nodes.push({ name: part.name, mesh: meshIdx });
      nodes[0].children.push(nodeIdx);
      part.geometry.dispose();
    }

    const gltf = {
      asset: { version: '2.0', generator: 'nightfall-3d-survival v2 glb generator' },
      scene: 0,
      scenes: [{ name: this.name, nodes: [0] }],
      nodes,
      meshes,
      materials,
      accessors,
      bufferViews,
      buffers: [{ byteLength: binByteLength }],
    };

    const jsonRaw = Buffer.from(JSON.stringify(gltf), 'utf8');
    const jsonPad = (4 - (jsonRaw.length % 4)) % 4;
    const jsonChunk = jsonPad > 0 ? Buffer.concat([jsonRaw, Buffer.alloc(jsonPad, 0x20)]) : jsonRaw;
    const binChunk = Buffer.concat(binChunks);

    const totalLength = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
    const header = Buffer.alloc(12);
    header.writeUInt32LE(0x46546c67, 0);
    header.writeUInt32LE(2, 4);
    header.writeUInt32LE(totalLength, 8);

    const jsonHeader = Buffer.alloc(8);
    jsonHeader.writeUInt32LE(jsonChunk.length, 0);
    jsonHeader.writeUInt32LE(0x4e4f534a, 4);

    const binHeader = Buffer.alloc(8);
    binHeader.writeUInt32LE(binChunk.length, 0);
    binHeader.writeUInt32LE(0x004e4942, 4);

    return Buffer.concat([header, jsonHeader, jsonChunk, binHeader, binChunk]);
  }
}

/* ============================================================================
 * 18 PROCEDURAL LOW-POLY MODELS (Front facing -Z, grounded at y = 0)
 * ============================================================================ */

function buildPineTree() {
  const b = new GlbModelBuilder('pine_tree');
  const trunkParts = [
    preparePartGeometry(new THREE.CylinderGeometry(0.15, 0.36, 4.0, 7), {
      pos: [0, 1.8, 0],
      jitter: 0.03,
      seed: 101,
    }),
  ];
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.3;
    trunkParts.push(
      preparePartGeometry(new THREE.ConeGeometry(0.18, 1.0, 5), {
        pos: [Math.cos(a) * 0.38, 0.14, Math.sin(a) * 0.38],
        rot: [0, -a, -0.85],
        jitter: 0.02,
        seed: 110 + i,
      })
    );
  }
  b.addPart('trunk', trunkParts, { color: 0x4b3322, roughness: 0.95 });

  // 5 tall layered Pacific Northwest fir tiers
  const tiers = [
    { name: 'foliage_1', r: 2.25, h: 2.5, y: 2.9, color: 0x173b23, seed: 201 },
    { name: 'foliage_2', r: 1.9, h: 2.35, y: 4.3, color: 0x1d492a, seed: 202 },
    { name: 'foliage_3', r: 1.5, h: 2.2, y: 5.6, color: 0x245632, seed: 203 },
    { name: 'foliage_4', r: 1.12, h: 2.0, y: 6.85, color: 0x2b6439, seed: 204 },
    { name: 'foliage_5', r: 0.68, h: 1.7, y: 7.95, color: 0x337341, seed: 205 },
  ];
  tiers.forEach((t, idx) => {
    b.addPart(
      t.name,
      preparePartGeometry(new THREE.ConeGeometry(t.r, t.h, 7), {
        pos: [0, t.y, 0],
        rot: [0, idx * 0.52, 0],
        jitter: 0.13,
        seed: t.seed,
      }),
      { color: t.color, roughness: 0.88 }
    );
  });
  return b.buildGlbBuffer();
}

function buildRock() {
  const b = new GlbModelBuilder('rock');
  b.addPart(
    'boulder_main',
    preparePartGeometry(new THREE.DodecahedronGeometry(1.1, 0), {
      pos: [0, 0.58, 0],
      scale: [1.22, 0.84, 1.08],
      rot: [0.18, 0.4, 0.1],
      jitter: 0.15,
      seed: 301,
    }),
    { color: 0x676d72, roughness: 0.92 }
  );
  b.addPart(
    'boulder_side',
    [
      preparePartGeometry(new THREE.DodecahedronGeometry(0.7, 0), {
        pos: [0.88, 0.35, 0.34],
        scale: [1.02, 0.78, 0.92],
        rot: [0.3, 1.2, 0.2],
        jitter: 0.1,
        seed: 302,
      }),
      preparePartGeometry(new THREE.DodecahedronGeometry(0.56, 0), {
        pos: [-0.74, 0.25, -0.46],
        scale: [1.18, 0.72, 0.9],
        rot: [0.1, 2.1, -0.25],
        jitter: 0.08,
        seed: 303,
      }),
    ],
    { color: 0x545a5f, roughness: 0.95 }
  );
  b.addPart(
    'moss_cap',
    preparePartGeometry(new THREE.DodecahedronGeometry(0.55, 0), {
      pos: [-0.12, 1.1, 0.08],
      scale: [1.32, 0.32, 1.12],
      jitter: 0.05,
      seed: 304,
    }),
    { color: 0x395730, roughness: 0.93 }
  );
  return b.buildGlbBuffer();
}

function buildBush() {
  const b = new GlbModelBuilder('bush');
  b.addPart(
    'foliage_dark',
    [
      preparePartGeometry(new THREE.DodecahedronGeometry(0.65, 0), {
        pos: [0, 0.48, 0],
        scale: [1.24, 0.9, 1.16],
        jitter: 0.08,
        seed: 401,
      }),
      preparePartGeometry(new THREE.DodecahedronGeometry(0.46, 0), {
        pos: [-0.52, 0.36, 0.24],
        scale: [1.06, 0.85, 1.0],
        jitter: 0.07,
        seed: 402,
      }),
    ],
    { color: 0x224c26, roughness: 0.9 }
  );
  b.addPart(
    'foliage_bright',
    [
      preparePartGeometry(new THREE.DodecahedronGeometry(0.48, 0), {
        pos: [0.48, 0.43, -0.2],
        scale: [1.08, 0.88, 1.05],
        jitter: 0.07,
        seed: 403,
      }),
      preparePartGeometry(new THREE.DodecahedronGeometry(0.42, 0), {
        pos: [0.05, 0.74, 0.14],
        scale: [1.1, 0.76, 1.0],
        jitter: 0.06,
        seed: 404,
      }),
    ],
    { color: 0x316a30, roughness: 0.86 }
  );
  const berryPositions = [
    [0.56, 0.6, 0.28], [-0.46, 0.58, 0.46], [0.14, 0.95, -0.18],
    [-0.28, 0.74, -0.46], [0.64, 0.46, -0.35], [-0.64, 0.44, -0.05], [0.25, 0.7, 0.49],
  ];
  b.addPart(
    'berries',
    berryPositions.map((p, idx) =>
      preparePartGeometry(new THREE.IcosahedronGeometry(0.09, 0), { pos: p, seed: 420 + idx })
    ),
    { color: 0xd92b32, roughness: 0.35, emissive: 0x380808 }
  );
  return b.buildGlbBuffer();
}

function buildSurvivor() {
  const b = new GlbModelBuilder('survivor');
  b.addPart(
    'boots',
    [
      preparePartGeometry(new THREE.BoxGeometry(0.18, 0.22, 0.28), { pos: [-0.15, 0.11, -0.03] }),
      preparePartGeometry(new THREE.BoxGeometry(0.18, 0.22, 0.28), { pos: [0.15, 0.11, -0.03] }),
    ],
    { color: 0x2b211b, roughness: 0.92 }
  );
  b.addPart(
    'trousers',
    [
      preparePartGeometry(new THREE.BoxGeometry(0.19, 0.56, 0.2), { pos: [-0.15, 0.48, 0] }),
      preparePartGeometry(new THREE.BoxGeometry(0.19, 0.56, 0.2), { pos: [0.15, 0.48, 0] }),
    ],
    { color: 0x394450, roughness: 0.88 }
  );
  b.addPart(
    'survivor_accent',
    [
      preparePartGeometry(new THREE.BoxGeometry(0.54, 0.62, 0.3), { pos: [0, 1.07, 0] }),
      preparePartGeometry(new THREE.BoxGeometry(0.16, 0.48, 0.16), { pos: [-0.36, 1.06, -0.03], rot: [0.12, 0, 0.1] }),
      preparePartGeometry(new THREE.BoxGeometry(0.16, 0.48, 0.16), { pos: [0.36, 1.06, -0.08], rot: [0.35, 0, -0.1] }),
    ],
    { color: 0xe6e8eb, roughness: 0.8 }
  );
  b.addPart(
    'backpack',
    [
      preparePartGeometry(new THREE.BoxGeometry(0.42, 0.5, 0.24), { pos: [0, 1.1, 0.24] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.1, 0.1, 0.44, 6), { pos: [0, 1.4, 0.24], rot: [0, 0, Math.PI / 2] }),
    ],
    { color: 0x5c4b37, roughness: 0.9 }
  );
  b.addPart(
    'skin',
    [
      preparePartGeometry(new THREE.BoxGeometry(0.32, 0.34, 0.32), { pos: [0, 1.56, -0.02] }),
      preparePartGeometry(new THREE.BoxGeometry(0.13, 0.13, 0.13), { pos: [-0.38, 0.8, -0.08] }),
      preparePartGeometry(new THREE.BoxGeometry(0.13, 0.13, 0.13), { pos: [0.38, 0.84, -0.2] }),
    ],
    { color: 0xdcb08e, roughness: 0.82 }
  );
  b.addPart(
    'beanie',
    preparePartGeometry(new THREE.CylinderGeometry(0.15, 0.2, 0.16, 7), { pos: [0, 1.76, -0.01] }),
    { color: 0x262e36, roughness: 0.9 }
  );
  b.addPart(
    'headlamp',
    preparePartGeometry(new THREE.BoxGeometry(0.1, 0.07, 0.06), { pos: [0, 1.7, -0.19] }),
    { color: 0xfff0c2, emissive: 0x55421a, roughness: 0.3 }
  );
  b.addPart(
    'axe_handle',
    preparePartGeometry(new THREE.CylinderGeometry(0.028, 0.032, 0.72, 6), { pos: [0.4, 0.98, -0.34], rot: [-0.85, 0, 0] }),
    { color: 0x6f4a2d, roughness: 0.88 }
  );
  b.addPart(
    'axe_blade',
    preparePartGeometry(new THREE.BoxGeometry(0.05, 0.18, 0.22), { pos: [0.4, 1.2, -0.58], rot: [-0.85, 0, 0] }),
    { color: 0x9aa4ad, roughness: 0.42, metallic: 0.72 }
  );
  return b.buildGlbBuffer();
}

function buildCannibal() {
  const b = new GlbModelBuilder('cannibal');
  b.addPart(
    'body',
    [
      preparePartGeometry(new THREE.BoxGeometry(0.16, 0.58, 0.16), { pos: [-0.18, 0.3, 0.04], rot: [-0.16, 0, 0.04] }),
      preparePartGeometry(new THREE.BoxGeometry(0.16, 0.58, 0.16), { pos: [0.18, 0.3, 0.04], rot: [-0.16, 0, -0.04] }),
      preparePartGeometry(new THREE.BoxGeometry(0.17, 0.5, 0.18), { pos: [-0.17, 0.72, -0.03], rot: [0.22, 0, 0] }),
      preparePartGeometry(new THREE.BoxGeometry(0.17, 0.5, 0.18), { pos: [0.17, 0.72, -0.03], rot: [0.22, 0, 0] }),
      preparePartGeometry(new THREE.BoxGeometry(0.5, 0.64, 0.28), { pos: [0, 1.18, -0.14], rot: [0.34, 0, 0], jitter: 0.025, seed: 501 }),
      preparePartGeometry(new THREE.BoxGeometry(0.14, 0.68, 0.14), { pos: [-0.36, 1.12, -0.34], rot: [0.85, 0.12, 0.14] }),
      preparePartGeometry(new THREE.BoxGeometry(0.14, 0.68, 0.14), { pos: [0.36, 1.12, -0.34], rot: [0.85, -0.12, -0.14] }),
      preparePartGeometry(new THREE.DodecahedronGeometry(0.22, 0), { pos: [0, 1.62, -0.32], scale: [0.95, 1.1, 1.05], jitter: 0.02, seed: 502 }),
    ],
    { color: 0x7d756d, roughness: 0.9 }
  );
  b.addPart(
    'war_wrap',
    [
      preparePartGeometry(new THREE.CylinderGeometry(0.24, 0.29, 0.34, 7), { pos: [0, 0.88, -0.04], jitter: 0.02, seed: 503 }),
      preparePartGeometry(new THREE.BoxGeometry(0.54, 0.14, 0.32), { pos: [0, 1.32, -0.18], rot: [0.34, 0, 0.18] }),
    ],
    { color: 0x2a1816, roughness: 0.95 }
  );
  b.addPart(
    'bones',
    [
      preparePartGeometry(new THREE.ConeGeometry(0.055, 0.36, 5), { pos: [-0.28, 1.56, -0.08], rot: [-0.3, 0, 0.45] }),
      preparePartGeometry(new THREE.ConeGeometry(0.055, 0.36, 5), { pos: [0.28, 1.56, -0.08], rot: [-0.3, 0, -0.45] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.04, 0.06, 0.85, 6), { pos: [0.42, 1.08, -0.62], rot: [-0.9, 0, 0] }),
    ],
    { color: 0xd9ceba, roughness: 0.78 }
  );
  b.addPart(
    'monster_eyes',
    [
      preparePartGeometry(new THREE.IcosahedronGeometry(0.05, 0), { pos: [-0.085, 1.65, -0.52] }),
      preparePartGeometry(new THREE.IcosahedronGeometry(0.05, 0), { pos: [0.085, 1.65, -0.52] }),
    ],
    { color: 0xff451f, emissive: 0xff220a, roughness: 0.2 }
  );
  return b.buildGlbBuffer();
}

function buildStalker() {
  const b = new GlbModelBuilder('stalker');
  // Lean, deeply crouched predatory shadow-runner
  b.addPart(
    'stalker_body',
    [
      preparePartGeometry(new THREE.BoxGeometry(0.13, 0.56, 0.13), { pos: [-0.16, 0.28, 0.16], rot: [-0.45, 0, 0] }),
      preparePartGeometry(new THREE.BoxGeometry(0.13, 0.56, 0.13), { pos: [0.16, 0.28, 0.16], rot: [-0.45, 0, 0] }),
      preparePartGeometry(new THREE.BoxGeometry(0.14, 0.52, 0.14), { pos: [-0.15, 0.68, 0.0], rot: [0.5, 0, 0] }),
      preparePartGeometry(new THREE.BoxGeometry(0.14, 0.52, 0.14), { pos: [0.15, 0.68, 0.0], rot: [0.5, 0, 0] }),
      preparePartGeometry(new THREE.BoxGeometry(0.38, 0.6, 0.24), { pos: [0, 1.02, -0.26], rot: [0.75, 0, 0], jitter: 0.02, seed: 540 }),
      // Long clawed arms reaching low and forward
      preparePartGeometry(new THREE.BoxGeometry(0.11, 0.78, 0.11), { pos: [-0.28, 0.82, -0.52], rot: [0.45, 0.1, 0.12] }),
      preparePartGeometry(new THREE.BoxGeometry(0.11, 0.78, 0.11), { pos: [0.28, 0.82, -0.52], rot: [0.45, -0.1, -0.12] }),
      preparePartGeometry(new THREE.DodecahedronGeometry(0.19, 0), { pos: [0, 1.32, -0.54], scale: [0.9, 1.0, 1.15], jitter: 0.02, seed: 541 }),
    ],
    { color: 0x3b393c, roughness: 0.92 }
  );
  b.addPart(
    'stalker_claws',
    [
      preparePartGeometry(new THREE.ConeGeometry(0.035, 0.26, 4), { pos: [-0.32, 0.5, -0.74], rot: [-1.1, 0, 0] }),
      preparePartGeometry(new THREE.ConeGeometry(0.035, 0.26, 4), { pos: [0.32, 0.5, -0.74], rot: [-1.1, 0, 0] }),
    ],
    { color: 0xbcb3a4, roughness: 0.75 }
  );
  b.addPart(
    'monster_eyes',
    [
      preparePartGeometry(new THREE.IcosahedronGeometry(0.048, 0), { pos: [-0.075, 1.35, -0.74] }),
      preparePartGeometry(new THREE.IcosahedronGeometry(0.048, 0), { pos: [0.075, 1.35, -0.74] }),
    ],
    { color: 0xffd233, emissive: 0xffaa00, roughness: 0.2 }
  );
  return b.buildGlbBuffer();
}

function buildBrute() {
  const b = new GlbModelBuilder('brute');
  // Massive hulking pale forest mutant abomination
  b.addPart(
    'brute_body',
    [
      preparePartGeometry(new THREE.BoxGeometry(0.32, 0.72, 0.32), { pos: [-0.28, 0.36, 0.04] }),
      preparePartGeometry(new THREE.BoxGeometry(0.32, 0.72, 0.32), { pos: [0.28, 0.36, 0.04] }),
      preparePartGeometry(new THREE.DodecahedronGeometry(0.68, 0), { pos: [0, 1.18, -0.06], scale: [1.18, 1.05, 0.85], jitter: 0.05, seed: 560 }),
      // Hulking upper shoulders
      preparePartGeometry(new THREE.DodecahedronGeometry(0.42, 0), { pos: [-0.55, 1.54, -0.12], jitter: 0.04, seed: 561 }),
      preparePartGeometry(new THREE.DodecahedronGeometry(0.42, 0), { pos: [0.55, 1.54, -0.12], jitter: 0.04, seed: 562 }),
      // Massive heavy slamming arms
      preparePartGeometry(new THREE.BoxGeometry(0.32, 0.98, 0.32), { pos: [-0.72, 1.02, -0.34], rot: [0.42, 0, 0.14], jitter: 0.03, seed: 563 }),
      preparePartGeometry(new THREE.BoxGeometry(0.32, 0.98, 0.32), { pos: [0.72, 1.02, -0.34], rot: [0.42, 0, -0.14], jitter: 0.03, seed: 564 }),
      // Deformed low-set head
      preparePartGeometry(new THREE.DodecahedronGeometry(0.3, 0), { pos: [0, 1.66, -0.45], scale: [1.05, 0.95, 1.1], jitter: 0.03, seed: 565 }),
    ],
    { color: 0x8f7e75, roughness: 0.88 }
  );
  // Dark scarred chitin / back bone ridges
  b.addPart(
    'brute_spines',
    [
      preparePartGeometry(new THREE.ConeGeometry(0.11, 0.56, 5), { pos: [0, 1.92, 0.14], rot: [-0.45, 0, 0] }),
      preparePartGeometry(new THREE.ConeGeometry(0.095, 0.48, 5), { pos: [-0.26, 1.82, 0.12], rot: [-0.4, 0, 0.35] }),
      preparePartGeometry(new THREE.ConeGeometry(0.095, 0.48, 5), { pos: [0.26, 1.82, 0.12], rot: [-0.4, 0, -0.35] }),
      preparePartGeometry(new THREE.ConeGeometry(0.085, 0.44, 5), { pos: [0, 1.48, 0.46], rot: [-0.95, 0, 0] }),
    ],
    { color: 0x3b2220, roughness: 0.9 }
  );
  b.addPart(
    'monster_eyes',
    [
      preparePartGeometry(new THREE.IcosahedronGeometry(0.072, 0), { pos: [-0.11, 1.69, -0.74] }),
      preparePartGeometry(new THREE.IcosahedronGeometry(0.072, 0), { pos: [0.11, 1.69, -0.74] }),
    ],
    { color: 0xff6b14, emissive: 0xff3b00, roughness: 0.2 }
  );
  return b.buildGlbBuffer();
}

function buildCampfire() {
  const b = new GlbModelBuilder('campfire');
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
  b.addPart('ash_bed', preparePartGeometry(new THREE.CylinderGeometry(0.84, 0.9, 0.08, 10), { pos: [0, 0.04, 0] }), { color: 0x262220, roughness: 0.98 });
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
  b.addPart(
    'campfire_embers',
    [
      preparePartGeometry(new THREE.DodecahedronGeometry(0.32, 0), { pos: [0, 0.2, 0], scale: [1.3, 0.55, 1.3], jitter: 0.04, seed: 640 }),
      preparePartGeometry(new THREE.ConeGeometry(0.26, 0.48, 6), { pos: [0, 0.42, 0], jitter: 0.04, seed: 641 }),
    ],
    { color: 0xff8c1a, emissive: 0xff4b08, roughness: 0.4 }
  );
  return b.buildGlbBuffer();
}

function buildBarricade() {
  const b = new GlbModelBuilder('barricade');
  const stakes = [];
  for (let i = -3; i <= 3; i++) {
    const h = 2.25 + (Math.abs(i) % 2) * 0.26;
    stakes.push(
      preparePartGeometry(new THREE.CylinderGeometry(0.14, 0.17, h, 6), {
        pos: [i * 0.39, h * 0.5 - 0.1, (i % 2) * 0.04],
        jitter: 0.02,
        seed: 700 + i + 10,
      }),
      preparePartGeometry(new THREE.ConeGeometry(0.145, 0.45, 6), {
        pos: [i * 0.39, h + 0.12, (i % 2) * 0.04],
      })
    );
  }
  b.addPart('stakes', stakes, { color: 0x6b4a2e, roughness: 0.9 });
  b.addPart(
    'braces',
    [
      preparePartGeometry(new THREE.CylinderGeometry(0.085, 0.085, 2.85, 6), { pos: [0, 0.72, 0.18], rot: [0, 0, Math.PI / 2] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.085, 0.085, 2.85, 6), { pos: [0, 1.65, 0.18], rot: [0, 0, Math.PI / 2] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.095, 0.11, 1.85, 6), { pos: [-0.88, 0.76, 0.68], rot: [-0.62, 0, 0] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.095, 0.11, 1.85, 6), { pos: [0.88, 0.76, 0.68], rot: [-0.62, 0, 0] }),
    ],
    { color: 0x4c331e, roughness: 0.93 }
  );
  b.addPart(
    'spikes',
    [-0.95, 0, 0.95].map((xPos, idx) =>
      preparePartGeometry(new THREE.ConeGeometry(0.09, 1.15, 5), { pos: [xPos, 1.05, -0.5], rot: [-1.18, 0, 0], seed: 730 + idx })
    ),
    { color: 0x825f3e, roughness: 0.86 }
  );
  return b.buildGlbBuffer();
}

function buildGate() {
  const b = new GlbModelBuilder('gate');
  // Sturdy left/right gateway pillars + overhead arch lintel
  b.addPart(
    'gate_frame',
    [
      preparePartGeometry(new THREE.CylinderGeometry(0.22, 0.25, 3.0, 7), { pos: [-1.42, 1.45, 0] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.22, 0.25, 3.0, 7), { pos: [1.42, 1.45, 0] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.18, 0.18, 3.35, 7), { pos: [0, 2.75, 0], rot: [0, 0, Math.PI / 2] }),
      preparePartGeometry(new THREE.ConeGeometry(0.23, 0.55, 6), { pos: [-1.42, 3.15, 0] }),
      preparePartGeometry(new THREE.ConeGeometry(0.23, 0.55, 6), { pos: [1.42, 3.15, 0] }),
    ],
    { color: 0x523721, roughness: 0.92 }
  );
  // Movable inner timber gate leaf (named 'gate_door' so client animates open/close!)
  const doorPlanks = [];
  for (let i = -2; i <= 2; i++) {
    doorPlanks.push(
      preparePartGeometry(new THREE.BoxGeometry(0.42, 2.25, 0.14), { pos: [i * 0.45, 1.18, 0] })
    );
  }
  doorPlanks.push(
    preparePartGeometry(new THREE.BoxGeometry(2.45, 0.2, 0.22), { pos: [0, 0.65, 0.04] }),
    preparePartGeometry(new THREE.BoxGeometry(2.45, 0.2, 0.22), { pos: [0, 1.75, 0.04] })
  );
  b.addPart('gate_door', doorPlanks, { color: 0x7a5534, roughness: 0.88 });
  return b.buildGlbBuffer();
}

function buildWatchtower() {
  const b = new GlbModelBuilder('watchtower');
  const posts = [];
  const pX = 1.65;
  const pZ = 1.65;
  for (const sx of [-pX, pX]) {
    for (const sz of [-pZ, pZ]) {
      posts.push(preparePartGeometry(new THREE.CylinderGeometry(0.16, 0.2, 6.2, 7), { pos: [sx, 3.0, sz] }));
    }
  }
  // Diagonal structural cross braces
  posts.push(
    preparePartGeometry(new THREE.BoxGeometry(0.14, 4.4, 0.14), { pos: [-pX, 1.9, 0], rot: [0.62, 0, 0] }),
    preparePartGeometry(new THREE.BoxGeometry(0.14, 4.4, 0.14), { pos: [pX, 1.9, 0], rot: [-0.62, 0, 0] }),
    preparePartGeometry(new THREE.BoxGeometry(4.4, 0.14, 0.14), { pos: [0, 1.9, -pZ], rot: [0, 0, 0.62] })
  );
  b.addPart('tower_frame', posts, { color: 0x523722, roughness: 0.92 });

  // Elevated sniper platform deck at y = 3.85 + waist railings + climbing ramp on +Z
  const deck = [
    preparePartGeometry(new THREE.BoxGeometry(3.85, 0.26, 3.85), { pos: [0, 3.74, 0] }),
    // Railings on 3 sides (open on +Z where ramp arrives)
    preparePartGeometry(new THREE.BoxGeometry(3.8, 0.14, 0.14), { pos: [0, 4.75, -pZ] }),
    preparePartGeometry(new THREE.BoxGeometry(0.14, 0.14, 3.8), { pos: [-pX, 4.75, 0] }),
    preparePartGeometry(new THREE.BoxGeometry(0.14, 0.14, 3.8), { pos: [pX, 4.75, 0] }),
    // Walkable angled wooden ramp leading from ground (z=+5.2) up to platform (z=+1.6)
    preparePartGeometry(new THREE.BoxGeometry(1.45, 0.22, 5.4), { pos: [0, 1.88, 3.55], rot: [0.74, 0, 0] }),
  ];
  b.addPart('tower_deck', deck, { color: 0x765233, roughness: 0.89 });

  // Pitched lookout shelter roof
  b.addPart(
    'tower_roof',
    [
      preparePartGeometry(new THREE.ConeGeometry(3.1, 1.65, 4), { pos: [0, 6.75, 0], rot: [0, Math.PI / 4, 0] }),
    ],
    { color: 0x3b281b, roughness: 0.94 }
  );

  // Hanging beacon lantern on front rail
  b.addPart(
    'tower_lantern',
    preparePartGeometry(new THREE.BoxGeometry(0.28, 0.36, 0.28), { pos: [0, 5.55, -pZ - 0.15] }),
    { color: 0xffd07a, emissive: 0xe58516, roughness: 0.25 }
  );
  return b.buildGlbBuffer();
}

function buildCabin() {
  const b = new GlbModelBuilder('cabin');
  b.addPart('foundation', preparePartGeometry(new THREE.BoxGeometry(4.2, 0.34, 3.8), { pos: [0, 0.12, 0] }), { color: 0x46301f, roughness: 0.94 });
  const wallLogs = [];
  for (let row = 0; row < 7; row++) {
    const y = 0.42 + row * 0.28;
    wallLogs.push(
      preparePartGeometry(new THREE.CylinderGeometry(0.145, 0.145, 4.3, 6), { pos: [0, y, 1.72], rot: [0, 0, Math.PI / 2] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.145, 0.145, 3.9, 6), { pos: [-1.92, y, 0], rot: [Math.PI / 2, 0, 0] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.145, 0.145, 3.9, 6), { pos: [1.92, y, 0], rot: [Math.PI / 2, 0, 0] })
    );
    if (row < 6) {
      wallLogs.push(
        preparePartGeometry(new THREE.CylinderGeometry(0.14, 0.14, 1.35, 6), { pos: [-1.42, y, -1.72], rot: [0, 0, Math.PI / 2] }),
        preparePartGeometry(new THREE.CylinderGeometry(0.14, 0.14, 1.35, 6), { pos: [1.42, y, -1.72], rot: [0, 0, Math.PI / 2] })
      );
    } else {
      wallLogs.push(
        preparePartGeometry(new THREE.CylinderGeometry(0.145, 0.145, 4.3, 6), { pos: [0, y, -1.72], rot: [0, 0, Math.PI / 2] })
      );
    }
  }
  b.addPart('log_walls', wallLogs, { color: 0x6f4b2e, roughness: 0.9 });
  b.addPart(
    'roof',
    [
      preparePartGeometry(new THREE.BoxGeometry(2.75, 0.18, 4.45), { pos: [-1.18, 2.86, 0], rot: [0, 0, 0.56] }),
      preparePartGeometry(new THREE.BoxGeometry(2.75, 0.18, 4.45), { pos: [1.18, 2.86, 0], rot: [0, 0, -0.56] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.14, 0.14, 4.6, 6), { pos: [0, 3.55, 0], rot: [Math.PI / 2, 0, 0] }),
      preparePartGeometry(new THREE.ConeGeometry(2.0, 1.25, 4), { pos: [0, 2.88, 1.72], rot: [0, Math.PI / 4, 0], scale: [1.4, 1.0, 0.14] }),
    ],
    { color: 0x3b281b, roughness: 0.94 }
  );
  b.addPart('cabin_lantern', preparePartGeometry(new THREE.BoxGeometry(0.26, 0.34, 0.26), { pos: [0.9, 2.05, -1.35] }), { color: 0xffc86b, emissive: 0xd97706, roughness: 0.3 });
  b.addPart('bedroll', preparePartGeometry(new THREE.BoxGeometry(1.15, 0.22, 1.9), { pos: [-0.95, 0.4, 0.4] }), { color: 0x7a382c, roughness: 0.92 });
  return b.buildGlbBuffer();
}

function buildSpikeTrap() {
  const b = new GlbModelBuilder('spike_trap');
  b.addPart(
    'trap_base',
    [
      preparePartGeometry(new THREE.BoxGeometry(2.1, 0.14, 0.22), { pos: [0, 0.08, -0.75] }),
      preparePartGeometry(new THREE.BoxGeometry(2.1, 0.14, 0.22), { pos: [0, 0.08, 0.75] }),
      preparePartGeometry(new THREE.BoxGeometry(0.22, 0.14, 1.7), { pos: [-0.92, 0.08, 0] }),
      preparePartGeometry(new THREE.BoxGeometry(0.22, 0.14, 1.7), { pos: [0.92, 0.08, 0] }),
    ],
    { color: 0x4b3320, roughness: 0.94 }
  );
  const spikes = [];
  for (let gx = -1; gx <= 1; gx++) {
    for (let gz = -1; gz <= 1; gz++) {
      spikes.push(
        preparePartGeometry(new THREE.ConeGeometry(0.11, 0.88, 5), {
          pos: [gx * 0.55, 0.44, gz * 0.46],
          rot: [(gz * 0.15) - 0.12, 0, gx * 0.1],
        })
      );
    }
  }
  b.addPart('trap_spikes', spikes, { color: 0x87613e, roughness: 0.84 });
  return b.buildGlbBuffer();
}

function buildTorchStand() {
  const b = new GlbModelBuilder('torch_stand');
  b.addPart(
    'stand_post',
    [
      preparePartGeometry(new THREE.CylinderGeometry(0.085, 0.12, 2.55, 6), { pos: [0, 1.25, 0] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.055, 0.07, 1.05, 5), { pos: [0.34, 0.42, 0], rot: [0, 0, 0.65] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.055, 0.07, 1.05, 5), { pos: [-0.34, 0.42, 0], rot: [0, 0, -0.65] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.055, 0.07, 1.05, 5), { pos: [0, 0.42, 0.34], rot: [-0.65, 0, 0] }),
    ],
    { color: 0x543822, roughness: 0.92 }
  );
  b.addPart(
    'brazier_bowl',
    preparePartGeometry(new THREE.CylinderGeometry(0.36, 0.18, 0.34, 7), { pos: [0, 2.58, 0] }),
    { color: 0x2d3238, roughness: 0.5, metallic: 0.72 }
  );
  b.addPart(
    'campfire_embers',
    preparePartGeometry(new THREE.DodecahedronGeometry(0.24, 0), { pos: [0, 2.74, 0], scale: [1.15, 0.7, 1.15] }),
    { color: 0xff8c1a, emissive: 0xff4b08, roughness: 0.35 }
  );
  return b.buildGlbBuffer();
}

function buildCrate() {
  const b = new GlbModelBuilder('crate');
  b.addPart(
    'crate_body',
    [
      preparePartGeometry(new THREE.BoxGeometry(1.06, 0.68, 0.84), { pos: [0, 0.36, 0] }),
      preparePartGeometry(new THREE.BoxGeometry(1.1, 0.14, 0.88), { pos: [0, 0.74, 0] }),
    ],
    { color: 0xc98224, roughness: 0.76, metallic: 0.08 }
  );
  const trim = [];
  for (const sx of [-0.52, 0.52]) {
    for (const sz of [-0.41, 0.41]) {
      trim.push(preparePartGeometry(new THREE.BoxGeometry(0.1, 0.76, 0.1), { pos: [sx, 0.38, sz] }));
    }
  }
  b.addPart('metal_trim', trim, { color: 0x2c3238, roughness: 0.48, metallic: 0.65 });
  b.addPart(
    'emblem',
    [
      preparePartGeometry(new THREE.BoxGeometry(0.38, 0.04, 0.12), { pos: [0, 0.83, 0] }),
      preparePartGeometry(new THREE.BoxGeometry(0.12, 0.04, 0.38), { pos: [0, 0.83, 0] }),
    ],
    { color: 0xd93529, roughness: 0.6 }
  );
  return b.buildGlbBuffer();
}

function buildPlaneWreck() {
  const b = new GlbModelBuilder('plane_wreck');
  b.addPart(
    'fuselage',
    [
      preparePartGeometry(new THREE.CylinderGeometry(1.65, 1.75, 10.6, 10), { pos: [0, 1.48, 0], rot: [Math.PI / 2 - 0.05, 0, 0.16], jitter: 0.04, seed: 901 }),
      preparePartGeometry(new THREE.ConeGeometry(1.65, 3.6, 10), { pos: [0.26, 1.28, -7.0], rot: [-Math.PI / 2 - 0.05, 0, 0.16], jitter: 0.03, seed: 902 }),
      preparePartGeometry(new THREE.BoxGeometry(6.2, 0.34, 2.8), { pos: [4.1, 0.92, -0.5], rot: [0.06, -0.24, -0.22], jitter: 0.05, seed: 903 }),
      preparePartGeometry(new THREE.BoxGeometry(2.6, 0.32, 2.3), { pos: [-2.4, 1.38, -0.9], rot: [-0.04, 0.18, 0.28], jitter: 0.05, seed: 904 }),
    ],
    { color: 0xc9d1d8, roughness: 0.52, metallic: 0.38 }
  );
  b.addPart(
    'tail_livery',
    [
      preparePartGeometry(new THREE.BoxGeometry(0.28, 3.4, 2.4), { pos: [-0.42, 3.4, 4.2], rot: [-0.28, 0, 0.16] }),
      preparePartGeometry(new THREE.BoxGeometry(3.8, 0.2, 1.15), { pos: [-0.2, 2.25, 4.55], rot: [0.05, 0, 0.16] }),
    ],
    { color: 0xb5372b, roughness: 0.58, metallic: 0.28 }
  );
  b.addPart(
    'dark_details',
    [
      preparePartGeometry(new THREE.BoxGeometry(1.75, 0.68, 1.25), { pos: [0.15, 2.18, -5.6], rot: [0.35, 0, 0.16] }),
      preparePartGeometry(new THREE.BoxGeometry(3.48, 0.42, 7.6), { pos: [0, 1.85, -0.4], rot: [-0.05, 0, 0.16] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.68, 0.62, 2.4, 9), { pos: [3.4, 0.62, -2.5], rot: [Math.PI / 2, 0.25, 0] }),
      preparePartGeometry(new THREE.CylinderGeometry(1.38, 1.38, 0.5, 10), { pos: [-0.15, 1.72, 5.2], rot: [Math.PI / 2 - 0.05, 0, 0.16] }),
    ],
    { color: 0x262d35, roughness: 0.42, metallic: 0.62 }
  );
  b.addPart('wreck_beacon', preparePartGeometry(new THREE.IcosahedronGeometry(0.18, 0), { pos: [-0.12, 3.16, -2.1] }), { color: 0xff9f1c, emissive: 0xff6200, roughness: 0.25 });
  return b.buildGlbBuffer();
}

function buildTent() {
  const b = new GlbModelBuilder('tent');
  // Weathered olive-tan expedition A-frame tent
  b.addPart(
    'canvas',
    [
      preparePartGeometry(new THREE.BoxGeometry(0.1, 2.25, 3.2), { pos: [-0.72, 0.96, 0], rot: [0, 0, -0.62] }),
      preparePartGeometry(new THREE.BoxGeometry(0.1, 2.25, 3.2), { pos: [0.72, 0.96, 0], rot: [0, 0, 0.62] }),
      preparePartGeometry(new THREE.ConeGeometry(1.55, 1.9, 4), { pos: [0, 0.95, 1.54], rot: [0, Math.PI / 4, 0], scale: [1.3, 1.0, 0.08] }),
    ],
    { color: 0x8f7d58, roughness: 0.92 }
  );
  b.addPart(
    'tent_poles',
    [
      preparePartGeometry(new THREE.CylinderGeometry(0.05, 0.05, 3.5, 5), { pos: [0, 1.88, 0], rot: [Math.PI / 2, 0, 0] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.05, 0.06, 1.95, 5), { pos: [0, 0.96, -1.6] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.05, 0.06, 1.95, 5), { pos: [0, 0.96, 1.6] }),
    ],
    { color: 0x4a3320, roughness: 0.94 }
  );
  b.addPart(
    'sleeping_bag',
    preparePartGeometry(new THREE.BoxGeometry(1.0, 0.18, 2.1), { pos: [0.1, 0.1, 0.2] }),
    { color: 0x3b586e, roughness: 0.9 }
  );
  return b.buildGlbBuffer();
}

function buildCaveArch() {
  const b = new GlbModelBuilder('cave_arch');
  // Towering jagged granite cavern portal + dark abyss interior
  const rocks = [
    preparePartGeometry(new THREE.DodecahedronGeometry(2.7, 0), { pos: [-3.4, 2.1, 0], scale: [1.0, 1.55, 1.3], jitter: 0.32, seed: 951 }),
    preparePartGeometry(new THREE.DodecahedronGeometry(2.7, 0), { pos: [3.4, 2.1, 0], scale: [1.0, 1.55, 1.3], jitter: 0.32, seed: 952 }),
    preparePartGeometry(new THREE.DodecahedronGeometry(3.2, 0), { pos: [0, 5.1, 0.4], scale: [1.65, 0.85, 1.35], jitter: 0.38, seed: 953 }),
    preparePartGeometry(new THREE.DodecahedronGeometry(3.6, 0), { pos: [0, 2.8, 3.4], scale: [1.55, 1.35, 1.1], jitter: 0.35, seed: 954 }),
  ];
  b.addPart('cave_cliff', rocks, { color: 0x454a4f, roughness: 0.95 });

  // Pitch-black cave mouth interior
  b.addPart(
    'cave_void',
    preparePartGeometry(new THREE.BoxGeometry(4.6, 4.2, 1.6), { pos: [0, 2.0, 1.35] }),
    { color: 0x050608, roughness: 1.0 }
  );

  // Warning bone totems flanking cave entrance
  b.addPart(
    'cave_totems',
    [
      preparePartGeometry(new THREE.CylinderGeometry(0.08, 0.1, 2.3, 6), { pos: [-3.2, 1.15, -2.6], rot: [0.1, 0, -0.08] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.08, 0.1, 2.3, 6), { pos: [3.2, 1.15, -2.6], rot: [0.08, 0, 0.12] }),
      preparePartGeometry(new THREE.DodecahedronGeometry(0.24, 0), { pos: [-3.28, 2.38, -2.52] }),
      preparePartGeometry(new THREE.DodecahedronGeometry(0.24, 0), { pos: [3.32, 2.38, -2.52] }),
    ],
    { color: 0xd9ceba, roughness: 0.82 }
  );

  // Eerie crimson cave warning ember
  b.addPart(
    'cave_glow',
    [
      preparePartGeometry(new THREE.IcosahedronGeometry(0.14, 0), { pos: [-3.28, 2.42, -2.72] }),
      preparePartGeometry(new THREE.IcosahedronGeometry(0.14, 0), { pos: [3.32, 2.42, -2.72] }),
    ],
    { color: 0xff451f, emissive: 0xff220a, roughness: 0.2 }
  );
  return b.buildGlbBuffer();
}

const GENERATORS = [
  ['pine_tree', buildPineTree],
  ['rock', buildRock],
  ['bush', buildBush],
  ['survivor', buildSurvivor],
  ['cannibal', buildCannibal],
  ['stalker', buildStalker],
  ['brute', buildBrute],
  ['campfire', buildCampfire],
  ['barricade', buildBarricade],
  ['gate', buildGate],
  ['watchtower', buildWatchtower],
  ['cabin', buildCabin],
  ['spike_trap', buildSpikeTrap],
  ['torch_stand', buildTorchStand],
  ['crate', buildCrate],
  ['plane_wreck', buildPlaneWreck],
  ['tent', buildTent],
  ['cave_arch', buildCaveArch],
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

  console.log(`All ${GENERATORS.length} glTF 2.0 (.glb) models generated successfully.`);
}

main().catch((err) => {
  console.error('Model generation failed:', err);
  process.exit(1);
});
