import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const OUT_FILE = path.join(ROOT_DIR, 'nightfall-standalone.html');

function convertExportSpecifiersToObjectLiteral(specBlock) {
  return specBlock
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((part) => {
      const m = part.match(/^(.+?)\s+as\s+(.+?)$/);
      return m ? `${m[2].trim()}:${m[1].trim()}` : part;
    })
    .join(',');
}

function convertImportSpecifiersToDestructure(specBlock) {
  return specBlock
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((part) => {
      const m = part.match(/^(.+?)\s+as\s+(.+?)$/);
      return m ? `${m[1].trim()}:${m[2].trim()}` : part;
    })
    .join(',');
}

function bundleThreeCore(src) {
  const m = src.match(/export\s*\{([\s\S]*?)\}\s*;?\s*$/);
  if (!m) throw new Error('Could not locate export block in three.core.min.js');
  const body = src.slice(0, m.index);
  const objLit = convertExportSpecifiersToObjectLiteral(m[1]);
  return `const __THREE_CORE = (() => {\n${body}\nreturn {${objLit}};\n})();`;
}

function bundleThreeModule(src) {
  // 1. Replace `import{...}from"./three.core.min.js";`
  let code = src.replace(
    /import\s*\{([\s\S]*?)\}\s*from\s*["']\.\/three\.core\.min\.js["']\s*;/,
    (_all, specs) => `const {${convertImportSpecifiersToDestructure(specs)}} = __THREE_CORE;`
  );
  // 2. Remove `export{...}from"./three.core.min.js";` (we merge __THREE_CORE in return)
  code = code.replace(/export\s*\{[\s\S]*?\}\s*from\s*["']\.\/three\.core\.min\.js["']\s*;/, '');
  // 3. Replace trailing `export{...};`
  const m = code.match(/export\s*\{([\s\S]*?)\}\s*;?\s*$/);
  if (!m) throw new Error('Could not locate export block in three.module.min.js');
  const body = code.slice(0, m.index);
  const objLit = convertExportSpecifiersToObjectLiteral(m[1]);
  return `const THREE = (() => {\n${body}\nreturn Object.assign({}, __THREE_CORE, {${objLit}});\n})();`;
}

function bundleThreeAddon(src, exportNames) {
  let code = src;
  // Convert `import { ... } from 'three';` -> `const { ... } = THREE;`
  code = code.replace(
    /import\s*\{([\s\S]*?)\}\s*from\s*['"]three['"]\s*;/g,
    (_all, specs) => `const {${convertImportSpecifiersToDestructure(specs)}} = THREE;`
  );
  // Strip relative imports (dependencies are bundled right above in scope)
  code = code.replace(/import\s*\{[\s\S]*?\}\s*from\s*['"]\.[^'"]+['"]\s*;/g, '');
  // Strip `export { ... };`
  code = code.replace(/export\s*\{[\s\S]*?\}\s*;?/g, '');
  // Strip inline `export ` keywords if present
  code = code.replace(/\bexport\s+(const|let|var|class|function)\b/g, '$1');

  const names = exportNames.join(', ');
  return `const { ${names} } = (() => {\n${code}\nreturn { ${names} };\n})();`;
}

function stripEsmSyntax(src) {
  let code = src;
  code = code.replace(/import\s+[\s\S]*?from\s+['"][^'"]+['"]\s*;?\n?/g, '');
  code = code.replace(/\bexport\s+(?=(const|let|var|class|function|async\s+function)\b)/g, '');
  code = code.replace(/export\s*\{[\s\S]*?\}\s*;?/g, '');
  return code;
}

function extractStandaloneModelBuilders(genSrc) {
  // Reuse the exact procedural low-poly geometry helpers & all 18 model builders
  // from scripts/generate-models.mjs, swapping GlbModelBuilder for a direct THREE.Group builder!
  const rngStart = genSrc.indexOf('function createRng(');
  const builderClassStart = genSrc.indexOf('class GlbModelBuilder');
  const pineStart = genSrc.indexOf('function buildPineTree()');
  const genListEnd = genSrc.indexOf('async function main()');

  if (rngStart < 0 || builderClassStart < 0 || pineStart < 0 || genListEnd < 0) {
    throw new Error('Could not extract model builders from scripts/generate-models.mjs');
  }

  const helpersCode = genSrc.slice(rngStart, builderClassStart);
  const buildersCode = genSrc.slice(pineStart, genListEnd);

  return `
const __STANDALONE_MODEL_BUILDERS = (() => {
${helpersCode}
  const __METAL_RE = /(axe_blade|cooking_pot|brazier_bowl|lantern_frame|metal_trim|fuselage|dark_details)/i;
  const __GLOW_RE = /(monster_eyes|cave_glow|campfire_embers|wreck_beacon|lantern|headlamp)/i;

  class GlbModelBuilder {
    constructor(name) {
      this.name = name;
      this.parts = [];
    }
    addPart(partName, geometries, materialDef) {
      const list = Array.isArray(geometries) ? geometries : [geometries];
      const merged = list.length === 1 ? list[0] : mergePartGeometries(list);
      this.parts.push({ name: partName, geometry: merged, material: materialDef || {} });
    }
    buildGlbBuffer() {
      const group = new THREE.Group();
      group.name = this.name;
      for (const part of this.parts) {
        const isMetal = __METAL_RE.test(part.name);
        const isGlow = __GLOW_RE.test(part.name);
        let roughness = part.material.roughness ?? 0.92;
        let metalness = part.material.metallic ?? 0.0;
        if (!isMetal && !isGlow) {
          roughness = Math.max(0.86, Math.min(0.95, roughness));
          metalness = 0.0;
        }
        let emissiveIntensity = 1.0;
        if (part.name.includes('monster_eyes') || part.name.includes('cave_glow')) emissiveIntensity = 3.4;
        else if (part.name.includes('lantern') && !part.name.includes('lantern_frame')) emissiveIntensity = 3.2;
        else if (part.name.includes('campfire_embers') || part.name.includes('wreck_beacon')) emissiveIntensity = 2.6;
        else if (part.name.includes('headlamp')) emissiveIntensity = 2.4;

        const mat = new THREE.MeshStandardMaterial({
          color: part.material.color ?? 0xffffff,
          roughness,
          metalness,
          emissive: part.material.emissive ?? 0x000000,
          emissiveIntensity,
          flatShading: true,
          side: part.material.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
        });
        const mesh = new THREE.Mesh(part.geometry, mat);
        mesh.name = part.name;
        mesh.castShadow = !(part.name.includes('lantern') && !part.name.includes('lantern_frame'));
        mesh.receiveShadow = true;
        group.add(mesh);
      }
      return group;
    }
  }

${buildersCode}
  return new Map(GENERATORS);
})();
`;
}

function buildLocalSocketBridgeCode() {
  return `
/* ============================================================================
 * IN-BROWSER AUTHORITATIVE LOCAL SERVER BRIDGE (ZERO BACKEND REQUIRED)
 * ============================================================================ */
function createStandaloneSocketBridge() {
  const listeners = new Map();
  const rooms = new Map();
  let currentRoomId = null;
  let currentPlayerId = null;
  const socketId = 'local_pc_1';

  const getOrCreateRoom = (rawId) => {
    const id = sanitizeRoomId(rawId || 'forest');
    let room = rooms.get(id);
    if (!room) {
      room = new GameRoom(id);
      rooms.set(id, room);
    }
    return room;
  };

  const trigger = (event, data) => {
    const list = listeners.get(event);
    if (!list) return;
    for (const cb of list) cb(data);
  };

  let lastTickMs = performance.now();
  setInterval(() => {
    const now = performance.now();
    const dt = Math.min(0.1, Math.max(0.001, (now - lastTickMs) / 1000));
    lastTickMs = now;
    if (!currentRoomId) return;
    const room = rooms.get(currentRoomId);
    if (room && room.players.size > 0) room.step(dt);
  }, Math.round(1000 / SERVER_TICK_HZ));

  setInterval(() => {
    if (!currentRoomId) return;
    const room = rooms.get(currentRoomId);
    if (room && room.players.size > 0) {
      trigger('world:state', room.getTickSnapshot());
    }
  }, Math.round(1000 / BROADCAST_HZ));

  const api = {
    connected: true,
    on(event, cb) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(cb);
      if (event === 'connect') setTimeout(() => cb(), 0);
    },
    emit(event, payload = {}, ack) {
      if (typeof payload === 'function') {
        ack = payload;
        payload = {};
      }
      const respond = (res) => {
        if (typeof ack === 'function') ack(res);
      };
      if (event === 'world:preview') {
        const room = getOrCreateRoom(payload.room);
        respond({ ok: true, roomId: room.roomId, init: room.getInitSnapshot() });
        return;
      }
      if (event === 'player:join') {
        if (currentRoomId && rooms.has(currentRoomId)) {
          rooms.get(currentRoomId).removePlayerBySocket(socketId);
        }
        const room = getOrCreateRoom(payload.room);
        const player = room.addPlayer({
          socketId,
          name: payload.name || 'Überlebender',
          color: payload.color || null,
        });
        currentRoomId = room.roomId;
        currentPlayerId = player.id;
        const res = { ok: true, roomId: room.roomId, playerId: player.id, init: room.getInitSnapshot() };
        trigger('world:init', res);
        respond(res);
        return;
      }
      const room = currentRoomId ? rooms.get(currentRoomId) : null;
      if (!room) return;
      switch (event) {
        case 'player:input':
          if (currentPlayerId) room.setPlayerInput(currentPlayerId, payload);
          break;
        case 'player:weapon':
          respond({ ok: currentPlayerId ? room.setPlayerWeapon(currentPlayerId, payload.weapon) : false });
          break;
        case 'player:jump':
          respond({ ok: currentPlayerId ? room.playerJump(currentPlayerId) : false });
          break;
        case 'player:dodge':
          respond({ ok: currentPlayerId ? room.playerDodge(currentPlayerId) : false });
          break;
        case 'player:attack':
          respond({ ok: currentPlayerId ? room.playerAttack(currentPlayerId) : false });
          break;
        case 'player:shootArrow':
          respond(currentPlayerId ? room.playerShootArrow(currentPlayerId, payload) : { ok: false });
          break;
        case 'player:interact':
          respond(currentPlayerId ? room.playerInteract(currentPlayerId) : { ok: false });
          break;
        case 'player:torch':
          respond(currentPlayerId ? room.togglePlayerTorch(currentPlayerId) : { ok: false });
          break;
        case 'player:eat':
          respond(currentPlayerId ? room.playerEat(currentPlayerId) : { ok: false });
          break;
        case 'player:build':
          respond(currentPlayerId ? room.playerBuild(currentPlayerId, payload) : { ok: false });
          break;
        case 'player:craft':
          respond(currentPlayerId ? room.playerCraft(currentPlayerId, payload.recipe) : { ok: false });
          break;
        case 'player:respawn':
          respond({ ok: currentPlayerId ? room.playerRespawnNow(currentPlayerId) : false });
          break;
        case 'world:setPhase': {
          const ok = room.setDayPhase(payload.phase);
          respond({ ok, phase: room.phase, bloodMoon: room.bloodMoon });
          break;
        }
        case 'world:setWeather': {
          const ok = room.setWeather(payload.weather);
          respond({ ok, weather: room.weather });
          break;
        }
        default:
          break;
      }
    },
  };
  return api;
}
window.io = createStandaloneSocketBridge;
`;
}

function patchStandaloneModelsJs(modelsSrc) {
  let code = stripEsmSyntax(modelsSrc);
  // Swap ModelLibrary.loadAll to instantiate all 18 full procedural models directly in RAM!
  const loadAllRegex = /class ModelLibrary\s*\{[\s\S]*?return clone;\s*\}\s*\}/;
  if (!loadAllRegex.test(code)) {
    throw new Error('Could not locate ModelLibrary class in public/js/models.js');
  }
  code = code.replace(
    loadAllRegex,
    `class ModelLibrary {
  constructor() {
    this.templates = new Map();
    this.sources = new Map();
  }
  async loadAll() {
    let loadedGlb = 0;
    let fallbackCount = 0;
    for (const name of MODEL_NAMES) {
      try {
        const fn = __STANDALONE_MODEL_BUILDERS.get(name);
        if (fn) {
          this.templates.set(name, fn());
          this.sources.set(name, 'procedural');
          loadedGlb++;
        } else {
          this.templates.set(name, buildProceduralFallback(name));
          this.sources.set(name, 'fallback');
          fallbackCount++;
        }
      } catch (err) {
        console.warn('[Models] Fallback for', name, err);
        this.templates.set(name, buildProceduralFallback(name));
        this.sources.set(name, 'fallback');
        fallbackCount++;
      }
    }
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
}`
  );
  return code;
}

function patchStandaloneGameJs(gameSrc) {
  let code = stripEsmSyntax(gameSrc);

  // Guard localStorage & history.replaceState for file:// and opaque-origin iframe sandboxes
  code = code.replace(
    "const savedName = localStorage.getItem('nightfall_pc_name') || '';",
    "let savedName = ''; try { savedName = localStorage.getItem('nightfall_pc_name') || ''; } catch {}"
  );
  code = code.replace(
    "localStorage.setItem('nightfall_pc_name', name);",
    "try { localStorage.setItem('nightfall_pc_name', name); } catch {}"
  );
  code = code.replace(
    "const url = new URL(window.location.href);\n    if (this.roomId !== 'forest') url.searchParams.set('room', this.roomId);\n    else url.searchParams.delete('room');\n    window.history.replaceState({}, '', url.toString());",
    "try { const url = new URL(window.location.href); if (url.protocol === 'http:' || url.protocol === 'https:') { if (this.roomId !== 'forest') url.searchParams.set('room', this.roomId); else url.searchParams.delete('room'); window.history.replaceState({}, '', url.toString()); } } catch {}"
  );

  // Friendly status pill text for standalone HTML
  code = code.replace(
    '`Bereit — ${stats.loadedGlb}/${stats.total} prozedurale .glb-Modelle geladen (lokale Three.js-Engine)`',
    '`Bereit — ${stats.loadedGlb}/${stats.total} Low-Poly-3D-Modelle geladen (Offline Standalone HTML)`'
  );

  // Graceful fallback look when Pointer Lock is unavailable inside a restricted iframe sandbox
  // (Native Pointer Lock remains primary on PC browsers & file://!)
  code = code.replace(
    `  _requestPointerLockSafe() {
    try {
      if (this.canvas.requestPointerLock) {
        const res = this.canvas.requestPointerLock();
        if (res && typeof res.catch === 'function') res.catch(() => {});
      }
    } catch {
      // Ignore browser gesture rejections
    }
  }`,
    `  _requestPointerLockSafe() {
    try {
      if (this.canvas.requestPointerLock) {
        const res = this.canvas.requestPointerLock();
        if (res && typeof res.catch === 'function') {
          res.catch(() => {
            this._fallbackFreeLook = true;
          });
        }
      } else {
        this._fallbackFreeLook = true;
      }
    } catch {
      this._fallbackFreeLook = true;
    }
  }`
  );

  // Allow mouse-drag + arrow keys in fallback iframe mode without locking player in pause menu
  code = code.replace(
    `    document.addEventListener('mousemove', (e) => {
      if (!this.pointerLocked || !this.joined) return;
      const sens = 0.0022 * this.mouseSens;
      this.camYaw -= e.movementX * sens;
      this.camPitch = Math.max(-1.32, Math.min(1.32, this.camPitch - e.movementY * sens));
    });`,
    `    this._dragLooking = false;
    this._lastMouseX = 0;
    this._lastMouseY = 0;
    this.canvas.addEventListener('mousedown', (e) => {
      if (this.joined && !this.pointerLocked && !this.handbookOpen && !this.pauseOpen) {
        this._dragLooking = true;
        this._lastMouseX = e.clientX;
        this._lastMouseY = e.clientY;
      }
    });
    window.addEventListener('mouseup', () => { this._dragLooking = false; });
    document.addEventListener('mousemove', (e) => {
      if (!this.joined || this.handbookOpen || this.pauseOpen) return;
      const sens = 0.0022 * this.mouseSens;
      if (this.pointerLocked) {
        this.camYaw -= e.movementX * sens;
        this.camPitch = Math.max(-1.32, Math.min(1.32, this.camPitch - e.movementY * sens));
      } else if (this._dragLooking) {
        const dx = e.movementX || (e.clientX - this._lastMouseX);
        const dy = e.movementY || (e.clientY - this._lastMouseY);
        this._lastMouseX = e.clientX;
        this._lastMouseY = e.clientY;
        this.camYaw -= dx * sens * 1.4;
        this.camPitch = Math.max(-1.32, Math.min(1.32, this.camPitch - dy * sens * 1.4));
      }
    });`
  );

  // Allow mousedown attacks & WASD movement when joined & not paused (even in sandboxed iframe without Pointer Lock)
  code = code.replace(
    'if (!this.joined || !this.pointerLocked || this.handbookOpen || this.pauseOpen) return;',
    'if (!this.joined || (!this.pointerLocked && !this._fallbackFreeLook) || this.handbookOpen || this.pauseOpen) return;'
  );
  code = code.replace(
    'const locked = this.pointerLocked && !this.handbookOpen && !this.pauseOpen;',
    'const locked = (this.pointerLocked || Boolean(this._fallbackFreeLook)) && !this.handbookOpen && !this.pauseOpen;\n      if (locked && !this.pointerLocked) { const turn = (this.keys.has("ArrowLeft") ? 1 : 0) - (this.keys.has("ArrowRight") ? 1 : 0); if (turn) this.camYaw += turn * 0.085; }'
  );

  // Guard closing script tags inside string literals if any
  return code.replace(/<\/script>/gi, '<\\/script>');
}

function patchStandaloneHtmlBody(indexHtml, cssText, bundleJs) {
  const bodyMatch = indexHtml.match(/<body>([\s\S]*?)<script\s+src="\/socket\.io\/socket\.io\.js"><\/script>/);
  if (!bodyMatch) throw new Error('Could not parse body from public/index.html');

  let bodyHtml = bodyMatch[1];

  // Tailor join panel wording cleanly for standalone single-file HTML
  bodyHtml = bodyHtml.replace(
    'PC FIRST-PERSON 3D SURVIVAL',
    'STANDALONE HTML • 3D DUSK SURVIVAL'
  );
  bodyHtml = bodyHtml.replace(
    'Überlebe in einem dichten, unheimlichen Bergwald voller Monster, Gewitter &amp; Blutmond-Nächte.\n            Alleine oder direkt per Raumcode-Link mit Freunden am PC.',
    'Vollständig eigenständige HTML-Datei (offline spielbar, kein Server nötig) im stilisierten Low-Poly-Abenddämmerungs-Look mit Pointer Lock, Basisbau &amp; dynamischem Wetter.'
  );
  bodyHtml = bodyHtml.replace(
    '<span>Raumcode (für Freunde)</span>',
    '<span>Welt-Seed (Waldkarte)</span>'
  );
  bodyHtml = bodyHtml.replace(
    '<button type="button" id="btn-copy-invite-start" class="secondary-btn">\n              Einladungslink kopieren\n            </button>',
    '<button type="button" id="btn-copy-invite-start" class="secondary-btn" style="display:none">Link</button>'
  );
  bodyHtml = bodyHtml.replace(
    '<button type="button" id="btn-copy-invite-pause" class="secondary-btn">Freund einladen (Link kopieren)</button>',
    '<button type="button" id="btn-copy-invite-pause" class="secondary-btn" style="display:none">Link</button>'
  );
  bodyHtml = bodyHtml.replace(
    'Lade lokale Three.js-Engine &amp; 18 .glb-Modelle…',
    'Initialisiere Offline Three.js-Engine &amp; 18 Low-Poly-Modelle…'
  );

  return `<!DOCTYPE html>
<html lang="de">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="description" content="NIGHTFALL — Eigenständiges 3D-Survival-Spiel als einzelne HTML-Datei im stilisierten Flat-Shaded Low-Poly-Dusk-Look." />
  <title>NIGHTFALL — 3D Survival (Standalone HTML)</title>
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%23323C6B'/%3E%3Ccircle cx='16' cy='16' r='8' fill='%23FF881E'/%3E%3C/svg%3E" />
  <style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #1c2238; color: #f0ece2; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", system-ui, sans-serif; }
    .hidden { display: none !important; }
${cssText}
  </style>
</head>
<body>
${bodyHtml}
  <script>
(() => {
'use strict';
${bundleJs}
})();
  </script>
</body>
</html>
`;
}

async function main() {
  const read = (rel) => fs.readFile(path.join(ROOT_DIR, rel), 'utf8');

  const [
    indexHtml,
    cssText,
    threeCore,
    threeModule,
    passJs,
    copyShaderJs,
    lumShaderJs,
    outputShaderJs,
    shaderPassJs,
    maskPassJs,
    renderPassJs,
    bloomPassJs,
    outputPassJs,
    composerJs,
    constantsJs,
    terrainJs,
    gameRoomJs,
    generateModelsJs,
    audioJs,
    modelsJs,
    gameJs,
  ] = await Promise.all([
    read('public/index.html'),
    read('public/css/game.css'),
    read('node_modules/three/build/three.core.min.js'),
    read('node_modules/three/build/three.module.min.js'),
    read('node_modules/three/examples/jsm/postprocessing/Pass.js'),
    read('node_modules/three/examples/jsm/shaders/CopyShader.js'),
    read('node_modules/three/examples/jsm/shaders/LuminosityHighPassShader.js'),
    read('node_modules/three/examples/jsm/shaders/OutputShader.js'),
    read('node_modules/three/examples/jsm/postprocessing/ShaderPass.js'),
    read('node_modules/three/examples/jsm/postprocessing/MaskPass.js'),
    read('node_modules/three/examples/jsm/postprocessing/RenderPass.js'),
    read('node_modules/three/examples/jsm/postprocessing/UnrealBloomPass.js'),
    read('node_modules/three/examples/jsm/postprocessing/OutputPass.js'),
    read('node_modules/three/examples/jsm/postprocessing/EffectComposer.js'),
    read('shared/constants.js'),
    read('shared/terrain.js'),
    read('server/gameRoom.js'),
    read('scripts/generate-models.mjs'),
    read('public/js/audio.js'),
    read('public/js/models.js'),
    read('public/js/game.js'),
  ]);

  const wrapModule = (code, exportsList) => {
    const names = exportsList.join(', ');
    return `const { ${names} } = (() => {\n${code}\nreturn { ${names} };\n})();`;
  };

  const parts = [
    bundleThreeCore(threeCore),
    bundleThreeModule(threeModule),
    bundleThreeAddon(passJs, ['Pass', 'FullScreenQuad']),
    bundleThreeAddon(copyShaderJs, ['CopyShader']),
    bundleThreeAddon(lumShaderJs, ['LuminosityHighPassShader']),
    bundleThreeAddon(outputShaderJs, ['OutputShader']),
    bundleThreeAddon(shaderPassJs, ['ShaderPass']),
    bundleThreeAddon(maskPassJs, ['MaskPass', 'ClearMaskPass']),
    bundleThreeAddon(renderPassJs, ['RenderPass']),
    bundleThreeAddon(bloomPassJs, ['UnrealBloomPass']),
    bundleThreeAddon(outputPassJs, ['OutputPass']),
    bundleThreeAddon(composerJs, ['EffectComposer']),
    stripEsmSyntax(constantsJs),
    wrapModule(stripEsmSyntax(terrainJs), [
      'getTerrainHeight',
      'isWater',
      'getWaterDepth',
      'getTerrainNormal',
      'getTerrainSlope',
      'getTrailDistance',
      'getTerrainColor',
      'clampToWorld',
    ]),
    wrapModule(stripEsmSyntax(gameRoomJs), ['GameRoom']),
    extractStandaloneModelBuilders(generateModelsJs),
    buildLocalSocketBridgeCode(),
    wrapModule(stripEsmSyntax(audioJs), ['SurvivalAudioEngine']),
    wrapModule(patchStandaloneModelsJs(modelsJs), [
      'ModelLibrary',
      'buildBackgroundVista',
      'buildInstancedForestFlora',
      'createFirstPersonWeaponRig',
      'createLayeredLowPolyFire',
      'getVisualTerrainHeight',
    ]),
    patchStandaloneGameJs(gameJs),
  ];

  const bundleJs = parts.join('\n\n');
  const html = patchStandaloneHtmlBody(indexHtml, cssText, bundleJs);

  await fs.writeFile(OUT_FILE, html, 'utf8');
  const sizeKb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1);
  console.log(`✓ Built standalone offline HTML game: ${OUT_FILE} (${sizeKb} KB)`);
}

main().catch((err) => {
  console.error('Standalone build failed:', err);
  process.exit(1);
});
