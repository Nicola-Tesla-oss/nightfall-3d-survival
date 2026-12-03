import * as THREE from 'three';
import {
  BUILD_RECIPES,
  CRAFT_RECIPES,
  LANDMARKS,
  PHASE_LABELS,
  TERRAIN_SEGMENTS,
  TERRAIN_SIZE,
  WATER_LEVEL,
  WEAPONS,
  WEAPON_SLOTS,
  WEATHER_LABELS,
  WORLD_RADIUS,
  sanitizePlayerName,
  sanitizeRoomId,
} from '/shared/constants.js';
import {
  clampToWorld,
  getTerrainColor,
  getTerrainHeight,
  getTerrainSlope,
  isWater,
} from '/shared/terrain.js';
import {
  ModelLibrary,
  buildInstancedForestFlora,
  createFirstPersonWeaponRig,
} from '/js/models.js';
import { SurvivalAudioEngine } from '/js/audio.js';

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function lerpAngle(a, b, t) {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

function randomRoomCode() {
  const words = ['tanne', 'wolf', 'nebel', 'glut', 'fels', 'bach', 'mond', 'lager'];
  const w = words[Math.floor(Math.random() * words.length)];
  const n = Math.floor(10 + Math.random() * 89);
  return `${w}-${n}`;
}

class NightfallPCGame {
  constructor() {
    this.canvas = document.getElementById('game-canvas');
    this.minimapCanvas = document.getElementById('minimap-canvas');
    this.minimapCtx = this.minimapCanvas.getContext('2d');

    const params = new URLSearchParams(window.location.search);
    this.roomId = sanitizeRoomId(params.get('room') || 'forest');

    // Game & Pointer Lock State
    this.joined = false;
    this.myPlayerId = null;
    this.pointerLocked = false;
    this.handbookOpen = false;
    this.pauseOpen = false;
    this.modelsReady = false;
    this.mouseSens = 1.0;

    // Local FPS Camera (instant zero-latency mouse look)
    this.camYaw = 0.42;
    this.camPitch = -0.04;
    this.camPos = new THREE.Vector3(7.6, 2.0, 8.8);
    this.shakeTime = 0;
    this.shakeIntensity = 0;

    // Input & Combat State
    this.keys = new Set();
    this.attackHeld = false;
    this.blocking = false;
    this.bowDrawing = false;
    this.bowCharge = 0;
    this.localSwingAnim = 0;

    // 3D Ghost Placement Build State
    this.buildType = null;
    this.buildYawOffset = 0;
    this.ghostMesh = null;
    this.ghostPose = { x: 0, y: 0, z: 0, yaw: 0, valid: false, snapped: false, reason: '' };

    // Server World State
    this.worldState = {
      dayTime: 0.14,
      dayNumber: 1,
      phase: 'day',
      bloodMoon: false,
      weather: 'clear',
      players: [],
      enemies: [],
      structures: [],
      projectiles: [],
    };
    this.landmarkProps = [];

    // Scene Entity Maps
    this.resourceMeshes = new Map();
    this.structureEntries = new Map();
    this.playerEntries = new Map();
    this.enemyEntries = new Map();
    this.arrowMeshes = new Map();
    this.fallingTrees = [];
    this.particles = [];

    // Subsystems
    this.models = new ModelLibrary();
    this.audio = new SurvivalAudioEngine();
    this.socket = null;
    this._frameCounter = 0;
    this._lastHudUpdate = 0;
    this._bannerTimer = null;
    this._feedbackTimer = null;
    this._lightningFlash = 0;

    this._initThree();
    this._initMinimapTerrainCache();
    this._bindUI();
    this._bindInput();
    this._boot();
  }

  /* ==========================================================================
   * THREE.JS SCENE, TERRAIN, WATER, INSTANCED FLORA, RAIN & WEAPON RIG
   * ========================================================================== */
  _initThree() {
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x88b4c9);
    this.scene.fog = new THREE.FogExp2(0x7ca7b8, 0.011);

    this.camera = new THREE.PerspectiveCamera(74, window.innerWidth / window.innerHeight, 0.08, 290);
    this.camera.rotation.order = 'YXZ';

    // First-Person Weapon Rig (Axe, Spear, Bow, Torch)
    this.fpRig = createFirstPersonWeaponRig();
    this.fpTorchLight = new THREE.PointLight(0xff9234, 0, 28, 1.32);
    this.fpTorchLight.position.set(-0.22, 0.08, -0.58);
    this.camera.add(this.fpRig.rig);
    this.camera.add(this.fpTorchLight);
    this.fpRig.rig.visible = false;
    this.scene.add(this.camera);

    // Lighting
    this.hemiLight = new THREE.HemisphereLight(0xbcd8eb, 0x263522, 0.9);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff1d6, 1.55);
    this.sunLight.position.set(45, 72, 30);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 6;
    this.sunLight.shadow.camera.far = 230;
    const d = 88;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.ambientNight = new THREE.AmbientLight(0x1b2a42, 0.16);
    this.scene.add(this.ambientNight);

    // Celestial Orb (Sun / Moon / Blood Moon)
    this.celestialOrb = new THREE.Mesh(
      new THREE.IcosahedronGeometry(5.2, 1),
      new THREE.MeshBasicMaterial({ color: 0xffe4a0, fog: false })
    );
    this.scene.add(this.celestialOrb);

    this._buildStarfield();
    this._buildTerrainMesh();
    this._buildWaterPlane();
    this._buildRainSystem();
    this._buildFireflies();

    // Lush GPU-Instanced Grass, Ferns, Mossy Fallen Logs & Pebbles
    buildInstancedForestFlora(this.scene);

    this.worldGroup = new THREE.Group();
    this.scene.add(this.worldGroup);

    this.ghostGroup = new THREE.Group();
    this.scene.add(this.ghostGroup);

    window.addEventListener('resize', () => {
      this.renderer.setSize(window.innerWidth, window.innerHeight, false);
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
    });
  }

  _buildTerrainMesh() {
    const geo = new THREE.PlaneGeometry(TERRAIN_SIZE, TERRAIN_SIZE, TERRAIN_SEGMENTS, TERRAIN_SEGMENTS);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const y = getTerrainHeight(x, z);
      pos.setY(i, y);
      const c = getTerrainColor(x, z, y);
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.02,
      flatShading: true,
    });
    this.terrainMesh = new THREE.Mesh(geo, mat);
    this.terrainMesh.receiveShadow = true;
    this.scene.add(this.terrainMesh);
  }

  _buildWaterPlane() {
    const waterGeo = new THREE.PlaneGeometry(210, 210, 32, 32);
    waterGeo.rotateX(-Math.PI / 2);
    this.waterMaterial = new THREE.MeshStandardMaterial({
      color: 0x1d5263,
      roughness: 0.18,
      metalness: 0.32,
      transparent: true,
      opacity: 0.78,
      flatShading: true,
    });
    this.waterMesh = new THREE.Mesh(waterGeo, this.waterMaterial);
    this.waterMesh.position.y = WATER_LEVEL;
    this.waterMesh.receiveShadow = true;
    this.scene.add(this.waterMesh);
  }

  _buildStarfield() {
    const count = 480;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.random() * Math.PI * 0.45;
      const r = 210;
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = r * Math.cos(phi) + 14;
      positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.starMaterial = new THREE.PointsMaterial({
      color: 0xdceaff,
      size: 1.6,
      transparent: true,
      opacity: 0,
      fog: false,
      depthWrite: false,
    });
    this.scene.add(new THREE.Points(geo, this.starMaterial));
  }

  _buildRainSystem() {
    const drops = 950;
    const positions = new Float32Array(drops * 6);
    this._rainVelocities = new Float32Array(drops);
    for (let i = 0; i < drops; i++) {
      const x = (Math.random() - 0.5) * 44;
      const y = Math.random() * 24;
      const z = (Math.random() - 0.5) * 44;
      positions[i * 6] = x;
      positions[i * 6 + 1] = y;
      positions[i * 6 + 2] = z;
      positions[i * 6 + 3] = x - 0.14;
      positions[i * 6 + 4] = y - 0.85;
      positions[i * 6 + 5] = z;
      this._rainVelocities[i] = 22 + Math.random() * 10;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.LineBasicMaterial({
      color: 0xb7d4e8,
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
    });
    this.rainLines = new THREE.LineSegments(geo, mat);
    this.rainLines.visible = false;
    this.scene.add(this.rainLines);
  }

  _buildFireflies() {
    const count = 130;
    const pos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 8 + Math.sqrt(Math.random()) * 78;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      pos[i * 3] = x;
      pos[i * 3 + 1] = Math.max(WATER_LEVEL + 0.5, getTerrainHeight(x, z)) + 0.6 + Math.random() * 2.5;
      pos[i * 3 + 2] = z;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.fireflyMat = new THREE.PointsMaterial({
      color: 0xffe484,
      size: 0.24,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.fireflies = new THREE.Points(geo, this.fireflyMat);
    this.scene.add(this.fireflies);
  }

  _initMinimapTerrainCache() {
    // Pre-bake static terrain & water map image for super fast 60fps minimap rendering
    const size = 180;
    this.minimapBg = document.createElement('canvas');
    this.minimapBg.width = size;
    this.minimapBg.height = size;
    const ctx = this.minimapBg.getContext('2d');
    const img = ctx.createImageData(size, size);

    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        const wx = ((px / size) * 2 - 1) * WORLD_RADIUS;
        const wz = ((py / size) * 2 - 1) * WORLD_RADIUS;
        const h = getTerrainHeight(wx, wz);
        const idx = (py * size + px) * 4;
        if (Math.hypot(wx, wz) > WORLD_RADIUS) {
          img.data[idx] = 10;
          img.data[idx + 1] = 15;
          img.data[idx + 2] = 12;
          img.data[idx + 3] = 255;
        } else if (h < WATER_LEVEL) {
          img.data[idx] = 28;
          img.data[idx + 1] = 84;
          img.data[idx + 2] = 104;
          img.data[idx + 3] = 255;
        } else {
          const shade = Math.max(0, Math.min(1, (h + 1.5) / 8));
          img.data[idx] = Math.round(22 + shade * 38);
          img.data[idx + 1] = Math.round(44 + shade * 46);
          img.data[idx + 2] = Math.round(24 + shade * 28);
          img.data[idx + 3] = 255;
        }
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  /* ==========================================================================
   * BOOT, SOCKET CONNECTION & 1-CLICK PC JOIN
   * ========================================================================== */
  async _boot() {
    const savedName = localStorage.getItem('nightfall_pc_name') || '';
    document.getElementById('input-name').value = savedName;
    document.getElementById('input-room').value = this.roomId;

    const stats = await this.models.loadAll();
    this.modelsReady = true;
    const pill = document.getElementById('load-status-pill');
    pill.textContent =
      stats.fallbackCount === 0
        ? `Bereit — ${stats.loadedGlb}/${stats.total} prozedurale .glb-Modelle geladen (lokale Three.js-Engine)`
        : `Bereit — ${stats.loadedGlb} .glb + ${stats.fallbackCount} Fallback`;

    const playBtn = document.getElementById('btn-play');
    playBtn.disabled = false;
    playBtn.textContent = 'IN DEN WALD STARTEN';

    this._connectSocket();
    this._lastFrameMs = performance.now();
    requestAnimationFrame((t) => this._animate(t));
  }

  _connectSocket() {
    this.socket = window.io();

    this.socket.on('connect', () => {
      if (!this.joined) {
        this.socket.emit('world:preview', { room: this.roomId }, (res) => {
          if (res?.ok && res.init) {
            this._buildWorldFromInit(res.init);
          }
        });
      }
    });

    this.socket.on('world:state', (tick) => {
      this._applyWorldTick(tick);
    });
  }

  _joinGame() {
    if (!this.modelsReady || !this.socket?.connected) return;
    this.audio.unlock();
    // Request Pointer Lock synchronously inside the user click/submit gesture
    this._requestPointerLockSafe();

    const nameInput = document.getElementById('input-name');
    const roomInput = document.getElementById('input-room');
    const name = sanitizePlayerName(nameInput.value, 'Überlebender');
    this.roomId = sanitizeRoomId(roomInput.value || 'forest');
    localStorage.setItem('nightfall_pc_name', name);

    const url = new URL(window.location.href);
    if (this.roomId !== 'forest') url.searchParams.set('room', this.roomId);
    else url.searchParams.delete('room');
    window.history.replaceState({}, '', url.toString());

    this.socket.emit('player:join', { name, room: this.roomId }, (res) => {
      if (!res?.ok) return;
      this.joined = true;
      this.myPlayerId = res.playerId;
      this._buildWorldFromInit(res.init);

      const me = (res.init.players || []).find((p) => p.id === this.myPlayerId);
      if (me) {
        this.camYaw = me.yaw;
        this.camPitch = me.pitch;
        this.camPos.set(me.x, me.y + 1.66, me.z);
      }

      document.getElementById('join-overlay').classList.add('hidden');
      document.getElementById('join-overlay').hidden = true;
      document.getElementById('hud').classList.remove('hidden');
      document.getElementById('hud').hidden = false;
      document.getElementById('hud-room').textContent = this.roomId;

      this._showBanner('Erkunde das Wrack, den See, das Zeltlager, die Höhle & den Wachturm!');
    });
  }

  _requestPointerLockSafe() {
    try {
      if (this.canvas.requestPointerLock) {
        const res = this.canvas.requestPointerLock();
        if (res && typeof res.catch === 'function') res.catch(() => {});
      }
    } catch {
      // Ignore browser gesture rejections
    }
  }

  /* ==========================================================================
   * WORLD SYNC FROM AUTHORITATIVE SERVER
   * ========================================================================== */
  _clearWorld() {
    while (this.worldGroup.children.length > 0) {
      this.worldGroup.remove(this.worldGroup.children[0]);
    }
    this.resourceMeshes.clear();
    this.structureEntries.clear();
    this.playerEntries.clear();
    this.enemyEntries.clear();
    this.arrowMeshes.clear();
    this.fallingTrees = [];
  }

  _buildWorldFromInit(init) {
    this._clearWorld();
    this.worldState.dayTime = init.dayTime;
    this.worldState.dayNumber = init.dayNumber;
    this.worldState.phase = init.phase;
    this.worldState.bloodMoon = Boolean(init.bloodMoon);
    this.worldState.weather = init.weather || 'clear';
    this.landmarkProps = init.landmarkProps || [];

    // 1. Landmark Props (Plane Wreck, Tents, Dark Cave Arch)
    for (const lm of this.landmarkProps) {
      const m = this.models.instantiate(lm.kind);
      m.position.set(lm.x, lm.y - 0.12, lm.z);
      m.rotation.y = lm.yaw || 0;
      this.worldGroup.add(m);
      if (lm.kind === 'cave_arch') {
        const caveLight = new THREE.PointLight(0xff381c, 16, 18, 1.5);
        caveLight.position.set(lm.x, lm.y + 2.6, lm.z);
        this.worldGroup.add(caveLight);
      }
    }

    // 2. Harvestable Trees, Rocks, Berry Bushes & Supply Crates
    const addProps = (list, modelName) => {
      for (const item of list || []) {
        const mesh = this.models.instantiate(modelName);
        mesh.position.set(item.x, item.y, item.z);
        mesh.rotation.y = item.yaw || 0;
        const s = item.scale || 1;
        mesh.scale.set(s, s, s);
        mesh.visible = Boolean(item.alive);
        this.worldGroup.add(mesh);
        this.resourceMeshes.set(item.id, { mesh, kind: modelName, data: { ...item } });
      }
    };
    addProps(init.trees, 'pine_tree');
    addProps(init.rocks, 'rock');
    addProps(init.bushes, 'bush');
    addProps(init.crates, 'crate');

    this._syncStructures(init.structures || []);
    this._syncPlayers(init.players || []);
    this._syncEnemies(init.enemies || []);
  }

  _applyWorldTick(tick) {
    this.worldState.dayTime = tick.dayTime;
    this.worldState.dayNumber = tick.dayNumber;
    this.worldState.phase = tick.phase;
    this.worldState.bloodMoon = Boolean(tick.bloodMoon);
    this.worldState.weather = tick.weather || 'clear';
    this.worldState.players = tick.players || [];
    this.worldState.enemies = tick.enemies || [];
    this.worldState.structures = tick.structures || [];
    this.worldState.projectiles = tick.projectiles || [];

    for (const upd of tick.resourceUpdates || []) {
      const entry = this.resourceMeshes.get(upd.id);
      if (!entry) continue;
      const wasAlive = entry.data.alive;
      entry.data.alive = upd.alive;
      entry.data.hp = upd.hp;
      if (upd.alive && !wasAlive) {
        entry.mesh.visible = true;
        entry.mesh.rotation.x = 0;
        entry.mesh.rotation.z = 0;
        entry.mesh.position.y = entry.data.y;
      } else if (!upd.alive && entry.kind !== 'pine_tree') {
        entry.mesh.visible = false;
      }
    }

    this._syncStructures(this.worldState.structures);
    this._syncPlayers(this.worldState.players);
    this._syncEnemies(this.worldState.enemies);
    this._syncArrows(this.worldState.projectiles);

    for (const ev of tick.events || []) {
      this._handleWorldEvent(ev);
    }
  }

  _syncStructures(list) {
    const seen = new Set();
    let activeLights = 0;

    for (const s of list) {
      seen.add(s.id);
      let entry = this.structureEntries.get(s.id);
      if (!entry) {
        const group = new THREE.Group();
        const model = this.models.instantiate(s.type);
        group.add(model);

        let flameOuter = null;
        let flameInner = null;
        let light = null;
        let gateDoor = null;

        if (s.type === 'campfire' || s.type === 'torch_stand') {
          const fy = s.type === 'torch_stand' ? 2.86 : 0.72;
          const sc = s.type === 'torch_stand' ? 0.68 : 1.0;
          flameOuter = new THREE.Mesh(
            new THREE.ConeGeometry(0.36 * sc, 1.05 * sc, 6),
            new THREE.MeshBasicMaterial({ color: 0xff7518, transparent: true, opacity: 0.9 })
          );
          flameOuter.position.set(0, fy, 0);
          group.add(flameOuter);

          flameInner = new THREE.Mesh(
            new THREE.ConeGeometry(0.18 * sc, 0.65 * sc, 5),
            new THREE.MeshBasicMaterial({ color: 0xffe484 })
          );
          flameInner.position.set(0, fy - 0.12 * sc, 0);
          group.add(flameInner);

          if (activeLights < 8) {
            light = new THREE.PointLight(0xff8a2b, s.type === 'campfire' ? 36 : 24, 30, 1.32);
            light.position.set(0, fy + 0.55, 0);
            group.add(light);
            activeLights++;
          }
        } else if (s.type === 'cabin') {
          light = new THREE.PointLight(0xffb452, 18, 16, 1.4);
          light.position.set(0.8, 2.0, -1.2);
          group.add(light);
        } else if (s.type === 'watchtower') {
          light = new THREE.PointLight(0xffb85c, 22, 22, 1.4);
          light.position.set(0, 5.5, -1.8);
          group.add(light);
        } else if (s.type === 'gate') {
          model.traverse((obj) => {
            if (obj.name && obj.name.includes('gate_door')) gateDoor = obj;
          });
        }

        group.position.set(s.x, s.y, s.z);
        group.rotation.y = s.yaw || 0;
        this.worldGroup.add(group);
        entry = { group, type: s.type, flameOuter, flameInner, light, gateDoor, data: s };
        this.structureEntries.set(s.id, entry);
      } else {
        entry.data = s;
        if (entry.light) activeLights++;
      }
    }

    for (const [id, entry] of this.structureEntries.entries()) {
      if (!seen.has(id)) {
        this.worldGroup.remove(entry.group);
        this.structureEntries.delete(id);
      }
    }
  }

  _syncPlayers(list) {
    const seen = new Set();
    for (const p of list) {
      seen.add(p.id);
      let entry = this.playerEntries.get(p.id);
      if (!entry) {
        const group = new THREE.Group();
        const avatar = this.models.instantiate('survivor', { tintColor: p.color, cloneMaterials: true });
        group.add(avatar);

        const torchFlame = new THREE.Mesh(
          new THREE.ConeGeometry(0.11, 0.34, 5),
          new THREE.MeshBasicMaterial({ color: 0xffa030 })
        );
        torchFlame.position.set(-0.42, 1.28, -0.45);
        torchFlame.visible = false;
        group.add(torchFlame);

        const torchLight = new THREE.PointLight(0xff9233, 0, 20, 1.4);
        torchLight.position.set(-0.4, 1.65, -0.45);
        group.add(torchLight);

        group.position.set(p.x, p.y, p.z);
        group.rotation.y = p.yaw;
        this.worldGroup.add(group);

        entry = {
          group,
          avatar,
          torchFlame,
          torchLight,
          interp: { x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch },
          data: p,
        };
        this.playerEntries.set(p.id, entry);
      } else {
        entry.data = p;
      }
    }

    for (const [id, entry] of this.playerEntries.entries()) {
      if (!seen.has(id)) {
        this.worldGroup.remove(entry.group);
        this.playerEntries.delete(id);
      }
    }
  }

  _syncEnemies(list) {
    const seen = new Set();
    for (const e of list) {
      seen.add(e.id);
      let entry = this.enemyEntries.get(e.id);
      if (!entry) {
        const group = new THREE.Group();
        const modelKey = ['stalker', 'brute', 'cannibal'].includes(e.variant) ? e.variant : 'cannibal';
        const model = this.models.instantiate(modelKey, { cloneMaterials: true });
        const sc = e.scale || 1;
        model.scale.set(sc, sc, sc);
        group.add(model);

        const eyeColor = e.variant === 'stalker' ? 0xffbb14 : e.variant === 'brute' ? 0xff5a12 : 0xff2814;
        const eyeLight = new THREE.PointLight(eyeColor, 4.5, 8.5, 1.6);
        eyeLight.position.set(0, 1.65 * sc, -0.68 * sc);
        group.add(eyeLight);

        // Burn flame overlay when ignited by torch
        const burnFlame = new THREE.Mesh(
          new THREE.ConeGeometry(0.42 * sc, 1.2 * sc, 6),
          new THREE.MeshBasicMaterial({ color: 0xff7718, transparent: true, opacity: 0.78 })
        );
        burnFlame.position.set(0, 1.15 * sc, 0);
        burnFlame.visible = false;
        group.add(burnFlame);

        group.position.set(e.x, e.y, e.z);
        group.rotation.y = e.yaw;
        this.worldGroup.add(group);

        entry = {
          group,
          model,
          burnFlame,
          interp: { x: e.x, y: e.y, z: e.z, yaw: e.yaw },
          data: e,
        };
        this.enemyEntries.set(e.id, entry);
      } else {
        entry.data = e;
      }
    }

    for (const [id, entry] of this.enemyEntries.entries()) {
      if (!seen.has(id)) {
        this.worldGroup.remove(entry.group);
        this.enemyEntries.delete(id);
      }
    }
  }

  _syncArrows(list) {
    const seen = new Set();
    for (const a of list) {
      seen.add(a.id);
      let mesh = this.arrowMeshes.get(a.id);
      if (!mesh) {
        const grp = new THREE.Group();
        const shaft = new THREE.Mesh(
          new THREE.CylinderGeometry(0.015, 0.015, 0.85, 5),
          new THREE.MeshBasicMaterial({ color: 0xd9b37c })
        );
        shaft.rotation.x = Math.PI / 2;
        grp.add(shaft);
        const tip = new THREE.Mesh(
          new THREE.ConeGeometry(0.038, 0.14, 4),
          new THREE.MeshBasicMaterial({ color: 0xffe484 })
        );
        tip.rotation.x = Math.PI / 2;
        tip.position.z = 0.45;
        grp.add(tip);
        this.worldGroup.add(grp);
        mesh = grp;
        this.arrowMeshes.set(a.id, mesh);
      }
      mesh.position.set(a.x, a.y, a.z);
      mesh.lookAt(a.x + a.vx, a.y + a.vy, a.z + a.vz);
    }

    for (const [id, mesh] of this.arrowMeshes.entries()) {
      if (!seen.has(id)) {
        this.worldGroup.remove(mesh);
        this.arrowMeshes.delete(id);
      }
    }
  }

  _handleWorldEvent(ev) {
    const isMe = ev.playerId === this.myPlayerId;
    switch (ev.type) {
      case 'wood_chop':
        this.audio.playWoodChop();
        this._spawnParticles(ev.x, getTerrainHeight(ev.x, ev.z) + 1.1, ev.z, 0x8b5a2b, 9);
        break;
      case 'tree_fall': {
        this.audio.playTreeFall();
        const treeEntry = this.resourceMeshes.get(ev.targetId);
        if (treeEntry) {
          this.fallingTrees.push({
            mesh: treeEntry.mesh,
            axis: new THREE.Vector3(-(ev.dirZ || 0), 0, ev.dirX || 1).normalize(),
            progress: 0,
          });
        }
        this._spawnParticles(ev.x, getTerrainHeight(ev.x, ev.z) + 1.5, ev.z, 0x3b6e3c, 18);
        break;
      }
      case 'stone_mine':
        this.audio.playStoneMine();
        this._spawnParticles(ev.x, getTerrainHeight(ev.x, ev.z) + 0.8, ev.z, 0x9aa2a8, 10);
        break;
      case 'forage':
        this.audio.playForage();
        this._spawnParticles(ev.x, getTerrainHeight(ev.x, ev.z) + 0.7, ev.z, 0xd92b32, 8);
        break;
      case 'crate_loot':
        this.audio.playCrateLoot();
        this._spawnParticles(ev.x, getTerrainHeight(ev.x, ev.z) + 0.8, ev.z, 0xe59024, 14);
        if (isMe && ev.lootText) this._showBanner(`Frachtkiste geplündert: ${ev.lootText}`);
        break;
      case 'axe_swing':
        this.audio.playAxeSwing();
        break;
      case 'bow_release':
        this.audio.playBowRelease();
        break;
      case 'combat_hit':
      case 'arrow_hit':
        this.audio.playCombatHit(ev.crit);
        this._spawnParticles(ev.x, getTerrainHeight(ev.x, ev.z) + 1.35, ev.z, ev.crit ? 0xffb703 : 0xc92a2a, ev.crit ? 18 : 12);
        if (isMe) {
          this._flashHitMarker(ev.crit);
          this._showCombatFeedback(ev.crit ? `KRIT! -${ev.damage}` : `-${ev.damage}`, ev.crit ? 'crit' : 'block');
        }
        break;
      case 'enemy_killed':
        this.audio.playEnemyKilled();
        this._spawnParticles(ev.x, getTerrainHeight(ev.x, ev.z) + 1.2, ev.z, 0x991b1b, 22);
        if (isMe) {
          this._flashHitMarker(true);
          this._showCombatFeedback(ev.variant === 'brute' ? 'MUTANT BESIEGT!' : 'ERLEDIGT!', 'crit');
        }
        break;
      case 'combat_parry':
        this.audio.playParry();
        if (isMe) {
          this._flashOverlay('fx-parry', 0.9, 340);
          this._showCombatFeedback('PARIERT! KONTER-KRIT!', 'parry');
        }
        break;
      case 'combat_block':
        this.audio.playBlock();
        if (isMe) {
          this._triggerShake(0.18, 0.05);
          this._showCombatFeedback(`GEBLOCKT (-${ev.damage})`, 'block');
        }
        break;
      case 'dodge_evade':
        if (isMe) this._showCombatFeedback('AUSGEWICHEN!', 'parry');
        break;
      case 'player_hurt':
        this.audio.playPlayerHurt();
        if (isMe) {
          this._flashOverlay('fx-hurt', 0.95, 340);
          this._triggerShake(ev.variant === 'brute' ? 0.35 : 0.2, ev.variant === 'brute' ? 0.16 : 0.08);
        }
        break;
      case 'enemy_howl':
        this.audio.playEnemyHowl();
        break;
      case 'brute_roar':
        this.audio.playBruteRoar();
        this._triggerShake(0.32, 0.08);
        this._showBanner('Ein schwerer Wald-Mutant stampft durch die Dunkelheit!', true);
        break;
      case 'bloodmoon_horn':
        this.audio.playBloodMoonHorn();
        break;
      case 'trap_snap':
        this.audio.playTrapSnap();
        this._spawnParticles(ev.x, getTerrainHeight(ev.x, ev.z) + 0.5, ev.z, 0xb91c1c, 14);
        break;
      case 'gate_toggle':
        this.audio.playGateCreak();
        break;
      case 'torch_toggle':
        this.audio.playTorchToggle(ev.on);
        break;
      case 'build':
        this.audio.playBuild();
        this._spawnParticles(ev.x, getTerrainHeight(ev.x, ev.z) + 0.8, ev.z, 0xd99b43, 14);
        if (isMe) this._showBanner(`${ev.name} errichtet!`);
        break;
      case 'craft':
        this.audio.playCrateLoot();
        if (isMe) this._showBanner(`${ev.name} hergestellt!`);
        break;
      case 'eat':
        this.audio.playEat();
        break;
      case 'lightning':
        this._lightningFlash = ev.intensity || 0.9;
        this._flashOverlay('fx-lightning', 0.85, 160);
        setTimeout(() => this.audio.playThunder(), 220 + Math.random() * 450);
        break;
      case 'weather_change':
        this._showBanner(`Wetterwechsel: ${WEATHER_LABELS[ev.weather] || ev.weather}`);
        break;
      case 'player_downed':
        this.audio.playPlayerHurt();
        this._showBanner(`SOS — ${ev.name} ist am Boden!`, true);
        break;
      case 'revive_complete':
        this.audio.playReviveComplete();
        this._showBanner(`${ev.healerName} hat ${ev.targetName} wiederbelebt!`);
        break;
      case 'phase_change':
        if (ev.phase === 'dusk') {
          this.audio.playDuskSignal();
          this._showBanner('Die Dämmerung bricht herein — sichere deine Basis!');
        } else if (ev.phase === 'night') {
          if (ev.bloodMoon) {
            this.audio.playBloodMoonHorn();
            this._showBanner(`BLUTMOND (Nacht ${ev.dayNumber}) — Die Horde greift an!`, true);
          } else {
            this.audio.playEnemyHowl();
            this._showBanner(`Nacht ${ev.dayNumber} — Späher & Kannibalen jagen im Wald…`, true);
          }
        } else if (ev.phase === 'dawn') {
          this.audio.playDawnSignal();
          this._showBanner(`Tag ${ev.dayNumber} — Der Morgen graut! (+20 HP Überlebensbonus)`);
        }
        break;
      default:
        break;
    }
  }

  _spawnParticles(x, y, z, color, count) {
    const geo = new THREE.BoxGeometry(0.15, 0.15, 0.15);
    const mat = new THREE.MeshBasicMaterial({ color });
    for (let i = 0; i < count; i++) {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      this.worldGroup.add(m);
      this.particles.push({
        mesh: m,
        vx: (Math.random() - 0.5) * 5.6,
        vy: 2.2 + Math.random() * 4.6,
        vz: (Math.random() - 0.5) * 5.6,
        life: 0.42 + Math.random() * 0.35,
      });
    }
  }

  _triggerShake(duration, intensity) {
    this.shakeTime = Math.max(this.shakeTime, duration);
    this.shakeIntensity = Math.max(this.shakeIntensity, intensity);
  }

  _flashOverlay(id, opacity, ms) {
    const el = document.getElementById(id);
    if (!el) return;
    el.style.opacity = String(opacity);
    setTimeout(() => {
      el.style.opacity = '0';
    }, ms);
  }

  _flashHitMarker(crit) {
    const el = document.getElementById('hit-marker');
    el.className = `hit-marker show${crit ? ' crit' : ''}`;
    setTimeout(() => {
      el.className = 'hit-marker';
    }, 150);
  }

  _showCombatFeedback(text, cls) {
    const el = document.getElementById('combat-feedback');
    el.textContent = text;
    el.className = `combat-feedback show ${cls}`;
    clearTimeout(this._feedbackTimer);
    this._feedbackTimer = setTimeout(() => {
      el.className = 'combat-feedback';
    }, 800);
  }

  _showBanner(text, danger = false) {
    const el = document.getElementById('event-banner');
    el.textContent = text;
    el.className = `event-banner visible${danger ? ' danger' : ''}`;
    clearTimeout(this._bannerTimer);
    this._bannerTimer = setTimeout(() => {
      el.classList.remove('visible');
    }, 4400);
  }

  /* ==========================================================================
   * 3D GHOST PLACEMENT PREVIEW & AUTOMATIC WALL SNAPPING
   * ========================================================================== */
  _enterBuildMode(recipeId) {
    this._exitBuildMode();
    const recipe = BUILD_RECIPES[recipeId];
    if (!recipe) return;
    this.buildType = recipeId;
    this.buildYawOffset = 0;

    this.ghostMesh = this.models.instantiate(recipeId, { ghost: true });
    this.ghostGroup.add(this.ghostMesh);

    document.getElementById('ghost-name').textContent = recipe.name;
    document.getElementById('build-mode-bar').classList.remove('hidden');
    this._setHandbookOpen(false);
    this._requestPointerLockSafe();
  }

  _exitBuildMode() {
    this.buildType = null;
    if (this.ghostMesh) {
      this.ghostGroup.remove(this.ghostMesh);
      this.ghostMesh = null;
    }
    document.getElementById('build-mode-bar').classList.add('hidden');
  }

  _updateGhostPreview(me) {
    if (!this.buildType || !this.ghostMesh || !me) return;
    const recipe = BUILD_RECIPES[this.buildType];

    // Project along camera look ray to natural ground placement distance
    const pitchFactor = Math.max(0.35, Math.min(1.65, 1.0 - this.camPitch * 1.1));
    const dist = Math.max(3.2, Math.min(10.5, recipe.placeDistance * pitchFactor));
    let px = me.x - Math.sin(this.camYaw) * dist;
    let pz = me.z - Math.cos(this.camYaw) * dist;
    let pyaw = this.camYaw + this.buildYawOffset;
    let snapped = false;

    // Automatic Edge-to-Edge Snapping for Palisade Walls & Gates!
    if (recipe.snappable) {
      let bestSnap = null;
      let bestSnapD = 3.8;
      for (const s of this.worldState.structures) {
        const sRec = BUILD_RECIPES[s.type];
        if (!sRec?.snappable) continue;
        const stepDist = ((sRec.width || 2.8) + (recipe.width || 2.8)) * 0.5;
        const rightX = Math.cos(s.yaw);
        const rightZ = -Math.sin(s.yaw);

        for (const side of [-1, 1]) {
          const cx = s.x + rightX * stepDist * side;
          const cz = s.z + rightZ * stepDist * side;
          const d = Math.hypot(px - cx, pz - cz);
          if (d < bestSnapD) {
            bestSnapD = d;
            bestSnap = { x: cx, z: cz, yaw: s.yaw + this.buildYawOffset };
          }
        }
      }
      if (bestSnap) {
        px = bestSnap.x;
        pz = bestSnap.z;
        pyaw = bestSnap.yaw;
        snapped = true;
      }
    }

    const cl = clampToWorld(px, pz, 5);
    px = cl.x;
    pz = cl.z;
    const py = getTerrainHeight(px, pz);

    // Live validity check matching server rules
    let valid = true;
    let reason = snapped ? 'Eingerastet' : 'Bereit';

    if (me.inventory.wood < recipe.cost.wood || me.inventory.stone < recipe.cost.stone) {
      valid = false;
      reason = 'Zu wenig Ressourcen';
    } else if (isWater(px, pz)) {
      valid = false;
      reason = 'Nicht im Wasser';
    } else if (getTerrainSlope(px, pz) > 0.38) {
      valid = false;
      reason = 'Zu steil';
    } else {
      for (const lm of this.landmarkProps) {
        if (Math.hypot(px - lm.x, pz - lm.z) < lm.radius + recipe.radius * 0.7) {
          valid = false;
          reason = 'Blockiert';
          break;
        }
      }
      if (valid) {
        for (const s of this.worldState.structures) {
          const bothWalls =
            (recipe.snappable && BUILD_RECIPES[s.type]?.snappable) ||
            this.buildType === 'spike_trap' ||
            s.type === 'spike_trap';
          const minSep = bothWalls ? (s.radius + recipe.radius) * 0.62 : s.radius + recipe.radius + 0.25;
          if (Math.hypot(px - s.x, pz - s.z) < minSep) {
            valid = false;
            reason = 'Überschneidung';
            break;
          }
        }
      }
    }

    this.ghostPose = { x: px, y: py, z: pz, yaw: pyaw, valid, snapped, reason };
    this.ghostMesh.position.set(px, py, pz);
    this.ghostMesh.rotation.y = pyaw;

    const gMat = this.ghostMesh.userData.ghostMat;
    if (gMat) {
      gMat.color.setHex(valid ? (snapped ? 0x38bdf8 : 0x22c55e) : 0xef4444);
    }

    const badge = document.getElementById('ghost-validity');
    badge.textContent = reason;
    badge.className = `ghost-badge ${valid ? 'valid' : 'invalid'}`;
  }

  _tryPlaceGhost() {
    if (!this.buildType || !this.ghostPose.valid) return;
    const typeToBuild = this.buildType;
    this.socket.emit(
      'player:build',
      {
        type: typeToBuild,
        x: this.ghostPose.x,
        z: this.ghostPose.z,
        yaw: this.ghostPose.yaw,
      },
      (res) => {
        if (!res?.ok) {
          this._showBanner(res?.reason || 'Platzieren fehlgeschlagen', true);
          return;
        }
        // Keep build mode active if player can still afford another (great for building walls!)
        const me = this._getMyPlayer();
        const rec = BUILD_RECIPES[typeToBuild];
        if (!me || me.inventory.wood < rec.cost.wood || me.inventory.stone < rec.cost.stone) {
          this._exitBuildMode();
        }
      }
    );
  }

  /* ==========================================================================
   * FRAME LOOP: ATMOSPHERE, WATER, RAIN, ANIMATION, WEAPONS, MINIMAP & RENDER
   * ========================================================================== */
  _getMyPlayer() {
    return this.worldState.players.find((p) => p.id === this.myPlayerId) || null;
  }

  _animate(nowMs) {
    requestAnimationFrame((t) => this._animate(t));
    const dt = Math.min(0.05, Math.max(0.001, (nowMs - this._lastFrameMs) / 1000));
    this._lastFrameMs = nowMs;
    const tSec = nowMs * 0.001;

    this._updateAtmosphereAndWeather(dt, tSec);
    this._updateEntities(dt, tSec);
    this._updateFallingTreesAndParticles(dt);

    const me = this._getMyPlayer();

    if (this.joined && me) {
      this._updateFirstPersonCameraAndWeapons(me, dt, tSec);
      this._updateGhostPreview(me);
      this._updateAudio(me, dt);
      if (nowMs - this._lastHudUpdate > 75) {
        this._lastHudUpdate = nowMs;
        this._updateHud(me);
        this._renderMinimap(me);
      }
    } else {
      // Live scenic orbital preview camera behind the 1-Click Join Panel
      const angle = tSec * 0.14;
      const dist = 34;
      this.camera.position.set(Math.cos(angle) * dist + 4, 15.5, Math.sin(angle) * dist - 4);
      this.camera.lookAt(4, 1.5, -2);
      this.fpRig.rig.visible = false;
      this.fpTorchLight.intensity = 0;
    }

    this.renderer.render(this.scene, this.camera);
  }

  _updateAtmosphereAndWeather(dt, tSec) {
    const dayT = this.worldState.dayTime;
    const isBlood = this.worldState.bloodMoon && this.worldState.phase === 'night';
    const weather = this.worldState.weather;

    const skyDay = new THREE.Color(weather === 'storm' ? 0x45535c : weather === 'rain' ? 0x627782 : 0x84b3c9);
    const skyDusk = new THREE.Color(0xc2633d);
    const skyNight = new THREE.Color(isBlood ? 0x26080b : 0x060c16);
    const skyDawn = new THREE.Color(0xd48e68);

    const fogDay = new THREE.Color(weather === 'storm' ? 0x3b4850 : weather === 'fog' ? 0x99aeb5 : 0x7aa4b5);
    const fogDusk = new THREE.Color(0x784032);
    const fogNight = new THREE.Color(isBlood ? 0x2a090c : 0x050a12);
    const fogDawn = new THREE.Color(0x986f60);

    const skyCol = new THREE.Color();
    const fogCol = new THREE.Color();
    let sunIntensity = weather === 'storm' ? 0.65 : weather === 'rain' ? 0.95 : 1.55;
    let hemiIntensity = weather === 'storm' ? 0.45 : 0.88;
    let baseFog = weather === 'fog' ? 0.032 : weather === 'storm' ? 0.024 : weather === 'rain' ? 0.018 : 0.011;
    let starOpacity = 0;

    if (dayT < 0.44) {
      skyCol.copy(skyDay);
      fogCol.copy(fogDay);
    } else if (dayT < 0.60) {
      const k = (dayT - 0.44) / 0.16;
      if (k < 0.5) {
        skyCol.copy(skyDay).lerp(skyDusk, k * 2);
        fogCol.copy(fogDay).lerp(fogDusk, k * 2);
      } else {
        skyCol.copy(skyDusk).lerp(skyNight, (k - 0.5) * 2);
        fogCol.copy(fogDusk).lerp(fogNight, (k - 0.5) * 2);
      }
      sunIntensity = lerp(sunIntensity, isBlood ? 0.42 : 0.28, k);
      hemiIntensity = lerp(hemiIntensity, 0.22, k);
      baseFog = lerp(baseFog, Math.max(baseFog, 0.028), k);
      starOpacity = Math.max(0, (k - 0.45) * 1.8) * (weather === 'clear' ? 1 : 0.25);
    } else if (dayT < 0.88) {
      skyCol.copy(skyNight);
      fogCol.copy(fogNight);
      sunIntensity = isBlood ? 0.45 : 0.28;
      hemiIntensity = isBlood ? 0.24 : 0.2;
      baseFog = Math.max(baseFog, isBlood ? 0.026 : 0.03);
      starOpacity = weather === 'clear' ? 0.92 : 0.18;
    } else {
      const k = (dayT - 0.88) / 0.12;
      if (k < 0.5) {
        skyCol.copy(skyNight).lerp(skyDawn, k * 2);
        fogCol.copy(fogNight).lerp(fogDawn, k * 2);
      } else {
        skyCol.copy(skyDawn).lerp(skyDay, (k - 0.5) * 2);
        fogCol.copy(fogDawn).lerp(fogDay, (k - 0.5) * 2);
      }
      sunIntensity = lerp(0.28, sunIntensity, k);
      hemiIntensity = lerp(0.2, hemiIntensity, k);
      baseFog = lerp(0.03, baseFog, k);
      starOpacity = Math.max(0, 0.9 * (1 - k * 1.9));
    }

    // Lightning flash spike during thunderstorms
    if (this._lightningFlash > 0) {
      this._lightningFlash = Math.max(0, this._lightningFlash - dt * 3.8);
      skyCol.lerp(new THREE.Color(0xcfe4ff), this._lightningFlash * 0.75);
      sunIntensity += this._lightningFlash * 2.8;
    }

    this.scene.background.copy(skyCol);
    this.scene.fog.color.copy(fogCol);
    this.scene.fog.density = baseFog;

    // Celestial Sun / Moon / Blood Moon Orb
    const angle = dayT * Math.PI * 2;
    const isNightPhase = dayT >= 0.58 && dayT <= 0.92;
    const orbAngle = isNightPhase ? angle + Math.PI : angle;
    const ox = Math.cos(orbAngle) * 105;
    const oy = Math.max(18, Math.sin(orbAngle) * 90 + 30);
    const oz = Math.sin(orbAngle * 0.5) * 44;

    this.sunLight.position.set(ox, oy, oz);
    this.sunLight.intensity = sunIntensity;
    this.sunLight.color.setHex(
      isBlood ? 0xe63946 : isNightPhase ? 0x7da4db : dayT > 0.44 && dayT < 0.60 ? 0xff9f5c : 0xfff1d6
    );
    this.hemiLight.intensity = hemiIntensity;
    this.starMaterial.opacity = starOpacity;

    this.celestialOrb.position.set(ox * 1.45, oy * 1.45, oz * 1.45);
    this.celestialOrb.material.color.setHex(isBlood ? 0xe02424 : isNightPhase ? 0xdbeafe : 0xffdf96);

    // Subtle shimmer on forest lake & creek water surface
    this.waterMesh.position.y = WATER_LEVEL + Math.sin(tSec * 1.4) * 0.035;
    this.waterMaterial.color.setHex(isBlood ? 0x3b1216 : isNightPhase ? 0x0b1f2a : 0x1e5c6e);

    // Nighttime fireflies glow
    this.fireflyMat.opacity = isNightPhase && weather !== 'storm' ? 0.55 + Math.sin(tSec * 3.2) * 0.25 : 0;

    // 3D Falling Rain Streaks anchored around the player camera
    const raining = weather === 'rain' || weather === 'storm';
    this.rainLines.visible = raining;
    if (raining) {
      this.rainLines.position.set(this.camera.position.x, this.camera.position.y - 6, this.camera.position.z);
      const posAttr = this.rainLines.geometry.attributes.position;
      const arr = posAttr.array;
      const speedMult = weather === 'storm' ? 1.45 : 1.0;
      for (let i = 0; i < this._rainVelocities.length; i++) {
        const dropDy = this._rainVelocities[i] * speedMult * dt;
        let y = arr[i * 6 + 1] - dropDy;
        if (y < -4) y = 20;
        arr[i * 6 + 1] = y;
        arr[i * 6 + 4] = y - (weather === 'storm' ? 1.15 : 0.78);
      }
      posAttr.needsUpdate = true;
    }
  }

  _updateEntities(dt, tSec) {
    const smooth = Math.min(1, dt * 14);

    // Campfire / Torch Stand flames & Gate swing animation
    for (const entry of this.structureEntries.values()) {
      if (entry.type === 'campfire' || entry.type === 'torch_stand') {
        const fl = 0.86 + Math.sin(tSec * 16 + entry.group.position.x) * 0.14 + Math.cos(tSec * 23) * 0.08;
        if (entry.flameOuter) {
          entry.flameOuter.scale.set(0.92 + fl * 0.16, 0.84 + fl * 0.34, 0.92 + fl * 0.16);
          entry.flameOuter.rotation.y = tSec * 2.5;
        }
        if (entry.light) {
          entry.light.intensity = (entry.type === 'campfire' ? 34 : 22) * fl;
        }
      }
      if (entry.type === 'gate' && entry.gateDoor) {
        const targetY = entry.data.isOpen ? -2.1 : 0;
        entry.gateDoor.position.y = lerp(entry.gateDoor.position.y, targetY, Math.min(1, dt * 10));
      }
    }

    // Remote Players
    for (const [id, entry] of this.playerEntries.entries()) {
      const d = entry.data;
      entry.interp.x = lerp(entry.interp.x, d.x, smooth);
      entry.interp.y = lerp(entry.interp.y, d.y, smooth);
      entry.interp.z = lerp(entry.interp.z, d.z, smooth);
      entry.interp.yaw = lerpAngle(entry.interp.yaw, d.yaw, smooth);

      entry.group.position.set(entry.interp.x, entry.interp.y, entry.interp.z);
      entry.group.rotation.y = entry.interp.yaw;

      const isSelf = id === this.myPlayerId;
      entry.avatar.visible = !isSelf;
      const torchLit = Boolean(d.torchOn && d.status === 'alive');
      entry.torchFlame.visible = !isSelf && torchLit;
      entry.torchLight.intensity = !isSelf && torchLit ? 18 : 0;

      if (!isSelf) {
        if (d.status === 'downed') {
          entry.avatar.rotation.x = Math.PI * 0.42;
          entry.avatar.position.y = 0.22;
        } else {
          entry.avatar.rotation.x = 0;
          entry.avatar.position.y = d.speed > 0.4 ? Math.abs(Math.sin(tSec * (d.isSprinting ? 14 : 9))) * 0.12 : 0;
        }
      }
    }

    // Monsters (Stalkers, Cannibals, Brutes with Wind-Up Telegraph & Burn Visual!)
    for (const entry of this.enemyEntries.values()) {
      const d = entry.data;
      entry.interp.x = lerp(entry.interp.x, d.x, smooth);
      entry.interp.y = lerp(entry.interp.y, d.y, smooth);
      entry.interp.z = lerp(entry.interp.z, d.z, smooth);
      entry.interp.yaw = lerpAngle(entry.interp.yaw, d.yaw, smooth);

      entry.group.position.set(entry.interp.x, entry.interp.y, entry.interp.z);
      entry.group.rotation.y = entry.interp.yaw;

      const rate = d.variant === 'stalker' ? 14 : d.variant === 'brute' ? 7 : 10.5;
      entry.model.position.y = Math.abs(Math.sin(tSec * rate + entry.interp.x)) * 0.14;

      // Clear visual attack wind-up (rears back menacingly so you can time a Right-Click Parry!)
      const targetLeanX = d.windup ? -0.38 : d.staggered ? -0.25 : 0;
      entry.model.rotation.x = lerp(entry.model.rotation.x, targetLeanX, Math.min(1, dt * 14));
      entry.model.rotation.z = d.staggered
        ? Math.sin(tSec * 28) * 0.18
        : Math.sin(tSec * rate + entry.interp.x) * 0.06;

      entry.burnFlame.visible = Boolean(d.burning);
      if (d.burning) {
        entry.burnFlame.rotation.y = tSec * 6;
        entry.burnFlame.scale.y = 0.85 + Math.sin(tSec * 22) * 0.2;
      }
    }
  }

  _updateFirstPersonCameraAndWeapons(me, dt, tSec) {
    const smoothPos = Math.min(1, dt * 18);
    const eyeHeight = me.status === 'downed' ? 0.56 : 1.66;
    const walkPhase = tSec * (me.isSprinting ? 13 : 8.5);
    const moveAmp = Math.min(1, me.speed / 5.5);
    const eyeBob = me.status === 'alive' && me.grounded ? Math.sin(walkPhase) * 0.055 * moveAmp : 0;

    this.camPos.x = lerp(this.camPos.x, me.x, smoothPos);
    this.camPos.y = lerp(this.camPos.y, me.y + eyeHeight + eyeBob, smoothPos);
    this.camPos.z = lerp(this.camPos.z, me.z, smoothPos);

    let sx = 0, sy = 0;
    if (this.shakeTime > 0) {
      this.shakeTime = Math.max(0, this.shakeTime - dt);
      sx = (Math.random() - 0.5) * this.shakeIntensity;
      sy = (Math.random() - 0.5) * this.shakeIntensity;
    }

    this.camera.position.set(this.camPos.x + sx, this.camPos.y + sy, this.camPos.z);
    this.camera.rotation.set(this.camPitch, this.camYaw, 0, 'YXZ');

    // Bow Draw Charge + Dynamic Zoom FOV
    if (this.bowDrawing && me.weapon === 'bow' && me.inventory.arrows > 0 && me.status === 'alive') {
      this.bowCharge = Math.min(1, this.bowCharge + dt / WEAPONS.bow.maxChargeTime);
    } else if (!this.bowDrawing) {
      this.bowCharge = Math.max(0, this.bowCharge - dt * 6);
    }

    const targetFov = this.bowDrawing ? 74 - this.bowCharge * 13 : me.isSprinting ? 78 : 74;
    if (Math.abs(this.camera.fov - targetFov) > 0.1) {
      this.camera.fov = lerp(this.camera.fov, targetFov, Math.min(1, dt * 12));
      this.camera.updateProjectionMatrix();
    }

    // Update Bow Charge Ring SVG
    const bowRing = document.getElementById('bow-charge-ring');
    const bowFg = document.getElementById('bow-ring-fg');
    if (this.bowDrawing && me.weapon === 'bow') {
      bowRing.classList.remove('hidden');
      bowFg.style.strokeDashoffset = String(113.1 * (1 - this.bowCharge));
    } else {
      bowRing.classList.add('hidden');
    }

    // Animate First-Person Weapon Viewmodels
    if (this.localSwingAnim > 0) this.localSwingAnim = Math.max(0, this.localSwingAnim - dt);
    const swing = Math.max(
      me.swingTimer > 0 ? Math.sin((1 - me.swingTimer / 0.34) * Math.PI) : 0,
      this.localSwingAnim > 0 ? Math.sin((1 - this.localSwingAnim / 0.32) * Math.PI) : 0
    );

    const swayX = Math.cos(walkPhase * 0.5) * 0.025 * moveAmp;
    const swayY = Math.abs(Math.sin(walkPhase)) * 0.028 * moveAmp;
    const showRig = me.status === 'alive' && !this.buildType;
    this.fpRig.rig.visible = showRig;

    if (showRig) {
      const w = me.weapon;
      this.fpRig.axeGroup.visible = w === 'axe';
      this.fpRig.spearGroup.visible = w === 'spear';
      this.fpRig.bowGroup.visible = w === 'bow';

      // Right-hand Axe (with Diagonal Guard Block Pose!)
      if (w === 'axe') {
        if (this.blocking) {
          this.fpRig.axeGroup.position.set(0.12 + swayX * 0.4, -0.22 - swayY * 0.4, -0.48);
          this.fpRig.axeGroup.rotation.set(0.15, 0.65, 1.05);
        } else {
          this.fpRig.axeGroup.position.set(0.36 + swayX - swing * 0.16, -0.34 - swayY - swing * 0.08, -0.58 - swing * 0.2);
          this.fpRig.axeGroup.rotation.set(0.18 - swing * 1.32, -0.25 + swing * 0.44, 0.14 + swing * 0.3);
        }
      }

      // Right-hand Spear (Thrust Animation + Guard Block)
      if (w === 'spear') {
        if (this.blocking) {
          this.fpRig.spearGroup.position.set(0.08, -0.22, -0.45);
          this.fpRig.spearGroup.rotation.set(0.2, 0.85, 0.7);
        } else {
          this.fpRig.spearGroup.position.set(0.32 + swayX, -0.28 - swayY, -0.38 - swing * 0.36);
          this.fpRig.spearGroup.rotation.set(0.05, -0.06, 0.04);
        }
      }

      // Hunting Bow + Animated Arrow Pullback
      if (w === 'bow') {
        const pull = this.bowCharge;
        this.fpRig.bowGroup.position.set(
          lerp(0.24, 0.08, pull) + swayX * 0.5,
          lerp(-0.18, -0.1, pull) - swayY * 0.5,
          lerp(-0.56, -0.48, pull)
        );
        this.fpRig.bowGroup.rotation.set(0.02, lerp(-0.14, 0.02, pull), lerp(0.28, 0.1, pull));
        this.fpRig.arrowGroup.visible = me.inventory.arrows > 0;
        this.fpRig.arrowGroup.position.z = pull * 0.26;
        this.fpRig.bowString.position.z = 0.09 + pull * 0.16;
      }

      // Handheld Torch (visible on left when torchOn OR in right/left when torch weapon active)
      const torchLit = Boolean(me.torchOn || w === 'torch');
      this.fpRig.torchGroup.visible = torchLit;
      if (torchLit) {
        const fl = 0.85 + Math.sin(tSec * 22 + me.x) * 0.16;
        const sideX = w === 'torch' ? 0.34 - swing * 0.14 : -0.37;
        this.fpRig.torchGroup.position.set(sideX - swayX, -0.42 - swayY, -0.55 - (w === 'torch' ? swing * 0.18 : 0));
        this.fpRig.torchGroup.rotation.set(0.14 - (w === 'torch' ? swing * 0.9 : 0), w === 'torch' ? -0.18 : 0.2, w === 'torch' ? 0.14 : -0.16);
        this.fpRig.outerFlame.scale.set(fl, 0.86 + fl * 0.32, fl);
        this.fpRig.innerFlame.scale.setScalar(0.9 + fl * 0.16);
        this.fpTorchLight.intensity = 28 * fl;
      } else {
        this.fpTorchLight.intensity = 0;
      }
    } else {
      this.fpTorchLight.intensity = me.torchOn ? 24 : 0;
    }

    // Subtle frost vignette when cold
    const frostEl = document.getElementById('fx-frost');
    frostEl.style.opacity = me.warmth < 32 ? String(((32 - me.warmth) / 32) * 0.92) : '0';
  }

  _updateFallingTreesAndParticles(dt) {
    for (let i = this.fallingTrees.length - 1; i >= 0; i--) {
      const ft = this.fallingTrees[i];
      ft.progress += dt * 1.1;
      const ease = Math.min(1, ft.progress * ft.progress);
      ft.mesh.setRotationFromAxisAngle(ft.axis, ease * (Math.PI * 0.48));
      if (ft.progress > 1.25) ft.mesh.position.y -= dt * 1.8;
      if (ft.progress > 2.0) {
        ft.mesh.visible = false;
        this.fallingTrees.splice(i, 1);
      }
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      p.vy -= 12 * dt;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.position.z += p.vz * dt;
      p.mesh.rotation.x += dt * 6;
      p.mesh.rotation.y += dt * 5;
      p.mesh.scale.setScalar(Math.max(0.01, p.life * 1.5));
      if (p.life <= 0) {
        this.worldGroup.remove(p.mesh);
        this.particles.splice(i, 1);
      }
    }
  }

  _updateAudio(me, dt) {
    let nearestFire = 999;
    for (const s of this.worldState.structures) {
      if (s.type !== 'campfire' && s.type !== 'torch_stand') continue;
      const d = Math.hypot(s.x - me.x, s.z - me.z);
      if (d < nearestFire) nearestFire = d;
    }
    this.audio.updateAmbience(this.worldState.phase, this.worldState.weather, nearestFire, me.sheltered, dt);
  }

  /* ==========================================================================
   * HUD, COMPASS, MINIMAP & SURVIVAL BUILD HANDBOOK
   * ========================================================================== */
  _updateHud(me) {
    const isBlood = this.worldState.bloodMoon && this.worldState.phase === 'night';
    const phasePill = document.getElementById('pill-phase');
    phasePill.classList.toggle('bloodmoon', isBlood);

    document.getElementById('hud-day').textContent = `Tag ${this.worldState.dayNumber}`;
    document.getElementById('hud-phase').textContent = isBlood
      ? 'BLUTMOND'
      : PHASE_LABELS[this.worldState.phase] || this.worldState.phase;
    document.getElementById('hud-weather').textContent =
      WEATHER_LABELS[this.worldState.weather] || this.worldState.weather;
    document.getElementById('phase-dot').dataset.phase = isBlood ? 'bloodmoon' : this.worldState.phase;

    document.getElementById('hud-players').textContent = `${this.worldState.players.length} Spieler`;
    document.getElementById('hud-kills').textContent = `${me.kills} Kills`;

    // Compass heading + nearest Landmark POI
    const dirs = ['N', 'NW', 'W', 'SW', 'S', 'SO', 'O', 'NO'];
    const normYaw = ((this.camYaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    const dirIdx = Math.round(normYaw / (Math.PI / 4)) % 8;
    document.getElementById('compass-heading').textContent = dirs[dirIdx];

    let nearestLm = LANDMARKS[0];
    let nearestLmD = Infinity;
    for (const lm of LANDMARKS) {
      const d = Math.hypot(lm.x - me.x, lm.z - me.z);
      if (d < nearestLmD) {
        nearestLmD = d;
        nearestLm = lm;
      }
    }
    document.getElementById('compass-poi').textContent =
      nearestLmD < 18 ? nearestLm.name : `${nearestLm.name} (${Math.round(nearestLmD)}m)`;

    // Vitals
    document.getElementById('val-hp').textContent = me.hp;
    document.getElementById('bar-hp').style.width = `${me.hp}%`;
    document.getElementById('val-warmth').textContent = me.warmth;
    document.getElementById('bar-warmth').style.width = `${me.warmth}%`;
    document.getElementById('val-hunger').textContent = me.hunger;
    document.getElementById('bar-hunger').style.width = `${me.hunger}%`;
    document.getElementById('val-stamina').textContent = me.stamina;
    document.getElementById('bar-stamina').style.width = `${me.stamina}%`;

    document.getElementById('badge-shelter').classList.toggle('hidden', !me.sheltered);
    document.getElementById('badge-water').classList.toggle('hidden', !me.inWater);
    document.getElementById('badge-block').classList.toggle('hidden', !this.blocking);

    // Inventory & Hotbar
    document.getElementById('res-wood').textContent = me.inventory.wood;
    document.getElementById('res-stone').textContent = me.inventory.stone;
    document.getElementById('res-berries').textContent = me.inventory.berries;
    document.getElementById('res-arrows').textContent = me.inventory.arrows;
    document.getElementById('hotbar-arrows').textContent = `${me.inventory.arrows} Pfeile`;
    document.getElementById('hotbar-torch').textContent = me.torchOn ? `An (${me.torchFuel}%)` : `Aus (${me.torchFuel}%)`;

    document.querySelectorAll('#weapon-hotbar .hotbar-slot').forEach((el) => {
      el.classList.toggle('active', el.dataset.weapon === me.weapon);
    });

    // Context [E] Interact Prompt
    const promptEl = document.getElementById('interact-prompt');
    if (me.interactPrompt && me.status === 'alive' && !this.buildType) {
      promptEl.classList.remove('hidden');
      const pct = Math.round((me.interactPrompt.progress || 0) * 100);
      promptEl.textContent = pct > 0 ? `${me.interactPrompt.label} (${pct}%)` : me.interactPrompt.label;
    } else {
      promptEl.classList.add('hidden');
    }

    // Downed State
    const downedEl = document.getElementById('downed-overlay');
    if (me.status === 'downed') {
      downedEl.classList.remove('hidden');
      const revPct = Math.round((me.reviveProgress || 0) * 100);
      document.getElementById('downed-text').textContent =
        revPct > 0
          ? `Ein Teamkollege belebt dich wieder… ${revPct}%`
          : `Respawn am Wrack in ${me.downedTimer}s — Teamkollegen können dich mit [E] retten.`;
      document.getElementById('downed-fill').style.width = `${revPct}%`;
    } else {
      downedEl.classList.add('hidden');
    }

    if (this.handbookOpen) {
      this._renderHandbook(me);
    }
  }

  _renderMinimap(me) {
    const ctx = this.minimapCtx;
    const S = 180;
    const toMap = (wx, wz) => [
      ((wx / WORLD_RADIUS) * 0.5 + 0.5) * S,
      ((wz / WORLD_RADIUS) * 0.5 + 0.5) * S,
    ];

    ctx.drawImage(this.minimapBg, 0, 0);

    // Landmark pins
    ctx.fillStyle = '#fde68a';
    for (const lm of LANDMARKS) {
      const [mx, my] = toMap(lm.x, lm.z);
      ctx.beginPath();
      ctx.arc(mx, my, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Built Base Structures
    for (const s of this.worldState.structures) {
      const [mx, my] = toMap(s.x, s.z);
      ctx.fillStyle = s.type === 'campfire' || s.type === 'torch_stand' ? '#ff9f1c' : '#d4a373';
      ctx.fillRect(mx - 2, my - 2, 4, 4);
    }

    // Nearby Enemies (within 48m)
    let visibleEnemies = 0;
    for (const e of this.worldState.enemies) {
      if (Math.hypot(e.x - me.x, e.z - me.z) > 52) continue;
      visibleEnemies++;
      const [mx, my] = toMap(e.x, e.z);
      ctx.fillStyle = e.variant === 'brute' ? '#ff3b00' : e.variant === 'stalker' ? '#facc15' : '#ef4444';
      ctx.beginPath();
      ctx.arc(mx, my, e.variant === 'brute' ? 3.8 : 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
    document.getElementById('minimap-enemies').textContent = `${this.worldState.enemies.length} Gegner (${visibleEnemies} nah)`;

    // Players
    for (const p of this.worldState.players) {
      const [mx, my] = toMap(p.x, p.z);
      if (p.id === this.myPlayerId) {
        // Player facing cone
        const fwdX = -Math.sin(this.camYaw);
        const fwdZ = -Math.cos(this.camYaw);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(mx, my);
        ctx.lineTo(mx + fwdX * 11, my + fwdZ * 11);
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(mx, my, 3.8, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(mx, my, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  _setHandbookOpen(open) {
    this.handbookOpen = open;
    const modal = document.getElementById('build-handbook');
    modal.classList.toggle('hidden', !open);
    modal.hidden = !open;
    if (open) {
      this._setPauseOpen(false);
      if (document.pointerLockElement) document.exitPointerLock();
      this._lastHandbookSig = '';
      const me = this._getMyPlayer();
      if (me) this._renderHandbook(me, true);
    }
  }

  _setPauseOpen(open) {
    this.pauseOpen = open;
    const modal = document.getElementById('pause-menu');
    modal.classList.toggle('hidden', !open);
    modal.hidden = !open;
  }

  _renderHandbook(me, force = false) {
    const inv = me.inventory;
    const sig = `${inv.wood}:${inv.stone}:${inv.arrows}`;
    if (!force && sig === this._lastHandbookSig) return;
    this._lastHandbookSig = sig;

    document.getElementById('hb-wood').textContent = inv.wood;
    document.getElementById('hb-stone').textContent = inv.stone;
    document.getElementById('hb-arrows').textContent = inv.arrows;

    const catLabels = {
      survival: 'Überleben & Licht',
      defense: 'Basis-Verteidigung',
      shelter: 'Unterkunft & Turm',
    };

    const grid = document.getElementById('handbook-grid');
    grid.innerHTML = '';

    // 7 Buildable 3D Ghost Structures
    for (const rec of Object.values(BUILD_RECIPES)) {
      const ok = inv.wood >= rec.cost.wood && inv.stone >= rec.cost.stone;
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `bp-card${ok ? ' affordable' : ''}`;
      card.disabled = !ok;
      card.innerHTML = `
        <span class="bp-cat">${catLabels[rec.category] || 'Bauwerk'}</span>
        <strong>${rec.name}</strong>
        <p>${rec.description}</p>
        <span class="bp-cost">${rec.cost.wood} Holz${rec.cost.stone > 0 ? ` • ${rec.cost.stone} Stein` : ''}</span>
      `;
      card.addEventListener('click', () => this._enterBuildMode(rec.id));
      grid.appendChild(card);
    }

    // Arrow Crafting Card
    const arrowRec = CRAFT_RECIPES.arrows;
    const canCraft = inv.wood >= arrowRec.cost.wood && inv.stone >= arrowRec.cost.stone;
    const craftCard = document.createElement('button');
    craftCard.type = 'button';
    craftCard.className = `bp-card${canCraft ? ' affordable' : ''}`;
    craftCard.disabled = !canCraft;
    craftCard.innerHTML = `
      <span class="bp-cat">Munition &amp; Handwerk</span>
      <strong>${arrowRec.name}</strong>
      <p>${arrowRec.description}</p>
      <span class="bp-cost">${arrowRec.cost.wood} Holz • ${arrowRec.cost.stone} Stein</span>
    `;
    craftCard.addEventListener('click', () => {
      this.socket?.emit('player:craft', { recipe: 'arrows' }, (res) => {
        if (res?.ok) this._renderHandbook(this._getMyPlayer() || me);
      });
    });
    grid.appendChild(craftCard);
  }

  /* ==========================================================================
   * UI LISTENERS, POINTER LOCK & MOUSE / KEYBOARD CONTROLS
   * ========================================================================== */
  _bindUI() {
    document.getElementById('join-form').addEventListener('submit', (e) => {
      e.preventDefault();
      this._joinGame();
    });

    document.getElementById('btn-random-room').addEventListener('click', () => {
      const code = randomRoomCode();
      document.getElementById('input-room').value = code;
      this.roomId = code;
    });

    const copyInvite = async (btnId) => {
      const room = sanitizeRoomId(document.getElementById('input-room').value || this.roomId);
      const url = new URL(window.location.origin);
      if (room !== 'forest') url.searchParams.set('room', room);
      try {
        await navigator.clipboard.writeText(url.toString());
        const btn = document.getElementById(btnId);
        const orig = btn.textContent;
        btn.textContent = 'Link kopiert!';
        setTimeout(() => (btn.textContent = orig), 1600);
      } catch {
        this._showBanner(`Einladungslink: ${url.toString()}`);
      }
    };
    document.getElementById('btn-copy-invite-start').addEventListener('click', () => copyInvite('btn-copy-invite-start'));
    document.getElementById('btn-copy-invite-pause').addEventListener('click', () => copyInvite('btn-copy-invite-pause'));

    document.getElementById('btn-close-handbook').addEventListener('click', () => {
      this._setHandbookOpen(false);
      this._requestPointerLockSafe();
    });

    document.getElementById('btn-resume').addEventListener('click', () => {
      this._setPauseOpen(false);
      this._requestPointerLockSafe();
    });

    document.getElementById('btn-open-build-from-pause').addEventListener('click', () => {
      this._setHandbookOpen(true);
    });

    document.getElementById('slider-sens').addEventListener('input', (e) => {
      this.mouseSens = Number(e.target.value) || 1.0;
    });

    document.getElementById('slider-vol').addEventListener('input', (e) => {
      this.audio.unlock();
      this.audio.setVolume(Number(e.target.value));
    });

    document.querySelectorAll('[data-phase]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.socket?.emit('world:setPhase', { phase: btn.dataset.phase });
      });
    });

    document.querySelectorAll('[data-weather]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.socket?.emit('world:setWeather', { weather: btn.dataset.weather });
      });
    });

    document.getElementById('btn-respawn').addEventListener('click', () => {
      this.socket?.emit('player:respawn');
      this._setPauseOpen(false);
      this._requestPointerLockSafe();
    });
  }

  _bindInput() {
    document.addEventListener('pointerlockchange', () => {
      this.pointerLocked = document.pointerLockElement === this.canvas;
      if (!this.pointerLocked && this.joined && !this.handbookOpen) {
        this.attackHeld = false;
        this.blocking = false;
        this.bowDrawing = false;
        this.keys.clear();
        this._setPauseOpen(true);
      } else if (this.pointerLocked) {
        this._setPauseOpen(false);
      }
    });

    // Click canvas while joined to re-engage Pointer Lock
    this.canvas.addEventListener('click', () => {
      if (this.joined && !this.pointerLocked && !this.handbookOpen && !this.pauseOpen) {
        this._requestPointerLockSafe();
      }
    });

    document.addEventListener('mousemove', (e) => {
      if (!this.pointerLocked || !this.joined) return;
      const sens = 0.0022 * this.mouseSens;
      this.camYaw -= e.movementX * sens;
      this.camPitch = Math.max(-1.32, Math.min(1.32, this.camPitch - e.movementY * sens));
    });

    window.addEventListener('contextmenu', (e) => {
      if (this.joined) e.preventDefault();
    });

    window.addEventListener('mousedown', (e) => {
      if (!this.joined || !this.pointerLocked || this.handbookOpen || this.pauseOpen) return;
      this.audio.unlock();
      const me = this._getMyPlayer();
      if (!me || me.status !== 'alive') return;

      if (e.button === 0) {
        // Left-Click: Place 3D Ghost OR Draw Bow OR Melee Swing
        if (this.buildType) {
          this._tryPlaceGhost();
          return;
        }
        if (me.weapon === 'bow') {
          if (me.inventory.arrows <= 0) {
            this._showBanner('Keine Pfeile! Drücke [B] zum Craften.', true);
            return;
          }
          this.bowDrawing = true;
          this.bowCharge = 0.12;
        } else {
          this.attackHeld = true;
          this.localSwingAnim = 0.32;
          this.socket?.emit('player:attack');
        }
      } else if (e.button === 2) {
        // Right-Click: Cancel Build Mode OR Block / Timed Parry
        if (this.buildType) {
          this._exitBuildMode();
          return;
        }
        if (WEAPONS[me.weapon]?.canBlock) {
          this.blocking = true;
        }
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) {
        this.attackHeld = false;
        if (this.bowDrawing) {
          const charge = this.bowCharge;
          this.bowDrawing = false;
          this.bowCharge = 0;
          this.socket?.emit('player:shootArrow', {
            charge,
            yaw: this.camYaw,
            pitch: this.camPitch,
          });
        }
      } else if (e.button === 2) {
        this.blocking = false;
      }
    });

    window.addEventListener(
      'wheel',
      (e) => {
        if (!this.joined || !this.pointerLocked) return;
        const dir = e.deltaY > 0 ? 1 : -1;
        if (this.buildType) {
          this.buildYawOffset += dir * (Math.PI / 12); // 15° snap rotation
          return;
        }
        const me = this._getMyPlayer();
        if (!me) return;
        const idx = WEAPON_SLOTS.indexOf(me.weapon);
        const next = WEAPON_SLOTS[(idx + dir + WEAPON_SLOTS.length) % WEAPON_SLOTS.length];
        this.socket?.emit('player:weapon', { weapon: next });
      },
      { passive: true }
    );

    window.addEventListener('keydown', (e) => {
      if (e.target && ['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;
      if (!this.joined) return;
      this.keys.add(e.code);

      if (e.code === 'KeyB') {
        e.preventDefault();
        if (this.handbookOpen) {
          this._setHandbookOpen(false);
          this._requestPointerLockSafe();
        } else {
          this._exitBuildMode();
          this._setHandbookOpen(true);
        }
        return;
      }

      if (e.code === 'Escape' || e.code === 'KeyP') {
        if (this.handbookOpen) {
          this._setHandbookOpen(false);
          this._requestPointerLockSafe();
        } else if (this.buildType) {
          this._exitBuildMode();
        } else if (this.pauseOpen) {
          this._setPauseOpen(false);
          this._requestPointerLockSafe();
        } else {
          if (document.pointerLockElement) document.exitPointerLock();
          this._setPauseOpen(true);
        }
        return;
      }

      if (this.handbookOpen || this.pauseOpen) return;

      if (e.code === 'Digit1') this.socket?.emit('player:weapon', { weapon: 'axe' });
      else if (e.code === 'Digit2') this.socket?.emit('player:weapon', { weapon: 'spear' });
      else if (e.code === 'Digit3') this.socket?.emit('player:weapon', { weapon: 'bow' });
      else if (e.code === 'Digit4') this.socket?.emit('player:weapon', { weapon: 'torch' });
      else if (e.code === 'Space') {
        e.preventDefault();
        this.socket?.emit('player:jump');
      } else if (e.code === 'KeyC' || e.code === 'ControlLeft') {
        this.socket?.emit('player:dodge');
      } else if (e.code === 'KeyE') {
        this.socket?.emit('player:interact');
      } else if (e.code === 'KeyF') {
        this.socket?.emit('player:torch');
      } else if (e.code === 'KeyQ') {
        this.socket?.emit('player:eat', {}, (res) => {
          if (res && !res.ok && res.reason) this._showBanner(res.reason);
        });
      } else if (e.code === 'KeyR' && this.buildType) {
        this.buildYawOffset += Math.PI / 12;
      } else if (e.code === 'KeyM') {
        document.getElementById('minimap-box').classList.toggle('expanded');
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    // Authoritative 20 Hz PC Input Stream
    setInterval(() => {
      if (!this.joined || !this.socket?.connected) return;
      const locked = this.pointerLocked && !this.handbookOpen && !this.pauseOpen;
      const moveY = locked ? (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0) : 0;
      const moveX = locked ? (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0) : 0;
      const sprint = locked && (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight'));
      const interactHeld = locked && this.keys.has('KeyE');

      this.socket.emit('player:input', {
        moveX,
        moveY,
        yaw: this.camYaw,
        pitch: this.camPitch,
        sprint,
        blocking: locked && this.blocking,
        interactHeld,
        attackHeld: locked && this.attackHeld,
      });
    }, 50);
  }
}

new NightfallPCGame();
