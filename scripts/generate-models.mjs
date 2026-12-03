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
        roughness: materialDef.roughness ?? 0.92,
        metallic: materialDef.metallic ?? 0.0,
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
  // Tall dark faceted conifer trunk with angular root buttresses
  const trunkParts = [
    preparePartGeometry(new THREE.CylinderGeometry(0.14, 0.34, 4.3, 6), {
      pos: [0, 2.0, 0],
      jitter: 0.025,
      seed: 101,
    }),
  ];
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.35;
    trunkParts.push(
      preparePartGeometry(new THREE.ConeGeometry(0.17, 1.05, 5), {
        pos: [Math.cos(a) * 0.36, 0.14, Math.sin(a) * 0.36],
        rot: [0, -a, -0.88],
        jitter: 0.02,
        seed: 110 + i,
      })
    );
  }
  b.addPart('trunk', trunkParts, { color: 0x4a3327, roughness: 0.94, metallic: 0.0 });

  // 5 tall, slightly offset angular low-poly pine tiers in muted cool pine greens (#243D30 -> #3B5738)
  const tiers = [
    { name: 'foliage_1', r: 2.35, h: 2.65, y: 3.15, ox: 0.08, oz: -0.05, tiltX: 0.04, tiltZ: -0.03, color: 0x243d30, seed: 201 },
    { name: 'foliage_2', r: 1.98, h: 2.55, y: 4.65, ox: -0.07, oz: 0.06, tiltX: -0.03, tiltZ: 0.04, color: 0x294433, seed: 202 },
    { name: 'foliage_3', r: 1.58, h: 2.4, y: 6.05, ox: 0.06, oz: 0.05, tiltX: 0.03, tiltZ: -0.02, color: 0x2f4b35, seed: 203 },
    { name: 'foliage_4', r: 1.18, h: 2.2, y: 7.35, ox: -0.05, oz: -0.04, tiltX: -0.02, tiltZ: 0.03, color: 0x355237, seed: 204 },
    { name: 'foliage_5', r: 0.74, h: 1.95, y: 8.55, ox: 0.03, oz: 0.02, tiltX: 0.02, tiltZ: -0.02, color: 0x3b5738, seed: 205 },
  ];
  tiers.forEach((t, idx) => {
    b.addPart(
      t.name,
      preparePartGeometry(new THREE.ConeGeometry(t.r, t.h, 6), {
        pos: [t.ox, t.y, t.oz],
        rot: [t.tiltX, idx * 0.62, t.tiltZ],
        jitter: 0.14,
        seed: t.seed,
      }),
      { color: t.color, roughness: 0.92, metallic: 0.0 }
    );
  });
  return b.buildGlbBuffer();
}

function buildRock() {
  const b = new GlbModelBuilder('rock');
  // Cool slate-grey faceted boulder cluster (#5A5F72) matching reference shadows & crisp planes
  b.addPart(
    'boulder_main',
    preparePartGeometry(new THREE.DodecahedronGeometry(1.12, 0), {
      pos: [0, 0.56, 0],
      scale: [1.28, 0.82, 1.1],
      rot: [0.2, 0.45, 0.12],
      jitter: 0.14,
      seed: 301,
    }),
    { color: 0x5a5f72, roughness: 0.92, metallic: 0.0 }
  );
  b.addPart(
    'boulder_side',
    [
      preparePartGeometry(new THREE.DodecahedronGeometry(0.74, 0), {
        pos: [0.92, 0.34, 0.36],
        scale: [1.08, 0.76, 0.94],
        rot: [0.32, 1.25, 0.22],
        jitter: 0.1,
        seed: 302,
      }),
      preparePartGeometry(new THREE.DodecahedronGeometry(0.58, 0), {
        pos: [-0.76, 0.24, -0.48],
        scale: [1.22, 0.7, 0.92],
        rot: [0.12, 2.15, -0.24],
        jitter: 0.08,
        seed: 303,
      }),
    ],
    { color: 0x4d5266, roughness: 0.94, metallic: 0.0 }
  );
  b.addPart(
    'boulder_accent',
    preparePartGeometry(new THREE.DodecahedronGeometry(0.48, 0), {
      pos: [-0.28, 0.94, 0.18],
      scale: [1.18, 0.45, 0.98],
      rot: [0.15, 0.8, -0.18],
      jitter: 0.06,
      seed: 304,
    }),
    { color: 0x676d82, roughness: 0.9, metallic: 0.0 }
  );
  return b.buildGlbBuffer();
}

function buildBush() {
  const b = new GlbModelBuilder('bush');
  b.addPart(
    'foliage_dark',
    [
      preparePartGeometry(new THREE.DodecahedronGeometry(0.64, 0), {
        pos: [0, 0.46, 0],
        scale: [1.24, 0.88, 1.14],
        jitter: 0.08,
        seed: 401,
      }),
      preparePartGeometry(new THREE.DodecahedronGeometry(0.46, 0), {
        pos: [-0.52, 0.34, 0.24],
        scale: [1.06, 0.82, 1.0],
        jitter: 0.07,
        seed: 402,
      }),
    ],
    { color: 0x264031, roughness: 0.92, metallic: 0.0 }
  );
  b.addPart(
    'foliage_bright',
    [
      preparePartGeometry(new THREE.DodecahedronGeometry(0.48, 0), {
        pos: [0.48, 0.42, -0.2],
        scale: [1.08, 0.86, 1.04],
        jitter: 0.07,
        seed: 403,
      }),
      preparePartGeometry(new THREE.DodecahedronGeometry(0.42, 0), {
        pos: [0.05, 0.72, 0.14],
        scale: [1.1, 0.74, 1.0],
        jitter: 0.06,
        seed: 404,
      }),
    ],
    { color: 0x365437, roughness: 0.9, metallic: 0.0 }
  );
  // Vivid matte orange-red foreground berry accents (#E04819)
  const berryPositions = [
    [0.56, 0.6, 0.28], [-0.46, 0.58, 0.46], [0.14, 0.95, -0.18],
    [-0.28, 0.74, -0.46], [0.64, 0.46, -0.35], [-0.64, 0.44, -0.05], [0.25, 0.7, 0.49],
    [0.02, 0.84, 0.36], [-0.52, 0.52, -0.26],
  ];
  b.addPart(
    'berries',
    berryPositions.map((p, idx) =>
      preparePartGeometry(new THREE.IcosahedronGeometry(0.095, 0), { pos: p, seed: 420 + idx })
    ),
    { color: 0xe64f1c, roughness: 0.86, metallic: 0.0, emissive: 0x330d03 }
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
    { color: 0x382a22, roughness: 0.93, metallic: 0.0 }
  );
  b.addPart(
    'trousers',
    [
      preparePartGeometry(new THREE.BoxGeometry(0.19, 0.56, 0.2), { pos: [-0.15, 0.48, 0] }),
      preparePartGeometry(new THREE.BoxGeometry(0.19, 0.56, 0.2), { pos: [0.15, 0.48, 0] }),
    ],
    { color: 0x544439, roughness: 0.92, metallic: 0.0 }
  );
  b.addPart(
    'survivor_accent',
    [
      preparePartGeometry(new THREE.BoxGeometry(0.54, 0.62, 0.3), { pos: [0, 1.07, 0] }),
      preparePartGeometry(new THREE.BoxGeometry(0.16, 0.48, 0.16), { pos: [-0.36, 1.06, -0.03], rot: [0.12, 0, 0.1] }),
      preparePartGeometry(new THREE.BoxGeometry(0.16, 0.48, 0.16), { pos: [0.36, 1.06, -0.08], rot: [0.35, 0, -0.1] }),
    ],
    { color: 0xe6e8eb, roughness: 0.9, metallic: 0.0 }
  );
  // Warm burnt-orange expedition pack + bedroll (inspired by reference ranger)
  b.addPart(
    'backpack',
    [
      preparePartGeometry(new THREE.BoxGeometry(0.44, 0.52, 0.24), { pos: [0, 1.1, 0.24] }),
    ],
    { color: 0xc8552d, roughness: 0.9, metallic: 0.0 }
  );
  b.addPart(
    'pack_bedroll',
    [
      preparePartGeometry(new THREE.CylinderGeometry(0.095, 0.095, 0.48, 6), { pos: [0, 0.82, 0.29], rot: [0, 0, Math.PI / 2] }),
    ],
    { color: 0x9b9182, roughness: 0.93, metallic: 0.0 }
  );
  b.addPart(
    'skin',
    [
      preparePartGeometry(new THREE.BoxGeometry(0.32, 0.34, 0.32), { pos: [0, 1.56, -0.02] }),
      preparePartGeometry(new THREE.BoxGeometry(0.13, 0.13, 0.13), { pos: [-0.38, 0.8, -0.08] }),
      preparePartGeometry(new THREE.BoxGeometry(0.13, 0.13, 0.13), { pos: [0.38, 0.84, -0.2] }),
    ],
    { color: 0xd9ac8b, roughness: 0.88, metallic: 0.0 }
  );
  b.addPart(
    'beanie',
    preparePartGeometry(new THREE.CylinderGeometry(0.15, 0.2, 0.17, 7), { pos: [0, 1.76, -0.01] }),
    { color: 0x3b3338, roughness: 0.93, metallic: 0.0 }
  );
  b.addPart(
    'headlamp',
    preparePartGeometry(new THREE.BoxGeometry(0.1, 0.07, 0.06), { pos: [0, 1.7, -0.19] }),
    { color: 0xfff2a6, emissive: 0xffb042, roughness: 0.4, metallic: 0.0 }
  );
  b.addPart(
    'axe_handle',
    preparePartGeometry(new THREE.CylinderGeometry(0.028, 0.032, 0.72, 6), { pos: [0.4, 0.98, -0.34], rot: [-0.85, 0, 0] }),
    { color: 0x724e35, roughness: 0.91, metallic: 0.0 }
  );
  // Metal prop exception: steel axe blade
  b.addPart(
    'axe_blade',
    preparePartGeometry(new THREE.BoxGeometry(0.05, 0.18, 0.22), { pos: [0.4, 1.2, -0.58], rot: [-0.85, 0, 0] }),
    { color: 0x9aa6b5, roughness: 0.38, metallic: 0.8 }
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
    { color: 0x777176, roughness: 0.92, metallic: 0.0 }
  );
  b.addPart(
    'war_wrap',
    [
      preparePartGeometry(new THREE.CylinderGeometry(0.24, 0.29, 0.34, 7), { pos: [0, 0.88, -0.04], jitter: 0.02, seed: 503 }),
      preparePartGeometry(new THREE.BoxGeometry(0.54, 0.14, 0.32), { pos: [0, 1.32, -0.18], rot: [0.34, 0, 0.18] }),
    ],
    { color: 0x322227, roughness: 0.94, metallic: 0.0 }
  );
  b.addPart(
    'bones',
    [
      preparePartGeometry(new THREE.ConeGeometry(0.055, 0.36, 5), { pos: [-0.28, 1.56, -0.08], rot: [-0.3, 0, 0.45] }),
      preparePartGeometry(new THREE.ConeGeometry(0.055, 0.36, 5), { pos: [0.28, 1.56, -0.08], rot: [-0.3, 0, -0.45] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.04, 0.06, 0.85, 6), { pos: [0.42, 1.08, -0.62], rot: [-0.9, 0, 0] }),
    ],
    { color: 0xd9cebe, roughness: 0.88, metallic: 0.0 }
  );
  b.addPart(
    'monster_eyes',
    [
      preparePartGeometry(new THREE.IcosahedronGeometry(0.05, 0), { pos: [-0.085, 1.65, -0.52] }),
      preparePartGeometry(new THREE.IcosahedronGeometry(0.05, 0), { pos: [0.085, 1.65, -0.52] }),
    ],
    { color: 0xff5a22, emissive: 0xff2b0a, roughness: 0.3, metallic: 0.0 }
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
      preparePartGeometry(new THREE.BoxGeometry(0.11, 0.78, 0.11), { pos: [-0.28, 0.82, -0.52], rot: [0.45, 0.1, 0.12] }),
      preparePartGeometry(new THREE.BoxGeometry(0.11, 0.78, 0.11), { pos: [0.28, 0.82, -0.52], rot: [0.45, -0.1, -0.12] }),
      preparePartGeometry(new THREE.DodecahedronGeometry(0.19, 0), { pos: [0, 1.32, -0.54], scale: [0.9, 1.0, 1.15], jitter: 0.02, seed: 541 }),
    ],
    { color: 0x3b3d4a, roughness: 0.93, metallic: 0.0 }
  );
  b.addPart(
    'stalker_claws',
    [
      preparePartGeometry(new THREE.ConeGeometry(0.035, 0.26, 4), { pos: [-0.32, 0.5, -0.74], rot: [-1.1, 0, 0] }),
      preparePartGeometry(new THREE.ConeGeometry(0.035, 0.26, 4), { pos: [0.32, 0.5, -0.74], rot: [-1.1, 0, 0] }),
    ],
    { color: 0xbcb3a4, roughness: 0.86, metallic: 0.0 }
  );
  b.addPart(
    'monster_eyes',
    [
      preparePartGeometry(new THREE.IcosahedronGeometry(0.048, 0), { pos: [-0.075, 1.35, -0.74] }),
      preparePartGeometry(new THREE.IcosahedronGeometry(0.048, 0), { pos: [0.075, 1.35, -0.74] }),
    ],
    { color: 0xffd233, emissive: 0xffaa00, roughness: 0.3, metallic: 0.0 }
  );
  return b.buildGlbBuffer();
}

function buildBrute() {
  const b = new GlbModelBuilder('brute');
  b.addPart(
    'brute_body',
    [
      preparePartGeometry(new THREE.BoxGeometry(0.32, 0.72, 0.32), { pos: [-0.28, 0.36, 0.04] }),
      preparePartGeometry(new THREE.BoxGeometry(0.32, 0.72, 0.32), { pos: [0.28, 0.36, 0.04] }),
      preparePartGeometry(new THREE.DodecahedronGeometry(0.68, 0), { pos: [0, 1.18, -0.06], scale: [1.18, 1.05, 0.85], jitter: 0.05, seed: 560 }),
      preparePartGeometry(new THREE.DodecahedronGeometry(0.42, 0), { pos: [-0.55, 1.54, -0.12], jitter: 0.04, seed: 561 }),
      preparePartGeometry(new THREE.DodecahedronGeometry(0.42, 0), { pos: [0.55, 1.54, -0.12], jitter: 0.04, seed: 562 }),
      preparePartGeometry(new THREE.BoxGeometry(0.32, 0.98, 0.32), { pos: [-0.72, 1.02, -0.34], rot: [0.42, 0, 0.14], jitter: 0.03, seed: 563 }),
      preparePartGeometry(new THREE.BoxGeometry(0.32, 0.98, 0.32), { pos: [0.72, 1.02, -0.34], rot: [0.42, 0, -0.14], jitter: 0.03, seed: 564 }),
      preparePartGeometry(new THREE.DodecahedronGeometry(0.3, 0), { pos: [0, 1.66, -0.45], scale: [1.05, 0.95, 1.1], jitter: 0.03, seed: 565 }),
    ],
    { color: 0x857878, roughness: 0.91, metallic: 0.0 }
  );
  b.addPart(
    'brute_spines',
    [
      preparePartGeometry(new THREE.ConeGeometry(0.11, 0.56, 5), { pos: [0, 1.92, 0.14], rot: [-0.45, 0, 0] }),
      preparePartGeometry(new THREE.ConeGeometry(0.095, 0.48, 5), { pos: [-0.26, 1.82, 0.12], rot: [-0.4, 0, 0.35] }),
      preparePartGeometry(new THREE.ConeGeometry(0.095, 0.48, 5), { pos: [0.26, 1.82, 0.12], rot: [-0.4, 0, -0.35] }),
      preparePartGeometry(new THREE.ConeGeometry(0.085, 0.44, 5), { pos: [0, 1.48, 0.46], rot: [-0.95, 0, 0] }),
    ],
    { color: 0x41282d, roughness: 0.92, metallic: 0.0 }
  );
  b.addPart(
    'monster_eyes',
    [
      preparePartGeometry(new THREE.IcosahedronGeometry(0.072, 0), { pos: [-0.11, 1.69, -0.74] }),
      preparePartGeometry(new THREE.IcosahedronGeometry(0.072, 0), { pos: [0.11, 1.69, -0.74] }),
    ],
    { color: 0xff6b14, emissive: 0xff3b00, roughness: 0.3, metallic: 0.0 }
  );
  return b.buildGlbBuffer();
}

function buildCampfire() {
  const b = new GlbModelBuilder('campfire');
  // Angular slate-grey stone fire ring (#5A5F72)
  const stones = [];
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    stones.push(
      preparePartGeometry(new THREE.DodecahedronGeometry(0.25, 0), {
        pos: [Math.cos(a) * 0.92, 0.15, Math.sin(a) * 0.92],
        scale: [1.18, 0.74, 0.96],
        rot: [0.22 * i, a, 0.14 * i],
        jitter: 0.03,
        seed: 600 + i,
      })
    );
  }
  b.addPart('stone_ring', stones, { color: 0x5a5f72, roughness: 0.93, metallic: 0.0 });
  b.addPart(
    'ash_bed',
    preparePartGeometry(new THREE.CylinderGeometry(0.82, 0.88, 0.08, 8), { pos: [0, 0.04, 0] }),
    { color: 0x2c2524, roughness: 0.95, metallic: 0.0 }
  );
  const logs = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.25;
    logs.push(
      preparePartGeometry(new THREE.CylinderGeometry(0.078, 0.098, 1.16, 6), {
        pos: [Math.cos(a) * 0.34, 0.3, Math.sin(a) * 0.34],
        rot: [Math.sin(a) * 0.68, 0, -Math.cos(a) * 0.68],
        jitter: 0.015,
        seed: 620 + i,
      })
    );
  }
  b.addPart('firewood', logs, { color: 0x5e3b27, roughness: 0.93, metallic: 0.0 });

  // Rustic wooden A-frame cooking rack beside the fire (reference detail!)
  const rackPoles = [
    // Left A-frame legs
    preparePartGeometry(new THREE.CylinderGeometry(0.038, 0.048, 1.65, 5), { pos: [-1.18, 0.72, -0.32], rot: [0.24, 0, 0.06] }),
    preparePartGeometry(new THREE.CylinderGeometry(0.038, 0.048, 1.65, 5), { pos: [-1.18, 0.72, 0.26], rot: [-0.24, 0, 0.06] }),
    // Right A-frame legs
    preparePartGeometry(new THREE.CylinderGeometry(0.038, 0.048, 1.65, 5), { pos: [-0.42, 0.72, -1.16], rot: [0.06, 0, -0.24] }),
    preparePartGeometry(new THREE.CylinderGeometry(0.038, 0.048, 1.65, 5), { pos: [0.16, 0.72, -1.16], rot: [0.06, 0, 0.24] }),
    // Diagonal wooden crossbar spanning across the back-left corner
    preparePartGeometry(new THREE.CylinderGeometry(0.036, 0.036, 1.68, 5), { pos: [-0.66, 1.38, -0.59], rot: [0, Math.PI * 0.25, Math.PI / 2] }),
  ];
  b.addPart('cooking_rack', rackPoles, { color: 0x6e4b34, roughness: 0.93, metallic: 0.0 });

  // Cast-iron hanging cooking pot (explicit metal prop exception!)
  const potParts = [
    preparePartGeometry(new THREE.CylinderGeometry(0.21, 0.16, 0.28, 7), { pos: [-0.72, 0.88, -0.64] }),
    preparePartGeometry(new THREE.CylinderGeometry(0.23, 0.23, 0.04, 7), { pos: [-0.72, 1.02, -0.64] }),
    // Iron hook rod up to crossbar
    preparePartGeometry(new THREE.CylinderGeometry(0.014, 0.014, 0.42, 4), { pos: [-0.72, 1.2, -0.64] }),
  ];
  b.addPart('cooking_pot', potParts, { color: 0x2c323d, roughness: 0.42, metallic: 0.8 });

  // Glowing ember bed at the base of the multi-layer low-poly flames
  b.addPart(
    'campfire_embers',
    [
      preparePartGeometry(new THREE.DodecahedronGeometry(0.34, 0), { pos: [0, 0.18, 0], scale: [1.32, 0.5, 1.32], jitter: 0.04, seed: 640 }),
    ],
    { color: 0xff881e, emissive: 0xff6a14, roughness: 0.5, metallic: 0.0 }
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
  b.addPart('stakes', stakes, { color: 0x73513a, roughness: 0.92, metallic: 0.0 });
  b.addPart(
    'braces',
    [
      preparePartGeometry(new THREE.CylinderGeometry(0.085, 0.085, 2.85, 6), { pos: [0, 0.72, 0.18], rot: [0, 0, Math.PI / 2] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.085, 0.085, 2.85, 6), { pos: [0, 1.65, 0.18], rot: [0, 0, Math.PI / 2] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.095, 0.11, 1.85, 6), { pos: [-0.88, 0.76, 0.68], rot: [-0.62, 0, 0] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.095, 0.11, 1.85, 6), { pos: [0.88, 0.76, 0.68], rot: [-0.62, 0, 0] }),
    ],
    { color: 0x573c2a, roughness: 0.94, metallic: 0.0 }
  );
  b.addPart(
    'spikes',
    [-0.95, 0, 0.95].map((xPos, idx) =>
      preparePartGeometry(new THREE.ConeGeometry(0.09, 1.15, 5), { pos: [xPos, 1.05, -0.5], rot: [-1.18, 0, 0], seed: 730 + idx })
    ),
    { color: 0x8a654a, roughness: 0.9, metallic: 0.0 }
  );
  return b.buildGlbBuffer();
}

function buildGate() {
  const b = new GlbModelBuilder('gate');
  b.addPart(
    'gate_frame',
    [
      preparePartGeometry(new THREE.CylinderGeometry(0.22, 0.25, 3.0, 6), { pos: [-1.42, 1.45, 0] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.22, 0.25, 3.0, 6), { pos: [1.42, 1.45, 0] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.18, 0.18, 3.35, 6), { pos: [0, 2.75, 0], rot: [0, 0, Math.PI / 2] }),
      preparePartGeometry(new THREE.ConeGeometry(0.23, 0.55, 6), { pos: [-1.42, 3.15, 0] }),
      preparePartGeometry(new THREE.ConeGeometry(0.23, 0.55, 6), { pos: [1.42, 3.15, 0] }),
    ],
    { color: 0x5b3f2d, roughness: 0.93, metallic: 0.0 }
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
  b.addPart('gate_door', doorPlanks, { color: 0x7d5940, roughness: 0.9, metallic: 0.0 });
  return b.buildGlbBuffer();
}

function buildLanternParts(x, y, z, scale = 1.0) {
  const s = scale;
  const frame = [
    preparePartGeometry(new THREE.CylinderGeometry(0.16 * s, 0.19 * s, 0.06 * s, 6), { pos: [x, y - 0.19 * s, z] }),
    preparePartGeometry(new THREE.ConeGeometry(0.19 * s, 0.12 * s, 6), { pos: [x, y + 0.22 * s, z] }),
    preparePartGeometry(new THREE.CylinderGeometry(0.018 * s, 0.018 * s, 0.38 * s, 4), { pos: [x - 0.12 * s, y, z - 0.12 * s] }),
    preparePartGeometry(new THREE.CylinderGeometry(0.018 * s, 0.018 * s, 0.38 * s, 4), { pos: [x + 0.12 * s, y, z - 0.12 * s] }),
    preparePartGeometry(new THREE.CylinderGeometry(0.018 * s, 0.018 * s, 0.38 * s, 4), { pos: [x - 0.12 * s, y, z + 0.12 * s] }),
    preparePartGeometry(new THREE.CylinderGeometry(0.018 * s, 0.018 * s, 0.38 * s, 4), { pos: [x + 0.12 * s, y, z + 0.12 * s] }),
  ];
  const glass = [
    preparePartGeometry(new THREE.CylinderGeometry(0.11 * s, 0.11 * s, 0.32 * s, 6), { pos: [x, y, z] }),
  ];
  return { frame, glass };
}

function buildWatchtower() {
  const b = new GlbModelBuilder('watchtower');
  const posts = [];
  const pX = 1.65;
  const pZ = 1.65;
  for (const sx of [-pX, pX]) {
    for (const sz of [-pZ, pZ]) {
      posts.push(preparePartGeometry(new THREE.CylinderGeometry(0.16, 0.2, 6.2, 6), { pos: [sx, 3.0, sz] }));
    }
  }
  posts.push(
    preparePartGeometry(new THREE.BoxGeometry(0.14, 4.4, 0.14), { pos: [-pX, 1.9, 0], rot: [0.62, 0, 0] }),
    preparePartGeometry(new THREE.BoxGeometry(0.14, 4.4, 0.14), { pos: [pX, 1.9, 0], rot: [-0.62, 0, 0] }),
    preparePartGeometry(new THREE.BoxGeometry(4.4, 0.14, 0.14), { pos: [0, 1.9, -pZ], rot: [0, 0, 0.62] })
  );
  b.addPart('tower_frame', posts, { color: 0x5c402d, roughness: 0.93, metallic: 0.0 });

  const deck = [
    preparePartGeometry(new THREE.BoxGeometry(3.85, 0.26, 3.85), { pos: [0, 3.74, 0] }),
    preparePartGeometry(new THREE.BoxGeometry(3.8, 0.14, 0.14), { pos: [0, 4.75, -pZ] }),
    preparePartGeometry(new THREE.BoxGeometry(0.14, 0.14, 3.8), { pos: [-pX, 4.75, 0] }),
    preparePartGeometry(new THREE.BoxGeometry(0.14, 0.14, 3.8), { pos: [pX, 4.75, 0] }),
    preparePartGeometry(new THREE.BoxGeometry(1.45, 0.22, 5.4), { pos: [0, 1.88, 3.55], rot: [0.74, 0, 0] }),
  ];
  b.addPart('tower_deck', deck, { color: 0x7d5a42, roughness: 0.91, metallic: 0.0 });

  b.addPart(
    'tower_roof',
    [
      preparePartGeometry(new THREE.ConeGeometry(3.1, 1.65, 4), { pos: [0, 6.75, 0], rot: [0, Math.PI / 4, 0] }),
    ],
    { color: 0x484452, roughness: 0.94, metallic: 0.0 }
  );

  // Metallic-framed hanging beacon lantern on front rail
  const lantern = buildLanternParts(0, 5.55, -pZ - 0.15, 1.15);
  b.addPart('lantern_frame', lantern.frame, { color: 0x262b36, roughness: 0.4, metallic: 0.8 });
  b.addPart('tower_lantern', lantern.glass, { color: 0xfff0a8, emissive: 0xffa630, roughness: 0.35, metallic: 0.0 });
  return b.buildGlbBuffer();
}

function buildCabin() {
  const b = new GlbModelBuilder('cabin');
  b.addPart('foundation', preparePartGeometry(new THREE.BoxGeometry(4.2, 0.34, 3.8), { pos: [0, 0.12, 0] }), { color: 0x4f382a, roughness: 0.94, metallic: 0.0 });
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
  b.addPart('log_walls', wallLogs, { color: 0x76533c, roughness: 0.92, metallic: 0.0 });
  b.addPart(
    'roof',
    [
      preparePartGeometry(new THREE.BoxGeometry(2.75, 0.18, 4.45), { pos: [-1.18, 2.86, 0], rot: [0, 0, 0.56] }),
      preparePartGeometry(new THREE.BoxGeometry(2.75, 0.18, 4.45), { pos: [1.18, 2.86, 0], rot: [0, 0, -0.56] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.14, 0.14, 4.6, 6), { pos: [0, 3.55, 0], rot: [Math.PI / 2, 0, 0] }),
      preparePartGeometry(new THREE.ConeGeometry(2.0, 1.25, 4), { pos: [0, 2.88, 1.72], rot: [0, Math.PI / 4, 0], scale: [1.4, 1.0, 0.14] }),
    ],
    { color: 0x4b4855, roughness: 0.94, metallic: 0.0 }
  );
  // Metallic-framed warm amber porch lantern
  const lantern = buildLanternParts(0.95, 2.02, -1.42, 1.05);
  b.addPart('lantern_frame', lantern.frame, { color: 0x262b36, roughness: 0.4, metallic: 0.8 });
  b.addPart('cabin_lantern', lantern.glass, { color: 0xfff0a8, emissive: 0xffa630, roughness: 0.35, metallic: 0.0 });
  b.addPart('bedroll', preparePartGeometry(new THREE.BoxGeometry(1.15, 0.22, 1.9), { pos: [-0.95, 0.4, 0.4] }), { color: 0xb04832, roughness: 0.92, metallic: 0.0 });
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
    { color: 0x563c2a, roughness: 0.94, metallic: 0.0 }
  );
  const spikes = [];
  for (let gx = -1; gx <= 1; gx++) {
    for (let gz = -1; gz <= 1; gz++) {
      spikes.push(
        preparePartGeometry(new THREE.ConeGeometry(0.11, 0.88, 5), {
          pos: [gx * 0.55, 0.44, gz * 0.46],
          rot: [gz * 0.15 - 0.12, 0, gx * 0.1],
        })
      );
    }
  }
  b.addPart('trap_spikes', spikes, { color: 0x8a6448, roughness: 0.9, metallic: 0.0 });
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
    { color: 0x5e412e, roughness: 0.93, metallic: 0.0 }
  );
  // Metal prop exception: wrought-iron brazier bowl
  b.addPart(
    'brazier_bowl',
    preparePartGeometry(new THREE.CylinderGeometry(0.36, 0.18, 0.34, 7), { pos: [0, 2.58, 0] }),
    { color: 0x2d333f, roughness: 0.44, metallic: 0.78 }
  );
  b.addPart(
    'campfire_embers',
    preparePartGeometry(new THREE.DodecahedronGeometry(0.24, 0), { pos: [0, 2.74, 0], scale: [1.15, 0.7, 1.15] }),
    { color: 0xff881e, emissive: 0xff6210, roughness: 0.45, metallic: 0.0 }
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
    { color: 0x916745, roughness: 0.9, metallic: 0.0 }
  );
  const trim = [];
  for (const sx of [-0.52, 0.52]) {
    for (const sz of [-0.41, 0.41]) {
      trim.push(preparePartGeometry(new THREE.BoxGeometry(0.1, 0.76, 0.1), { pos: [sx, 0.38, sz] }));
    }
  }
  b.addPart('metal_trim', trim, { color: 0x2e3442, roughness: 0.45, metallic: 0.72 });
  b.addPart(
    'emblem',
    [
      preparePartGeometry(new THREE.BoxGeometry(0.38, 0.04, 0.12), { pos: [0, 0.83, 0] }),
      preparePartGeometry(new THREE.BoxGeometry(0.12, 0.04, 0.38), { pos: [0, 0.83, 0] }),
    ],
    { color: 0xe04819, roughness: 0.86, metallic: 0.0 }
  );
  return b.buildGlbBuffer();
}

function buildPlaneWreck() {
  const b = new GlbModelBuilder('plane_wreck');
  // Brushed aluminum fuselage (metal prop exception, satin finish for stylized dusk look)
  b.addPart(
    'fuselage',
    [
      preparePartGeometry(new THREE.CylinderGeometry(1.65, 1.75, 10.6, 8), { pos: [0, 1.48, 0], rot: [Math.PI / 2 - 0.05, 0, 0.16], jitter: 0.04, seed: 901 }),
      preparePartGeometry(new THREE.ConeGeometry(1.65, 3.6, 8), { pos: [0.26, 1.28, -7.0], rot: [-Math.PI / 2 - 0.05, 0, 0.16], jitter: 0.03, seed: 902 }),
      preparePartGeometry(new THREE.BoxGeometry(6.2, 0.34, 2.8), { pos: [4.1, 0.92, -0.5], rot: [0.06, -0.24, -0.22], jitter: 0.05, seed: 903 }),
      preparePartGeometry(new THREE.BoxGeometry(2.6, 0.32, 2.3), { pos: [-2.4, 1.38, -0.9], rot: [-0.04, 0.18, 0.28], jitter: 0.05, seed: 904 }),
    ],
    { color: 0xb4bfd0, roughness: 0.72, metallic: 0.28 }
  );
  b.addPart(
    'tail_livery',
    [
      preparePartGeometry(new THREE.BoxGeometry(0.28, 3.4, 2.4), { pos: [-0.42, 3.4, 4.2], rot: [-0.28, 0, 0.16] }),
      preparePartGeometry(new THREE.BoxGeometry(3.8, 0.2, 1.15), { pos: [-0.2, 2.25, 4.55], rot: [0.05, 0, 0.16] }),
    ],
    { color: 0xc94d38, roughness: 0.88, metallic: 0.0 }
  );
  b.addPart(
    'dark_details',
    [
      preparePartGeometry(new THREE.BoxGeometry(1.75, 0.68, 1.25), { pos: [0.15, 2.18, -5.6], rot: [0.35, 0, 0.16] }),
      preparePartGeometry(new THREE.BoxGeometry(3.48, 0.42, 7.6), { pos: [0, 1.85, -0.4], rot: [-0.05, 0, 0.16] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.68, 0.62, 2.4, 7), { pos: [3.4, 0.62, -2.5], rot: [Math.PI / 2, 0.25, 0] }),
      preparePartGeometry(new THREE.CylinderGeometry(1.38, 1.38, 0.5, 8), { pos: [-0.15, 1.72, 5.2], rot: [Math.PI / 2 - 0.05, 0, 0.16] }),
    ],
    { color: 0x3a4152, roughness: 0.55, metallic: 0.45 }
  );
  b.addPart('wreck_beacon', preparePartGeometry(new THREE.IcosahedronGeometry(0.18, 0), { pos: [-0.12, 3.16, -2.1] }), { color: 0xffd275, emissive: 0xff7a24, roughness: 0.35, metallic: 0.0 });
  return b.buildGlbBuffer();
}

function buildTent() {
  const b = new GlbModelBuilder('tent');
  // Reference-inspired rustic low-poly wooden lean-to expedition shelter with flush roof rafters,
  // stacked firewood, terracotta bedroll, side crate & metallic-framed glowing amber lantern!
  const framePoles = [
    // Tall front corner posts slightly angled inward with crossed top tips
    preparePartGeometry(new THREE.CylinderGeometry(0.088, 0.11, 2.52, 6), { pos: [-1.42, 1.22, -0.78], rot: [0.04, 0, -0.06] }),
    preparePartGeometry(new THREE.CylinderGeometry(0.088, 0.11, 2.52, 6), { pos: [1.42, 1.22, -0.78], rot: [0.04, 0, 0.06] }),
    // Horizontal front ridge log
    preparePartGeometry(new THREE.CylinderGeometry(0.095, 0.095, 3.45, 6), { pos: [0, 2.15, -0.76], rot: [0, 0, Math.PI / 2] }),
    // Sloping rear rafters aligned 100% FLUSH beneath the slanted tarp (from ridge y=2.15,z=-0.76 to ground y=0.05,z=1.42)
    preparePartGeometry(new THREE.CylinderGeometry(0.072, 0.082, 3.12, 6), { pos: [-1.36, 1.1, 0.33], rot: [-0.805, 0, 0] }),
    preparePartGeometry(new THREE.CylinderGeometry(0.072, 0.082, 3.12, 6), { pos: [1.36, 1.1, 0.33], rot: [-0.805, 0, 0] }),
    preparePartGeometry(new THREE.CylinderGeometry(0.068, 0.078, 3.12, 6), { pos: [0, 1.1, 0.33], rot: [-0.805, 0, 0] }),
    // Low wooden bunk bench deck
    preparePartGeometry(new THREE.BoxGeometry(2.05, 0.14, 1.1), { pos: [0.24, 0.32, 0.16] }),
    preparePartGeometry(new THREE.BoxGeometry(0.14, 0.32, 1.05), { pos: [-0.68, 0.16, 0.16] }),
    preparePartGeometry(new THREE.BoxGeometry(0.14, 0.32, 1.05), { pos: [1.14, 0.16, 0.16] }),
  ];
  b.addPart('tent_poles', framePoles, { color: 0x7c563e, roughness: 0.92, metallic: 0.0 });

  // Rope lashings at the top corners
  b.addPart(
    'rope_ties',
    [
      preparePartGeometry(new THREE.CylinderGeometry(0.135, 0.135, 0.24, 6), { pos: [-1.36, 2.12, -0.76] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.135, 0.135, 0.24, 6), { pos: [1.36, 2.12, -0.76] }),
    ],
    { color: 0xc6a577, roughness: 0.93, metallic: 0.0 }
  );

  // Slanted matte weathered tarp resting cleanly on top of the flush rafters
  b.addPart(
    'canvas',
    [
      preparePartGeometry(new THREE.BoxGeometry(3.32, 0.1, 3.16), { pos: [0, 1.2, 0.36], rot: [0.766, 0, 0], jitter: 0.035, seed: 911 }),
    ],
    { color: 0x5c5968, roughness: 0.93, metallic: 0.0 }
  );

  // Stacked firewood bundle tucked on the left side
  const firewood = [];
  for (let row = 0; row < 3; row++) {
    const count = 3 - (row === 2 ? 1 : 0);
    for (let c = 0; c < count; c++) {
      firewood.push(
        preparePartGeometry(new THREE.CylinderGeometry(0.085, 0.09, 0.85, 6), {
          pos: [-1.15 + c * 0.18 + (row % 2) * 0.08, 0.14 + row * 0.15, -0.05],
          rot: [Math.PI / 2, 0, 0],
        })
      );
    }
  }
  b.addPart('wood_stack', firewood, { color: 0x6b4933, roughness: 0.94, metallic: 0.0 });

  // Warm terracotta bedroll on the wooden bunk
  b.addPart(
    'sleeping_bag',
    preparePartGeometry(new THREE.BoxGeometry(1.75, 0.2, 0.92), { pos: [0.22, 0.48, 0.12] }),
    { color: 0xb84c35, roughness: 0.92, metallic: 0.0 }
  );

  // Wooden side crate + glowing amber lantern sitting right on top!
  b.addPart(
    'camp_crate',
    preparePartGeometry(new THREE.BoxGeometry(0.68, 0.58, 0.64), { pos: [1.32, 0.29, -0.68] }),
    { color: 0x875e40, roughness: 0.91, metallic: 0.0 }
  );
  const lantern = buildLanternParts(1.32, 0.78, -0.68, 0.92);
  b.addPart('lantern_frame', lantern.frame, { color: 0x262b36, roughness: 0.4, metallic: 0.8 });
  b.addPart('tent_lantern', lantern.glass, { color: 0xfff2a6, emissive: 0xffa832, roughness: 0.35, metallic: 0.0 });

  return b.buildGlbBuffer();
}

function buildCaveArch() {
  const b = new GlbModelBuilder('cave_arch');
  // Cool slate-indigo faceted cliff portal (#4D5368)
  const rocks = [
    preparePartGeometry(new THREE.DodecahedronGeometry(2.7, 0), { pos: [-3.4, 2.1, 0], scale: [1.0, 1.55, 1.3], jitter: 0.32, seed: 951 }),
    preparePartGeometry(new THREE.DodecahedronGeometry(2.7, 0), { pos: [3.4, 2.1, 0], scale: [1.0, 1.55, 1.3], jitter: 0.32, seed: 952 }),
    preparePartGeometry(new THREE.DodecahedronGeometry(3.2, 0), { pos: [0, 5.1, 0.4], scale: [1.65, 0.85, 1.35], jitter: 0.38, seed: 953 }),
    preparePartGeometry(new THREE.DodecahedronGeometry(3.6, 0), { pos: [0, 2.8, 3.4], scale: [1.55, 1.35, 1.1], jitter: 0.35, seed: 954 }),
  ];
  b.addPart('cave_cliff', rocks, { color: 0x4f556b, roughness: 0.94, metallic: 0.0 });

  // Deep cool indigo cave interior (never pure black)
  b.addPart(
    'cave_void',
    preparePartGeometry(new THREE.BoxGeometry(4.6, 4.2, 1.6), { pos: [0, 2.0, 1.35] }),
    { color: 0x14192c, roughness: 0.96, metallic: 0.0 }
  );

  b.addPart(
    'cave_totems',
    [
      preparePartGeometry(new THREE.CylinderGeometry(0.08, 0.1, 2.3, 6), { pos: [-3.2, 1.15, -2.6], rot: [0.1, 0, -0.08] }),
      preparePartGeometry(new THREE.CylinderGeometry(0.08, 0.1, 2.3, 6), { pos: [3.2, 1.15, -2.6], rot: [0.08, 0, 0.12] }),
      preparePartGeometry(new THREE.DodecahedronGeometry(0.24, 0), { pos: [-3.28, 2.38, -2.52] }),
      preparePartGeometry(new THREE.DodecahedronGeometry(0.24, 0), { pos: [3.32, 2.38, -2.52] }),
    ],
    { color: 0xd9cebe, roughness: 0.89, metallic: 0.0 }
  );

  b.addPart(
    'cave_glow',
    [
      preparePartGeometry(new THREE.IcosahedronGeometry(0.14, 0), { pos: [-3.28, 2.42, -2.72] }),
      preparePartGeometry(new THREE.IcosahedronGeometry(0.14, 0), { pos: [3.32, 2.42, -2.72] }),
    ],
    { color: 0xff5a22, emissive: 0xff2b0a, roughness: 0.3, metallic: 0.0 }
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
