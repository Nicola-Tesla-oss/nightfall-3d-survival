import * as THREE from 'three';
import {
  PHASE_LABELS,
  TERRAIN_SEGMENTS,
  TERRAIN_SIZE,
  WORLD_RADIUS,
  sanitizeDisplayId,
  sanitizeRoomId,
} from '/shared/constants.js';
import { getTerrainColor, getTerrainHeight } from '/shared/terrain.js';
import { ModelLibrary, createFirstPersonRig } from '/js/models.js';
import { SurvivalAudioEngine } from '/js/audio.js';

function randomDisplayId() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  for (let i = 0; i < 4; i++) {
    suffix += chars[Math.floor(Math.random() * chars.length)];
  }
  return `IPAD-${suffix}`;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function lerpAngle(a, b, t) {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

class NightfallDisplayApp {
  constructor() {
    this.canvas = document.getElementById('game-canvas');
    this.splitHudEl = document.getElementById('splitscreen-hud');
    this.loadingOverlay = document.getElementById('loading-overlay');
    this.loadingStatus = document.getElementById('loading-status');

    // Session Identity (unique per iPad, shared world per room)
    const params = new URLSearchParams(window.location.search);
    const storedDisplay = sessionStorage.getItem('nightfall_display_id');
    const chosenDisplay = params.get('display') || storedDisplay || randomDisplayId();
    this.displayId = sanitizeDisplayId(chosenDisplay);
    sessionStorage.setItem('nightfall_display_id', this.displayId);

    this.roomId = sanitizeRoomId(params.get('room') || 'forest');
    this._syncUrlParams();

    // Modes & State
    this.cameraMode = 'overview'; // 'overview' | 'splitscreen'
    this.autoFollow = false;
    this.soloActive = false;
    this.soloPlayerId = null;

    this.worldState = {
      dayTime: 0.14,
      dayNumber: 1,
      phase: 'day',
      players: [],
      enemies: [],
      structures: [],
    };

    // Scene Object Maps
    this.resourceMeshes = new Map(); // id -> { mesh, kind, data }
    this.structureEntries = new Map(); // id -> { group, type, flameOuter, flameInner, light, data }
    this.playerEntries = new Map(); // id -> { group, beacon, torchLight, torchFlame, interp, data }
    this.enemyEntries = new Map(); // id -> { group, interp, data }
    this.fallingTrees = [];
    this.particles = [];

    // Bird's-Eye Overview Camera State
    this.overviewTarget = new THREE.Vector3(2, 0, 2);
    this.overviewDesiredTarget = new THREE.Vector3(2, 0, 2);
    this.overviewDistance = 38;
    this.overviewDesiredDistance = 38;
    this.overviewPitch = 0.88; // radians (~50° tactical angle)
    this.overviewYaw = 0.35;

    // Touch / Mouse Pan & Pinch State
    this.activePointers = new Map();
    this.prevPinchDist = null;
    this.isPointerDragging = false;
    this.lastDragPos = { x: 0, y: 0 };

    // Solo Keyboard State
    this.keys = new Set();
    this.soloInputTimer = null;

    // HUD Cache
    this._lastLayoutSignature = '';
    this._vpDomCards = [];
    this._bannerTimeout = null;
    this._lastHudSync = 0;

    // Subsystems
    this.models = new ModelLibrary();
    this.audio = new SurvivalAudioEngine();
    this.socket = null;

    this._initThree();
    this._bindUI();
    this._bindCanvasGestures();
    this._bindKeyboard();
    this._boot();
  }

  _syncUrlParams() {
    const url = new URL(window.location.href);
    url.searchParams.set('display', this.displayId);
    if (this.roomId !== 'forest') {
      url.searchParams.set('room', this.roomId);
    } else {
      url.searchParams.delete('room');
    }
    window.history.replaceState({}, '', url.toString());
  }

  /* ==========================================================================
   * THREE.JS SCENE, TERRAIN, SKY, LIGHTING & CAMERAS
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
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this._frameCounter = 0;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x88b3c9);
    this.scene.fog = new THREE.FogExp2(0x88b3c9, 0.011);

    // Cameras
    this.overviewCamera = new THREE.PerspectiveCamera(48, window.innerWidth / window.innerHeight, 0.4, 290);
    this.tacticalQuadCamera = new THREE.PerspectiveCamera(48, 1, 0.4, 280);
    this.fpCamera = new THREE.PerspectiveCamera(74, 1, 0.08, 220);
    this.fpCamera.rotation.order = 'YXZ';

    // First-Person Viewmodel Rig attached to fpCamera
    this.fpRigData = createFirstPersonRig();
    this.fpTorchLight = new THREE.PointLight(0xff9234, 0, 26, 1.35);
    this.fpTorchLight.position.set(-0.22, 0.05, -0.55);
    this.fpCamera.add(this.fpRigData.rig);
    this.fpCamera.add(this.fpTorchLight);
    this.fpRigData.rig.visible = false;
    this.scene.add(this.fpCamera);

    // Atmospheric Lighting
    this.hemiLight = new THREE.HemisphereLight(0xbcd8eb, 0x2d3c28, 0.85);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff1d6, 1.5);
    this.sunLight.position.set(42, 65, 28);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.near = 8;
    this.sunLight.shadow.camera.far = 210;
    const d = 74;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Subtle moon/night ambient fill so silhouettes and glowing eyes pop dramatically
    this.ambientNight = new THREE.AmbientLight(0x1b2a42, 0.16);
    this.scene.add(this.ambientNight);

    // Sun & Moon sky disc
    this.celestialOrb = new THREE.Mesh(
      new THREE.IcosahedronGeometry(4.2, 1),
      new THREE.MeshBasicMaterial({ color: 0xffe4a0, fog: false })
    );
    this.scene.add(this.celestialOrb);

    // Starfield Dome for Dusk / Night
    this._buildStarfield();

    // Shared Deterministic Terrain Mesh
    this._buildTerrainMesh();

    // Subtle forest boundary ring fog visual
    this.worldGroup = new THREE.Group();
    this.scene.add(this.worldGroup);

    window.addEventListener('resize', () => this._handleResize());
  }

  _buildTerrainMesh() {
    const geo = new THREE.PlaneGeometry(
      TERRAIN_SIZE,
      TERRAIN_SIZE,
      TERRAIN_SEGMENTS,
      TERRAIN_SEGMENTS
    );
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

  _buildStarfield() {
    const count = 420;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.random() * Math.PI * 0.44;
      const r = 185;
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = r * Math.cos(phi) + 12;
      positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.starMaterial = new THREE.PointsMaterial({
      color: 0xd8e8ff,
      size: 1.5,
      transparent: true,
      opacity: 0,
      fog: false,
      depthWrite: false,
    });
    this.stars = new THREE.Points(geo, this.starMaterial);
    this.scene.add(this.stars);
  }

  _handleResize() {
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.overviewCamera.aspect = window.innerWidth / window.innerHeight;
    this.overviewCamera.updateProjectionMatrix();
    this._lastLayoutSignature = '';
  }

  /* ==========================================================================
   * BOOT SEQUENCE: LOAD GLB MODELS + CONNECT SOCKET + FETCH QR
   * ========================================================================== */
  async _boot() {
    this._updateHeaderIdentity();
    this._refreshQrCode();

    this.loadingStatus.textContent = 'Lade 10 prozedurale Low-Poly-glTF-Modelle…';
    const stats = await this.models.loadAll();
    const modelTag = document.getElementById('model-status-tag');
    if (modelTag) {
      modelTag.textContent =
        stats.fallbackCount === 0
          ? `${stats.loadedGlb}/${stats.total} .glb Modelle aktiv`
          : `${stats.loadedGlb} .glb + ${stats.fallbackCount} Fallback`;
    }

    this.loadingStatus.textContent = 'Verbinde mit geteilter 3D-Welt…';
    this._connectSocket();

    this._lastFrameMs = performance.now();
    requestAnimationFrame((t) => this._animate(t));
  }

  _connectSocket() {
    if (this.socket) {
      this.socket.disconnect();
    }
    this.socket = window.io();

    this.socket.on('connect', () => {
      this.socket.emit('display:join', {
        displayId: this.displayId,
        room: this.roomId,
      });
    });

    this.socket.on('world:init', (snapshot) => {
      this._buildWorldFromInit(snapshot);
      this.loadingOverlay.classList.add('done');
    });

    this.socket.on('world:state', (tick) => {
      this._applyWorldTick(tick);
    });
  }

  async _refreshQrCode() {
    try {
      const q = new URLSearchParams({ display: this.displayId, room: this.roomId });
      const res = await fetch(`/api/qr?${q.toString()}`);
      const data = await res.json();
      if (!data.ok) return;

      document.getElementById('qr-image').src = data.qrDataUrl;
      document.getElementById('qr-url-input').value = data.url;
      document.getElementById('qr-display-label').textContent = this.displayId;

      const modeLabels = {
        public_url: 'Public URL (Hosting)',
        reverse_proxy: 'Reverse Proxy (HTTPS/Host)',
        lan_auto: `LAN Auto-IP (${data.lanIp})`,
        direct: 'Direktverbindung',
      };
      document.getElementById('qr-network-mode').textContent =
        modeLabels[data.resolveMode] || data.resolveMode;
    } catch (err) {
      console.warn('Failed to fetch QR:', err);
    }
  }

  /* ==========================================================================
   * WORLD SYNC FROM AUTHORITATIVE SERVER
   * ========================================================================== */
  _clearWorldObjects() {
    while (this.worldGroup.children.length > 0) {
      this.worldGroup.remove(this.worldGroup.children[0]);
    }
    this.resourceMeshes.clear();
    this.structureEntries.clear();
    this.playerEntries.clear();
    this.enemyEntries.clear();
    this.fallingTrees = [];
  }

  _buildWorldFromInit(init) {
    this._clearWorldObjects();

    this.worldState.dayTime = init.dayTime;
    this.worldState.dayNumber = init.dayNumber;
    this.worldState.phase = init.phase;

    // 1. Crashed Plane Wreck Landmark
    if (init.planeWreck) {
      const wreck = this.models.instantiate('plane_wreck');
      wreck.position.set(init.planeWreck.x, init.planeWreck.y - 0.15, init.planeWreck.z);
      wreck.rotation.y = init.planeWreck.yaw;
      this.worldGroup.add(wreck);
    }

    // 2. Resource Props (Trees, Rocks, Bushes, Supply Crates)
    const addResources = (list, modelName) => {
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
    addResources(init.trees, 'pine_tree');
    addResources(init.rocks, 'rock');
    addResources(init.bushes, 'bush');
    addResources(init.crates, 'crate');

    // 3. Structures, Players, Enemies
    this._syncStructures(init.structures || []);
    this._syncPlayers(init.players || []);
    this._syncEnemies(init.enemies || []);
    this._updatePhaseHud();
    this._updateRosterHud();
  }

  _applyWorldTick(tick) {
    this.worldState.dayTime = tick.dayTime;
    this.worldState.dayNumber = tick.dayNumber;
    this.worldState.phase = tick.phase;
    this.worldState.players = tick.players || [];
    this.worldState.enemies = tick.enemies || [];
    this.worldState.structures = tick.structures || [];

    // Apply changed resources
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

    // Handle discrete world events (audio, particles, falling trees, banners)
    for (const ev of tick.events || []) {
      this._handleWorldEvent(ev);
    }

    // Track if our local solo player is still active
    const mySolo = this.worldState.players.find(
      (p) => p.displayId === this.displayId && p.isLocalSolo
    );
    this.soloActive = Boolean(mySolo);
    this.soloPlayerId = mySolo?.id || null;
    document.getElementById('btn-solo-toggle').classList.toggle('active', this.soloActive);
    document.getElementById('solo-hints').classList.toggle('hidden', !this.soloActive);
  }

  _syncStructures(list) {
    const seen = new Set();
    let activePointLights = 0;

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

        if (s.type === 'campfire') {
          flameOuter = new THREE.Mesh(
            new THREE.ConeGeometry(0.36, 1.05, 6),
            new THREE.MeshBasicMaterial({ color: 0xff7518, transparent: true, opacity: 0.88 })
          );
          flameOuter.position.set(0, 0.72, 0);
          group.add(flameOuter);

          flameInner = new THREE.Mesh(
            new THREE.ConeGeometry(0.18, 0.65, 5),
            new THREE.MeshBasicMaterial({ color: 0xffe484 })
          );
          flameInner.position.set(0, 0.58, 0);
          group.add(flameInner);

          if (activePointLights < 6) {
            light = new THREE.PointLight(0xff8a2b, 32, 30, 1.35);
            light.position.set(0, 1.45, 0);
            group.add(light);
            activePointLights++;
          }
        } else if (s.type === 'cabin') {
          light = new THREE.PointLight(0xffb452, 16, 16, 1.4);
          light.position.set(0.8, 2.0, -1.2);
          group.add(light);
        }

        group.position.set(s.x, s.y, s.z);
        group.rotation.y = s.yaw || 0;
        this.worldGroup.add(group);
        entry = { group, type: s.type, flameOuter, flameInner, light, data: s };
        this.structureEntries.set(s.id, entry);
      } else {
        entry.data = s;
        if (entry.light) activePointLights++;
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
        const avatar = this.models.instantiate('survivor', {
          tintColor: p.color,
          cloneMaterials: true,
        });
        group.add(avatar);

        // Tactical Overview Ring & Direction Arrow (hidden during First-Person renders)
        const beacon = new THREE.Group();
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(0.65, 0.92, 20),
          new THREE.MeshBasicMaterial({
            color: p.color,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 0.85,
          })
        );
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 0.14;
        beacon.add(ring);

        const arrow = new THREE.Mesh(
          new THREE.ConeGeometry(0.28, 0.6, 4),
          new THREE.MeshBasicMaterial({ color: p.color })
        );
        arrow.rotation.x = -Math.PI / 2;
        arrow.position.set(0, 0.25, -1.15);
        beacon.add(arrow);

        const overheadMarker = new THREE.Mesh(
          new THREE.OctahedronGeometry(0.26, 0),
          new THREE.MeshBasicMaterial({ color: p.color })
        );
        overheadMarker.position.y = 2.65;
        beacon.add(overheadMarker);

        group.add(beacon);

        // 3rd-person handheld torch flame & dynamic warm light
        const torchFlame = new THREE.Mesh(
          new THREE.ConeGeometry(0.11, 0.34, 5),
          new THREE.MeshBasicMaterial({ color: 0xffa030 })
        );
        torchFlame.position.set(-0.42, 1.28, -0.45);
        torchFlame.visible = false;
        group.add(torchFlame);

        const torchLight = new THREE.PointLight(0xff9233, 0, 15, 1.8);
        torchLight.position.set(-0.4, 1.65, -0.45);
        group.add(torchLight);

        group.position.set(p.x, p.y, p.z);
        group.rotation.y = p.yaw;
        this.worldGroup.add(group);

        entry = {
          group,
          avatar,
          beacon,
          overheadMarker,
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
        const model = this.models.instantiate('cannibal', { cloneMaterials: true });
        group.add(model);

        // Subtle glowing eye halo so cannibals look terrifying in nocturnal fog
        const eyeLight = new THREE.PointLight(0xff2e14, 0.9, 5.5, 2.0);
        eyeLight.position.set(0, 1.65, -0.62);
        group.add(eyeLight);

        group.position.set(e.x, e.y, e.z);
        group.rotation.y = e.yaw;
        this.worldGroup.add(group);

        entry = {
          group,
          model,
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

  _handleWorldEvent(ev) {
    switch (ev.type) {
      case 'wood_chop':
        this.audio.playWoodChop();
        this._spawnParticles(ev.x, getTerrainHeight(ev.x, ev.z) + 1.1, ev.z, 0x8b5a2b, 8);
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
        this._spawnParticles(ev.x, getTerrainHeight(ev.x, ev.z) + 1.4, ev.z, 0x3b6e3c, 16);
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
        this._spawnParticles(ev.x, getTerrainHeight(ev.x, ev.z) + 0.8, ev.z, 0xe59024, 12);
        break;
      case 'axe_swing':
        this.audio.playAxeSwing();
        break;
      case 'combat_hit':
        this.audio.playCombatHit();
        this._spawnParticles(ev.x, getTerrainHeight(ev.x, ev.z) + 1.3, ev.z, 0xc92a2a, 12);
        break;
      case 'enemy_killed':
        this.audio.playEnemyKilled();
        this._spawnParticles(ev.x, getTerrainHeight(ev.x, ev.z) + 1.2, ev.z, 0x991b1b, 18);
        break;
      case 'enemy_howl':
        this.audio.playEnemyHowl();
        break;
      case 'player_hurt':
        this.audio.playPlayerHurt();
        break;
      case 'torch_toggle':
        this.audio.playTorchToggle(ev.on);
        break;
      case 'build':
        this.audio.playBuild();
        this._spawnParticles(ev.x, getTerrainHeight(ev.x, ev.z) + 0.8, ev.z, 0xd99b43, 14);
        this._showBanner(`${ev.name} errichtet!`);
        break;
      case 'eat':
        this.audio.playEat();
        break;
      case 'player_downed':
        this.audio.playPlayerHurt();
        this._showBanner(`SOS — ${ev.name} ist am Boden! Helft mit [Heilen]!`);
        break;
      case 'revive_complete':
        this.audio.playReviveComplete();
        this._showBanner(`${ev.healerName} hat ${ev.targetName} wiederbelebt!`);
        break;
      case 'phase_change':
        if (ev.phase === 'dusk') {
          this.audio.playDuskSignal();
          this._showBanner('Die Dämmerung bricht herein — entzündet Feuer & Fackeln!');
        } else if (ev.phase === 'night') {
          this.audio.playEnemyHowl();
          this._showBanner(`Nacht ${ev.dayNumber} — Leuchtende Augen lauern im Wald…`);
        } else if (ev.phase === 'dawn') {
          this.audio.playDawnSignal();
          this._showBanner(`Tag ${ev.dayNumber} — Der Morgen graut, die Angreifer weichen zurück.`);
        }
        break;
      default:
        break;
    }
  }

  _spawnParticles(x, y, z, color, count) {
    const geo = new THREE.BoxGeometry(0.16, 0.16, 0.16);
    const mat = new THREE.MeshBasicMaterial({ color });
    for (let i = 0; i < count; i++) {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      this.worldGroup.add(m);
      this.particles.push({
        mesh: m,
        vx: (Math.random() - 0.5) * 5.2,
        vy: 2.2 + Math.random() * 4.2,
        vz: (Math.random() - 0.5) * 5.2,
        life: 0.45 + Math.random() * 0.35,
      });
    }
  }

  _showBanner(text) {
    const el = document.getElementById('event-banner');
    el.textContent = text;
    el.classList.add('visible');
    clearTimeout(this._bannerTimeout);
    this._bannerTimeout = setTimeout(() => {
      el.classList.remove('visible');
    }, 4200);
  }

  /* ==========================================================================
   * FRAME LOOP: INTERPOLATION, DAY/NIGHT ATMOSPHERE, AUDIO & SCISSOR RENDERING
   * ========================================================================== */
  _animate(nowMs) {
    requestAnimationFrame((t) => this._animate(t));
    const dt = Math.min(0.05, Math.max(0.001, (nowMs - this._lastFrameMs) / 1000));
    this._lastFrameMs = nowMs;
    const tSec = nowMs * 0.001;

    this._updateAtmosphere();
    this._updateDynamicEntities(dt, tSec);
    this._updateFallingTreesAndParticles(dt);
    this._updateAudioAmbience(dt);
    this._renderFrame(tSec);

    if (nowMs - this._lastHudSync > 110) {
      this._lastHudSync = nowMs;
      this._updatePhaseHud();
      this._updateRosterHud();
    }
  }

  _updateAtmosphere() {
    const dt = this.worldState.dayTime; // 0..1

    // Keyframe palette for smooth day -> dusk -> night -> dawn interpolation
    const skyDay = new THREE.Color(0x88b6cc);
    const skyDusk = new THREE.Color(0xc96c45);
    const skyNight = new THREE.Color(0x070d17);
    const skyDawn = new THREE.Color(0xd9926c);

    const fogDay = new THREE.Color(0x7ba7b8);
    const fogDusk = new THREE.Color(0x7c4536);
    const fogNight = new THREE.Color(0x060b14);
    const fogDawn = new THREE.Color(0x9b7264);

    const skyCol = new THREE.Color();
    const fogCol = new THREE.Color();
    let sunIntensity = 1.5;
    let hemiIntensity = 0.85;
    let fogDensity = 0.011;
    let starOpacity = 0;

    if (dt < 0.45) {
      skyCol.copy(skyDay);
      fogCol.copy(fogDay);
      sunIntensity = 1.55;
      hemiIntensity = 0.88;
      fogDensity = 0.01;
    } else if (dt < 0.62) {
      const k = (dt - 0.45) / 0.17;
      if (k < 0.5) {
        const s = k * 2;
        skyCol.copy(skyDay).lerp(skyDusk, s);
        fogCol.copy(fogDay).lerp(fogDusk, s);
      } else {
        const s = (k - 0.5) * 2;
        skyCol.copy(skyDusk).lerp(skyNight, s);
        fogCol.copy(fogDusk).lerp(fogNight, s);
      }
      sunIntensity = lerp(1.55, 0.28, k);
      hemiIntensity = lerp(0.88, 0.22, k);
      fogDensity = lerp(0.01, 0.029, k);
      starOpacity = Math.max(0, (k - 0.45) * 1.8);
    } else if (dt < 0.88) {
      skyCol.copy(skyNight);
      fogCol.copy(fogNight);
      sunIntensity = 0.28;
      hemiIntensity = 0.2;
      fogDensity = 0.03;
      starOpacity = 0.92;
    } else {
      const k = (dt - 0.88) / 0.12;
      if (k < 0.5) {
        const s = k * 2;
        skyCol.copy(skyNight).lerp(skyDawn, s);
        fogCol.copy(fogNight).lerp(fogDawn, s);
      } else {
        const s = (k - 0.5) * 2;
        skyCol.copy(skyDawn).lerp(skyDay, s);
        fogCol.copy(fogDawn).lerp(fogDay, s);
      }
      sunIntensity = lerp(0.28, 1.55, k);
      hemiIntensity = lerp(0.2, 0.88, k);
      fogDensity = lerp(0.03, 0.01, k);
      starOpacity = Math.max(0, 0.92 * (1 - k * 1.8));
    }

    this.scene.background.copy(skyCol);
    this.scene.fog.color.copy(fogCol);
    this.scene.fog.density = fogDensity;

    // Celestial arc for Sun/Moon
    const angle = dt * Math.PI * 2;
    const isNightPhase = dt >= 0.58 && dt <= 0.92;
    const orbAngle = isNightPhase ? angle + Math.PI : angle;
    const ox = Math.cos(orbAngle) * 95;
    const oy = Math.max(16, Math.sin(orbAngle) * 85 + 28);
    const oz = Math.sin(orbAngle * 0.5) * 40;

    this.sunLight.position.set(ox, oy, oz);
    this.sunLight.intensity = sunIntensity;
    this.sunLight.color.setHex(
      isNightPhase ? 0x7da4db : dt > 0.45 && dt < 0.62 ? 0xff9f5c : 0xfff1d6
    );
    this.hemiLight.intensity = hemiIntensity;
    this.starMaterial.opacity = starOpacity;

    this.celestialOrb.position.set(ox * 1.45, oy * 1.45, oz * 1.45);
    this.celestialOrb.material.color.setHex(isNightPhase ? 0xd9e8ff : 0xffdf96);
  }

  _updateDynamicEntities(dt, tSec) {
    const smooth = Math.min(1, dt * 13);

    // Flicker Campfires
    for (const entry of this.structureEntries.values()) {
      if (entry.type === 'campfire') {
        const flicker = 0.86 + Math.sin(tSec * 15 + entry.group.position.x) * 0.14 + Math.cos(tSec * 23) * 0.08;
        if (entry.flameOuter) {
          entry.flameOuter.scale.set(0.92 + flicker * 0.16, 0.82 + flicker * 0.35, 0.92 + flicker * 0.16);
          entry.flameOuter.rotation.y = tSec * 2.5;
        }
        if (entry.flameInner) {
          entry.flameInner.scale.set(0.9 + flicker * 0.15, 0.85 + flicker * 0.25, 0.9 + flicker * 0.15);
        }
        if (entry.light) {
          entry.light.intensity = 30 * flicker;
        }
      }
    }

    // Interpolate Players
    for (const entry of this.playerEntries.values()) {
      const d = entry.data;
      entry.interp.x = lerp(entry.interp.x, d.x, smooth);
      entry.interp.y = lerp(entry.interp.y, d.y, smooth);
      entry.interp.z = lerp(entry.interp.z, d.z, smooth);
      entry.interp.yaw = lerpAngle(entry.interp.yaw, d.yaw, smooth);
      entry.interp.pitch = lerp(entry.interp.pitch, d.pitch, smooth);

      entry.group.position.set(entry.interp.x, entry.interp.y, entry.interp.z);
      entry.group.rotation.y = entry.interp.yaw;

      // Walking bob or downed crouch posture
      if (d.status === 'downed') {
        entry.avatar.rotation.x = Math.PI * 0.42;
        entry.avatar.position.y = 0.22;
        entry.overheadMarker.material.color.setHex(Math.sin(tSec * 10) > 0 ? 0xff2d20 : 0xffffff);
        entry.overheadMarker.scale.setScalar(1.35 + Math.sin(tSec * 10) * 0.3);
      } else {
        entry.avatar.rotation.x = 0;
        const bob = d.speed > 0.4 ? Math.abs(Math.sin(tSec * (d.isSprinting ? 14 : 9))) * 0.12 : 0;
        entry.avatar.position.y = bob;
        entry.overheadMarker.material.color.set(d.color);
        entry.overheadMarker.scale.setScalar(1.0);
        entry.overheadMarker.position.y = 2.6 + Math.sin(tSec * 3.5 + entry.interp.x) * 0.14;
      }

      // Handheld torch glow
      const torchActive = d.torchOn && d.status === 'alive';
      entry.torchFlame.visible = torchActive;
      if (torchActive) {
        const fl = 0.85 + Math.sin(tSec * 19 + entry.interp.z) * 0.15;
        entry.torchFlame.scale.setScalar(fl);
        entry.torchLight.intensity = 18 * fl;
      } else {
        entry.torchLight.intensity = 0;
      }
    }

    // Interpolate Cannibals
    for (const entry of this.enemyEntries.values()) {
      const d = entry.data;
      entry.interp.x = lerp(entry.interp.x, d.x, smooth);
      entry.interp.y = lerp(entry.interp.y, d.y, smooth);
      entry.interp.z = lerp(entry.interp.z, d.z, smooth);
      entry.interp.yaw = lerpAngle(entry.interp.yaw, d.yaw, smooth);

      entry.group.position.set(entry.interp.x, entry.interp.y, entry.interp.z);
      entry.group.rotation.y = entry.interp.yaw;
      const stride = Math.abs(Math.sin(tSec * 10 + entry.interp.x)) * 0.14;
      entry.model.position.y = stride;
      entry.model.rotation.z = Math.sin(tSec * 10 + entry.interp.x) * 0.06;
    }

    // Auto-follow squad in Overview Mode
    if (this.cameraMode === 'overview' && this.autoFollow && this.worldState.players.length > 0) {
      const c = this._computeSquadCentroid();
      this.overviewDesiredTarget.set(c.x, c.y, c.z);
    }

    this.overviewTarget.lerp(this.overviewDesiredTarget, Math.min(1, dt * 7));
    this.overviewDistance = lerp(this.overviewDistance, this.overviewDesiredDistance, Math.min(1, dt * 9));
  }

  _updateFallingTreesAndParticles(dt) {
    for (let i = this.fallingTrees.length - 1; i >= 0; i--) {
      const ft = this.fallingTrees[i];
      ft.progress += dt * 1.1;
      const ease = Math.min(1, ft.progress * ft.progress);
      ft.mesh.setRotationFromAxisAngle(ft.axis, ease * (Math.PI * 0.48));
      if (ft.progress > 1.25) {
        ft.mesh.position.y -= dt * 1.8;
      }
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

  _updateAudioAmbience(dt) {
    let listenerX = this.overviewTarget.x;
    let listenerZ = this.overviewTarget.z;

    const assigned = this._getAssignedDisplayPlayers();
    if (this.cameraMode === 'splitscreen' && assigned.length > 0) {
      listenerX = assigned[0].x;
      listenerZ = assigned[0].z;
    }

    let nearestFire = 999;
    for (const s of this.worldState.structures) {
      if (s.type !== 'campfire') continue;
      const d = Math.hypot(s.x - listenerX, s.z - listenerZ);
      if (d < nearestFire) nearestFire = d;
    }

    this.audio.updateAmbience(this.worldState.phase, nearestFire, dt);
  }

  /* ==========================================================================
   * WEBGL RENDERING: BIRD'S-EYE OVERVIEW & 1–4P SPLITSCREEN SCISSOR ENGINE
   * ========================================================================== */
  _getAssignedDisplayPlayers() {
    return this.worldState.players
      .filter((p) => p.displayId === this.displayId)
      .slice(0, 4);
  }

  _computeSquadCentroid(subset = null) {
    const list = subset && subset.length > 0 ? subset : this.worldState.players;
    if (!list || list.length === 0) {
      return { x: 2, y: getTerrainHeight(2, 2), z: 2 };
    }
    let sx = 0, sz = 0;
    for (const p of list) {
      sx += p.x;
      sz += p.z;
    }
    const x = sx / list.length;
    const z = sz / list.length;
    return { x, y: getTerrainHeight(x, z), z };
  }

  _setBeaconsVisible(visible) {
    for (const entry of this.playerEntries.values()) {
      entry.beacon.visible = visible;
    }
  }

  _renderFrame(tSec) {
    const W = window.innerWidth;
    const H = window.innerHeight;

    // Refresh directional shadow map at most once every 2 frames across all splitscreen passes
    this._frameCounter = (this._frameCounter || 0) + 1;
    if (this._frameCounter % 2 === 1) {
      this.renderer.shadowMap.needsUpdate = true;
    }

    if (this.cameraMode === 'overview') {
      this._renderOverviewFull(W, H);
      this._clearSplitHudIfNeeded();
      return;
    }

    const assigned = this._getAssignedDisplayPlayers();
    if (assigned.length === 0) {
      // Show live atmospheric forest backdrop behind pairing prompt
      this._renderOverviewFull(W, H);
      this._renderEmptySplitPrompt();
      return;
    }

    // Build responsive 1P / 2P / 3P(+Tactical) / 4P viewport rectangles (CSS coordinates)
    const viewports = this._computeSplitViewports(assigned, W, H);
    this._syncSplitHudOverlays(viewports);

    this.renderer.setScissorTest(true);
    this.renderer.autoClear = false;
    this.renderer.clear();

    for (const vp of viewports) {
      const glX = Math.floor(vp.x);
      const glY = Math.floor(H - vp.y - vp.h);
      const glW = Math.ceil(vp.w);
      const glH = Math.ceil(vp.h);

      this.renderer.setViewport(glX, glY, glW, glH);
      this.renderer.setScissor(glX, glY, glW, glH);
      this.renderer.clear(true, true, false);

      if (vp.type === 'tactical') {
        // 3P 4th quadrant: Live Tactical 3D Overview tracking the 3 survivors!
        this._setBeaconsVisible(true);
        this.fpRigData.rig.visible = false;
        this.fpTorchLight.intensity = 0;

        const c = this._computeSquadCentroid(assigned);
        const dist = 34;
        const camX = c.x + Math.sin(0.35) * Math.cos(0.92) * dist;
        const camY = c.y + Math.sin(0.92) * dist;
        const camZ = c.z + Math.cos(0.35) * Math.cos(0.92) * dist;
        this.tacticalQuadCamera.aspect = glW / Math.max(1, glH);
        this.tacticalQuadCamera.updateProjectionMatrix();
        this.tacticalQuadCamera.position.set(camX, camY, camZ);
        this.tacticalQuadCamera.lookAt(c.x, c.y + 1.0, c.z);

        this.renderer.render(this.scene, this.tacticalQuadCamera);
      } else {
        // First-Person Viewport for vp.player
        const entry = this.playerEntries.get(vp.player.id);
        if (!entry) continue;

        const p = entry.data;
        const ip = entry.interp;

        // Hide player's own 3D avatar & overview beacons so FP view is pure
        entry.avatar.visible = false;
        entry.torchFlame.visible = false;
        this._setBeaconsVisible(false);

        const eyeHeight = p.status === 'downed' ? 0.56 : 1.62;
        const walkPhase = tSec * (p.isSprinting ? 13 : 8.5);
        const moveAmp = Math.min(1, p.speed / 5.5);
        const eyeBob = p.status === 'alive' ? Math.sin(walkPhase) * 0.055 * moveAmp : 0;

        this.fpCamera.aspect = glW / Math.max(1, glH);
        this.fpCamera.updateProjectionMatrix();
        this.fpCamera.position.set(ip.x, ip.y + eyeHeight + eyeBob, ip.z);
        this.fpCamera.rotation.set(ip.pitch, ip.yaw, 0, 'YXZ');

        // Animate First-Person Axe & Torch Rig
        this.fpRigData.rig.visible = p.status === 'alive';
        if (p.status === 'alive') {
          // Right-hand Axe idle bob + chop swing arc
          const swingNorm = p.swingTimer > 0 ? Math.sin((1 - p.swingTimer / 0.34) * Math.PI) : 0;
          const swayX = Math.cos(walkPhase * 0.5) * 0.025 * moveAmp;
          const swayY = Math.abs(Math.sin(walkPhase)) * 0.03 * moveAmp;

          this.fpRigData.axeGroup.position.set(
            0.36 + swayX - swingNorm * 0.14,
            -0.34 - swayY - swingNorm * 0.08,
            -0.58 - swingNorm * 0.18
          );
          this.fpRigData.axeGroup.rotation.set(
            0.18 - swingNorm * 1.25,
            -0.25 + swingNorm * 0.42,
            0.14 + swingNorm * 0.3
          );

          // Left-hand Torch raise & flame flicker
          const torchLit = Boolean(p.torchOn);
          this.fpRigData.torchGroup.visible = torchLit;
          if (torchLit) {
            const fl = 0.85 + Math.sin(tSec * 22 + ip.x) * 0.16;
            this.fpRigData.torchGroup.position.set(-0.37 - swayX, -0.44 - swayY, -0.55);
            this.fpRigData.outerFlame.scale.set(fl, 0.85 + fl * 0.3, fl);
            this.fpRigData.innerFlame.scale.setScalar(0.9 + fl * 0.15);
            this.fpTorchLight.intensity = 24 * fl;
          } else {
            this.fpTorchLight.intensity = 0;
          }
        } else {
          this.fpTorchLight.intensity = 0;
        }

        this.renderer.render(this.scene, this.fpCamera);

        // Restore visibility
        entry.avatar.visible = true;
        entry.torchFlame.visible = Boolean(p.torchOn && p.status === 'alive');
        this.fpRigData.rig.visible = false;
        this.fpTorchLight.intensity = 0;
      }
    }

    this.renderer.setScissorTest(false);
    this.renderer.autoClear = true;
  }

  _renderOverviewFull(W, H) {
    this.renderer.setScissorTest(false);
    this.renderer.setViewport(0, 0, W, H);
    this._setBeaconsVisible(true);
    this.fpRigData.rig.visible = false;
    this.fpTorchLight.intensity = 0;

    const camX =
      this.overviewTarget.x +
      Math.sin(this.overviewYaw) * Math.cos(this.overviewPitch) * this.overviewDistance;
    const camY =
      this.overviewTarget.y + Math.sin(this.overviewPitch) * this.overviewDistance;
    const camZ =
      this.overviewTarget.z +
      Math.cos(this.overviewYaw) * Math.cos(this.overviewPitch) * this.overviewDistance;

    this.overviewCamera.aspect = W / Math.max(1, H);
    this.overviewCamera.updateProjectionMatrix();
    this.overviewCamera.position.set(camX, camY, camZ);
    this.overviewCamera.lookAt(this.overviewTarget);
    this.renderer.render(this.scene, this.overviewCamera);
  }

  _computeSplitViewports(players, W, H) {
    const count = players.length;
    if (count === 1) {
      return [{ type: 'fp', player: players[0], x: 0, y: 0, w: W, h: H, bottomHalf: false }];
    }
    if (count === 2) {
      if (W >= H) {
        // Landscape: side-by-side
        return [
          { type: 'fp', player: players[0], x: 0, y: 0, w: W / 2, h: H, bottomHalf: false },
          { type: 'fp', player: players[1], x: W / 2, y: 0, w: W / 2, h: H, bottomHalf: false },
        ];
      }
      // Portrait: top / bottom
      return [
        { type: 'fp', player: players[0], x: 0, y: 0, w: W, h: H / 2, bottomHalf: false },
        { type: 'fp', player: players[1], x: 0, y: H / 2, w: W, h: H / 2, bottomHalf: true },
      ];
    }
    if (count === 3) {
      // 3P + Live Tactical Overview in 4th Quadrant
      return [
        { type: 'fp', player: players[0], x: 0, y: 0, w: W / 2, h: H / 2, bottomHalf: false },
        { type: 'fp', player: players[1], x: W / 2, y: 0, w: W / 2, h: H / 2, bottomHalf: false },
        { type: 'fp', player: players[2], x: 0, y: H / 2, w: W / 2, h: H / 2, bottomHalf: true },
        { type: 'tactical', player: null, x: W / 2, y: H / 2, w: W / 2, h: H / 2, bottomHalf: true },
      ];
    }
    // 4P 2x2 Splitscreen
    return [
      { type: 'fp', player: players[0], x: 0, y: 0, w: W / 2, h: H / 2, bottomHalf: false },
      { type: 'fp', player: players[1], x: W / 2, y: 0, w: W / 2, h: H / 2, bottomHalf: false },
      { type: 'fp', player: players[2], x: 0, y: H / 2, w: W / 2, h: H / 2, bottomHalf: true },
      { type: 'fp', player: players[3], x: W / 2, y: H / 2, w: W / 2, h: H / 2, bottomHalf: true },
    ];
  }

  /* ==========================================================================
   * SPLITSCREEN & OVERVIEW HUD DOM SYNC
   * ========================================================================== */
  _clearSplitHudIfNeeded() {
    if (this._lastLayoutSignature !== 'none') {
      this.splitHudEl.innerHTML = '';
      this._vpDomCards = [];
      this._lastLayoutSignature = 'none';
    }
  }

  _renderEmptySplitPrompt() {
    if (this._lastLayoutSignature === 'empty') return;
    this._lastLayoutSignature = 'empty';
    this.splitHudEl.innerHTML = `
      <div class="split-empty-card">
        <h2>Splitscreen bereit (0 / 4 Spieler)</h2>
        <p>
          Scanne den QR-Code dieses iPads (<strong>${this.displayId}</strong>) mit bis zu 4 Smartphones
          — oder teste 1–4P First-Person direkt mit Demo-Bots oder Solo-Tastatursteuerung.
        </p>
        <div class="split-empty-actions">
          <button id="empty-open-qr" class="tool-btn tool-btn-accent">QR-Code öffnen</button>
          <button id="empty-add-bot" class="tool-btn">+ Demo-Bot</button>
          <button id="empty-start-solo" class="tool-btn">Solo (WASD) starten</button>
        </div>
      </div>
    `;
    document.getElementById('empty-open-qr')?.addEventListener('click', () => this._toggleQrPanel(true));
    document.getElementById('empty-add-bot')?.addEventListener('click', () => this._addBot());
    document.getElementById('empty-start-solo')?.addEventListener('click', () => this._toggleSolo());
  }

  _syncSplitHudOverlays(viewports) {
    const sig = viewports
      .map((v) => `${v.type}:${v.player?.id || 'tac'}:${Math.round(v.x)},${Math.round(v.y)},${Math.round(v.w)},${Math.round(v.h)}`)
      .join('|');

    if (sig !== this._lastLayoutSignature) {
      this._lastLayoutSignature = sig;
      this.splitHudEl.innerHTML = '';
      this._vpDomCards = [];

      for (const vp of viewports) {
        const el = document.createElement('div');
        el.className = `vp-overlay${vp.bottomHalf ? ' bottom-half' : ''}`;
        el.style.left = `${vp.x}px`;
        el.style.top = `${vp.y}px`;
        el.style.width = `${vp.w}px`;
        el.style.height = `${vp.h}px`;

        if (vp.type === 'tactical') {
          el.innerHTML = `<div class="vp-tactical-badge">Taktische Live-Übersicht • <span data-ref="tac-meta"></span></div>`;
        } else {
          el.innerHTML = `
            <div class="vp-vignette-hurt" data-ref="hurt" style="opacity:0"></div>
            <div class="vp-vignette-frost" data-ref="frost" style="opacity:0"></div>
            <div class="vp-header">
              <div class="vp-player-tag">
                <span class="squad-dot" style="background:${vp.player.color}"></span>
                <span data-ref="name"></span>
              </div>
              <div class="vp-inv" data-ref="inv"></div>
            </div>
            <div class="vp-crosshair"></div>
            <div class="vp-context" data-ref="ctx" style="display:none"></div>
            <div class="vp-vitals" data-ref="vitals">
              <div class="vital-col">
                <div class="vital-label"><span>HP</span><span data-ref="hp-val">100</span></div>
                <div class="vital-track"><div class="vital-fill" data-ref="hp-bar" style="background:#de3f35"></div></div>
              </div>
              <div class="vital-col">
                <div class="vital-label"><span>Wärme</span><span data-ref="wm-val">100</span></div>
                <div class="vital-track"><div class="vital-fill" data-ref="wm-bar" style="background:#e59024"></div></div>
              </div>
              <div class="vital-col">
                <div class="vital-label"><span>Hunger</span><span data-ref="hg-val">100</span></div>
                <div class="vital-track"><div class="vital-fill" data-ref="hg-bar" style="background:#56a85c"></div></div>
              </div>
              <div class="vital-col">
                <div class="vital-label"><span>Ausd.</span><span data-ref="st-val">100</span></div>
                <div class="vital-track"><div class="vital-fill" data-ref="st-bar" style="background:#62b6dc"></div></div>
              </div>
            </div>
            <div class="vp-torch-pill" data-ref="torch" style="display:none">Fackel An</div>
            <div class="vp-downed-banner" data-ref="downed" style="display:none">
              <strong>AM BODEN — HILFE BENÖTIGT</strong>
              <span data-ref="downed-sub"></span>
            </div>
          `;
        }
        this.splitHudEl.appendChild(el);
        this._vpDomCards.push({ vp, el });
      }
    }

    // Update live telemetry values inside viewport overlays
    for (let i = 0; i < viewports.length; i++) {
      const vp = viewports[i];
      const card = this._vpDomCards[i];
      if (!card) continue;

      if (vp.type === 'tactical') {
        const meta = card.el.querySelector('[data-ref="tac-meta"]');
        if (meta) {
          meta.textContent = `${this.worldState.players.length} Überlebende • ${this.worldState.enemies.length} Gegner`;
        }
        continue;
      }

      const p = vp.player;
      card.el.querySelector('[data-ref="name"]').textContent = p.name;
      card.el.querySelector('[data-ref="inv"]').textContent =
        `Holz ${p.inventory.wood} • Stein ${p.inventory.stone} • Beeren ${p.inventory.berries}`;

      card.el.querySelector('[data-ref="hp-val"]').textContent = p.hp;
      card.el.querySelector('[data-ref="hp-bar"]').style.width = `${p.hp}%`;
      card.el.querySelector('[data-ref="wm-val"]').textContent = p.warmth;
      card.el.querySelector('[data-ref="wm-bar"]').style.width = `${p.warmth}%`;
      card.el.querySelector('[data-ref="hg-val"]').textContent = p.hunger;
      card.el.querySelector('[data-ref="hg-bar"]').style.width = `${p.hunger}%`;
      card.el.querySelector('[data-ref="st-val"]').textContent = p.stamina;
      card.el.querySelector('[data-ref="st-bar"]').style.width = `${p.stamina}%`;

      const hurtEl = card.el.querySelector('[data-ref="hurt"]');
      hurtEl.style.opacity = p.hurtTimer > 0 ? String(Math.min(1, p.hurtTimer * 2.4)) : '0';

      const frostEl = card.el.querySelector('[data-ref="frost"]');
      frostEl.style.opacity = p.warmth < 30 ? String(((30 - p.warmth) / 30) * 0.9) : '0';

      const torchEl = card.el.querySelector('[data-ref="torch"]');
      torchEl.style.display = p.torchOn ? 'block' : 'none';
      torchEl.textContent = `Fackel ${p.torchFuel}%`;

      const ctxEl = card.el.querySelector('[data-ref="ctx"]');
      if (p.status === 'alive' && p.contextAction?.targetLabel) {
        ctxEl.style.display = 'block';
        const pct = Math.round((p.contextAction.progress || 0) * 100);
        ctxEl.innerHTML = `${p.contextAction.label}: ${p.contextAction.targetLabel}${
          pct > 0 ? `<div class="vp-context-progress"><span style="width:${pct}%"></span></div>` : ''
        }`;
      } else {
        ctxEl.style.display = 'none';
      }

      const downedEl = card.el.querySelector('[data-ref="downed"]');
      if (p.status === 'downed') {
        downedEl.style.display = 'flex';
        const revPct = Math.round((p.reviveProgress || 0) * 100);
        card.el.querySelector('[data-ref="downed-sub"]').textContent =
          revPct > 0
            ? `Wird wiederbelebt… ${revPct}%`
            : `Not-Respawn in ${p.downedTimer}s — Teamkollege kann dich heilen`;
      } else {
        downedEl.style.display = 'none';
      }
    }
  }

  _updateHeaderIdentity() {
    document.getElementById('display-id-badge').textContent = this.displayId;
    document.getElementById('room-id-badge').textContent = this.roomId;
    document.getElementById('input-display-id').value = this.displayId;
    document.getElementById('input-room-id').value = this.roomId;
  }

  _updatePhaseHud() {
    document.getElementById('day-label').textContent = `Tag ${this.worldState.dayNumber}`;
    document.getElementById('phase-label').textContent =
      PHASE_LABELS[this.worldState.phase] || this.worldState.phase;
    document.getElementById('phase-dot').dataset.phase = this.worldState.phase;
  }

  _updateRosterHud() {
    const assigned = this._getAssignedDisplayPlayers();
    const bots = assigned.filter((p) => p.isBot);

    document.getElementById('split-count-badge').textContent = `${assigned.length}P`;
    document.getElementById('bot-count').textContent = String(bots.length);
    document.getElementById('paired-count-text').textContent = `${assigned.length} / 4`;

    // Update QR drawer paired list
    const listEl = document.getElementById('paired-list');
    if (assigned.length === 0) {
      listEl.innerHTML =
        '<div class="empty-roster">Noch kein Smartphone gekoppelt — QR-Code scannen oder Demo-Bot / Solo testen.</div>';
    } else {
      listEl.innerHTML = assigned
        .map(
          (p) => `
        <div class="paired-row">
          <div class="paired-row-left">
            <span class="squad-dot" style="background:${p.color}"></span>
            <span>${this._escape(p.name)}</span>
          </div>
          <span class="net-tag">${p.status === 'downed' ? 'SOS' : `HP ${p.hp}`}</span>
        </div>
      `
        )
        .join('');
    }

    // Overview Mode Bottom-Left Squad Strip (shows ALL players in the shared room!)
    const strip = document.getElementById('squad-strip');
    const showStrip = this.cameraMode === 'overview' && this.worldState.players.length > 0;
    strip.classList.toggle('hidden', !showStrip);
    if (showStrip) {
      strip.innerHTML = this.worldState.players
        .map(
          (p) => `
        <div class="squad-card${p.status === 'downed' ? ' downed' : ''}">
          <span class="squad-dot" style="background:${p.color}"></span>
          <div class="squad-info">
            <div class="squad-name">${this._escape(p.name)} <span style="opacity:.55;font-weight:500">(${this._escape(p.displayId)})</span></div>
            <div class="squad-bars">
              <div class="mini-bar"><span style="width:${p.hp}%;background:#de3f35"></span></div>
              <div class="mini-bar"><span style="width:${p.warmth}%;background:#e59024"></span></div>
            </div>
          </div>
        </div>
      `
        )
        .join('');
    }
  }

  _escape(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /* ==========================================================================
   * UI ACTIONS, MULTI-TOUCH PAN/PINCH & SOLO KEYBOARD CONTROLS
   * ========================================================================== */
  _bindUI() {
    const unlockAudio = () => this.audio.unlock();
    window.addEventListener('pointerdown', unlockAudio, { once: true });
    window.addEventListener('keydown', unlockAudio, { once: true });

    document.getElementById('btn-mode-overview').addEventListener('click', () => this._setCameraMode('overview'));
    document.getElementById('btn-mode-split').addEventListener('click', () => this._setCameraMode('splitscreen'));

    document.getElementById('btn-qr-toggle').addEventListener('click', () => this._toggleQrPanel());
    document.getElementById('btn-display-info').addEventListener('click', () => this._toggleQrPanel(true));
    document.getElementById('btn-qr-close').addEventListener('click', () => this._toggleQrPanel(false));

    document.getElementById('btn-copy-url').addEventListener('click', async () => {
      const input = document.getElementById('qr-url-input');
      try {
        await navigator.clipboard.writeText(input.value);
        document.getElementById('btn-copy-url').textContent = 'Kopiert!';
        setTimeout(() => (document.getElementById('btn-copy-url').textContent = 'Kopieren'), 1500);
      } catch {
        input.select();
      }
    });

    document.getElementById('session-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const newDisp = sanitizeDisplayId(document.getElementById('input-display-id').value);
      const newRoom = sanitizeRoomId(document.getElementById('input-room-id').value);
      this.displayId = newDisp;
      this.roomId = newRoom;
      sessionStorage.setItem('nightfall_display_id', this.displayId);
      this._syncUrlParams();
      this._updateHeaderIdentity();
      this._refreshQrCode();
      this.socket?.emit('display:join', { displayId: this.displayId, room: this.roomId });
      this._showBanner(`Display ${this.displayId} im Raum "${this.roomId}" verbunden`);
    });

    document.getElementById('btn-bot-add').addEventListener('click', () => this._addBot());
    document.getElementById('btn-bot-remove').addEventListener('click', () => {
      this.socket?.emit('display:removeBot');
    });

    document.getElementById('btn-solo-toggle').addEventListener('click', () => this._toggleSolo());

    document.getElementById('btn-phase-cycle').addEventListener('click', () => {
      const order = ['day', 'dusk', 'night', 'dawn'];
      const next = order[(order.indexOf(this.worldState.phase) + 1) % order.length];
      this.socket?.emit('display:setPhase', { phase: next });
    });

    document.getElementById('btn-audio-toggle').addEventListener('click', () => {
      const muted = this.audio.toggleMute();
      const btn = document.getElementById('btn-audio-toggle');
      btn.textContent = muted ? 'Ton Aus' : 'Ton An';
      btn.setAttribute('aria-pressed', String(!muted));
    });

    document.getElementById('btn-cam-center').addEventListener('click', () => {
      const c = this._computeSquadCentroid();
      this.overviewDesiredTarget.set(c.x, c.y, c.z);
      this.overviewDesiredDistance = 36;
    });

    document.getElementById('btn-cam-follow').addEventListener('click', (e) => {
      this.autoFollow = !this.autoFollow;
      e.currentTarget.setAttribute('aria-pressed', String(this.autoFollow));
    });

    document.getElementById('btn-zoom-in').addEventListener('click', () => {
      this.overviewDesiredDistance = Math.max(15, this.overviewDesiredDistance - 7);
    });
    document.getElementById('btn-zoom-out').addEventListener('click', () => {
      this.overviewDesiredDistance = Math.min(82, this.overviewDesiredDistance + 7);
    });
  }

  _setCameraMode(mode) {
    this.cameraMode = mode;
    document.getElementById('btn-mode-overview').classList.toggle('active', mode === 'overview');
    document.getElementById('btn-mode-split').classList.toggle('active', mode === 'splitscreen');
    document.getElementById('overview-controls').classList.toggle('hidden', mode !== 'overview');
    if (mode === 'splitscreen') {
      document.getElementById('squad-strip').classList.add('hidden');
      this._lastLayoutSignature = '';
      const assigned = this._getAssignedDisplayPlayers();
      if (assigned.length === 0) {
        this._renderEmptySplitPrompt();
      } else {
        const viewports = this._computeSplitViewports(
          assigned,
          window.innerWidth,
          window.innerHeight
        );
        this._syncSplitHudOverlays(viewports);
      }
    } else {
      this._clearSplitHudIfNeeded();
      this._updateRosterHud();
    }
  }

  _toggleQrPanel(force) {
    const panel = document.getElementById('qr-panel');
    const shouldShow = typeof force === 'boolean' ? force : panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !shouldShow);
    if (shouldShow) this._refreshQrCode();
  }

  _addBot() {
    this.socket?.emit('display:addBot', {}, (res) => {
      if (res?.ok && this.cameraMode === 'overview') {
        this._showBanner('Demo-Bot aktiv — wechsle auf "Splitscreen" für 1–4P First-Person!');
      }
    });
  }

  _toggleSolo() {
    this.socket?.emit('display:toggleSolo', { name: 'Solo-Tester' }, (res) => {
      if (res?.active) {
        this.soloActive = true;
        this.soloPlayerId = res.playerId;
        this._setCameraMode('splitscreen');
        this._toggleQrPanel(false);
        this._showBanner('Solo-Tastaturmodus aktiv (WASD + Leertaste + T + 1/2/3)');
      } else {
        this.soloActive = false;
        this.soloPlayerId = null;
      }
    });
  }

  _bindCanvasGestures() {
    this.canvas.addEventListener('pointerdown', (e) => {
      this.audio.unlock();
      this.canvas.setPointerCapture(e.pointerId);
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.activePointers.size === 1) {
        this.isPointerDragging = true;
        this.lastDragPos = { x: e.clientX, y: e.clientY };
        this.prevPinchDist = null;
      } else if (this.activePointers.size === 2) {
        const pts = Array.from(this.activePointers.values());
        this.prevPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      }
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.activePointers.has(e.pointerId)) return;
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      // Bird's-Eye Overview Pan & Pinch-Zoom
      if (this.cameraMode === 'overview') {
        if (this.activePointers.size === 2) {
          const pts = Array.from(this.activePointers.values());
          const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
          if (this.prevPinchDist) {
            const delta = this.prevPinchDist - dist;
            this.overviewDesiredDistance = Math.max(
              15,
              Math.min(82, this.overviewDesiredDistance + delta * 0.14)
            );
          }
          this.prevPinchDist = dist;
          return;
        }

        if (this.isPointerDragging) {
          const dx = e.clientX - this.lastDragPos.x;
          const dy = e.clientY - this.lastDragPos.y;
          this.lastDragPos = { x: e.clientX, y: e.clientY };

          this.autoFollow = false;
          document.getElementById('btn-cam-follow').setAttribute('aria-pressed', 'false');

          const panScale = this.overviewDistance * 0.0022;
          const cosY = Math.cos(this.overviewYaw);
          const sinY = Math.sin(this.overviewYaw);
          this.overviewDesiredTarget.x -= (dx * cosY + dy * sinY) * panScale;
          this.overviewDesiredTarget.z -= (-dx * sinY + dy * cosY) * panScale;

          const r = Math.hypot(this.overviewDesiredTarget.x, this.overviewDesiredTarget.z);
          if (r > WORLD_RADIUS - 8) {
            const s = (WORLD_RADIUS - 8) / r;
            this.overviewDesiredTarget.x *= s;
            this.overviewDesiredTarget.z *= s;
          }
          this.overviewDesiredTarget.y = getTerrainHeight(
            this.overviewDesiredTarget.x,
            this.overviewDesiredTarget.z
          );
        }
      } else if (this.soloActive && this.soloPlayerId && this.isPointerDragging) {
        // Mouse/Touch look drag for Solo Test Mode in First-Person
        const dx = e.clientX - this.lastDragPos.x;
        const dy = e.clientY - this.lastDragPos.y;
        this.lastDragPos = { x: e.clientX, y: e.clientY };
        this.socket?.emit('player:input', {
          playerId: this.soloPlayerId,
          yawDelta: -dx * 0.0055,
          pitchDelta: -dy * 0.004,
        });
      }
    });

    const releasePointer = (e) => {
      this.activePointers.delete(e.pointerId);
      if (this.activePointers.size < 2) this.prevPinchDist = null;
      if (this.activePointers.size === 0) this.isPointerDragging = false;
    };
    this.canvas.addEventListener('pointerup', releasePointer);
    this.canvas.addEventListener('pointercancel', releasePointer);

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        if (this.cameraMode !== 'overview') return;
        e.preventDefault();
        this.overviewDesiredDistance = Math.max(
          15,
          Math.min(82, this.overviewDesiredDistance + e.deltaY * 0.04)
        );
      },
      { passive: false }
    );
  }

  _bindKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (e.target && ['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;
      this.keys.add(e.code);

      if (e.code === 'KeyV') {
        this._setCameraMode(this.cameraMode === 'overview' ? 'splitscreen' : 'overview');
      }

      if (!this.soloActive || !this.soloPlayerId) return;

      if (e.code === 'KeyT') {
        this.socket?.emit('player:torch', { playerId: this.soloPlayerId });
      } else if (e.code === 'KeyR') {
        this.socket?.emit('player:eat', { playerId: this.soloPlayerId });
      } else if (e.code === 'Digit1') {
        this.socket?.emit('player:build', { playerId: this.soloPlayerId, type: 'campfire' });
      } else if (e.code === 'Digit2') {
        this.socket?.emit('player:build', { playerId: this.soloPlayerId, type: 'barricade' });
      } else if (e.code === 'Digit3') {
        this.socket?.emit('player:build', { playerId: this.soloPlayerId, type: 'cabin' });
      } else if (e.code === 'Space' || e.code === 'KeyF') {
        e.preventDefault();
        this.socket?.emit('player:action', { playerId: this.soloPlayerId });
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    this.soloInputTimer = setInterval(() => {
      if (!this.soloActive || !this.soloPlayerId || !this.socket?.connected) return;
      const moveY = (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0);
      const moveX = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
      const lookX =
        (this.keys.has('ArrowRight') || this.keys.has('KeyE') ? 1 : 0) -
        (this.keys.has('ArrowLeft') || this.keys.has('KeyQ') ? 1 : 0);
      const lookY =
        (this.keys.has('ArrowDown') ? 1 : 0) - (this.keys.has('ArrowUp') ? 1 : 0);
      const sprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
      const actionHeld = this.keys.has('Space') || this.keys.has('KeyF');

      this.socket.emit('player:input', {
        playerId: this.soloPlayerId,
        moveX,
        moveY,
        lookX,
        lookY,
        sprint,
        actionHeld,
      });
    }, 50);
  }
}

new NightfallDisplayApp();
