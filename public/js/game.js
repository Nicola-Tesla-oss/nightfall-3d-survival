import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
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
  buildBackgroundVista,
  buildInstancedForestFlora,
  createFirstPersonWeaponRig,
  createLayeredLowPolyFire,
  getVisualTerrainHeight,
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
    this.landmarkLights = [];

    // Reusable scratch Colors for zero-allocation per-frame atmosphere interpolation
    this._colZenith = new THREE.Color();
    this._colMid = new THREE.Color();
    this._colHorizon = new THREE.Color();
    this._colFog = new THREE.Color();
    this._colHemiSky = new THREE.Color();
    this._colHemiGround = new THREE.Color();
    this._colSun = new THREE.Color();
    this._colShadowFill = new THREE.Color();
    this._colCloud = new THREE.Color();
    this._colCloudShadow = new THREE.Color();
    this._colWaterBase = new THREE.Color();
    this._colWaterDeep = new THREE.Color();
    this._colFireWarmA = new THREE.Color(0xff7a24);
    this._colFireWarmB = new THREE.Color(0xffb042);
    this._colFlash = new THREE.Color(0xdbe8ff);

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
   * THREE.JS SCENE: DUSK SKY SHADER, WARM-COLD LIGHTING, FLAT TERRAIN,
   * REFLECTIVE WATER, ALPINE VISTA, EMBER SPARKS & ACES + SELECTIVE BLOOM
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
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.04;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x5e7596);
    this.scene.fog = new THREE.FogExp2(0x5e7596, 0.0086);

    this.camera = new THREE.PerspectiveCamera(74, window.innerWidth / window.innerHeight, 0.08, 430);
    this.camera.rotation.order = 'YXZ';

    // First-Person Weapon Rig (Axe, Spear, Bow, 3-Layer Low-Poly Torch)
    this.fpRig = createFirstPersonWeaponRig();
    this.fpTorchLight = new THREE.PointLight(0xff8e2e, 0, 30, 1.32);
    this.fpTorchLight.position.set(-0.22, 0.08, -0.58);
    this.camera.add(this.fpRig.rig);
    this.camera.add(this.fpTorchLight);
    this.fpRig.rig.visible = false;
    this.scene.add(this.camera);

    // Warm-Cold Contrast Lighting Rig
    // Global cool violet-blue sky fill above (#6E7BB8) + dark forest-green/brown below (#2A332B)
    this.hemiLight = new THREE.HemisphereLight(0x6e7bb8, 0x2a332b, 1.38);
    this.scene.add(this.hemiLight);

    // Cool bluish-violet shadow fill so shaded facets & cast shadows are NEVER pure black
    this.ambientNight = new THREE.AmbientLight(0x5665a6, 0.5);
    this.scene.add(this.ambientNight);

    // Subtle cool twilight sky back-fill opposite the horizon sun (gives shadowed rock/tree facets cool slate-violet depth!)
    this.coolFillLight = new THREE.DirectionalLight(0x6e7bb8, 0.56);
    this.coolFillLight.position.set(-72, 36, 76);
    this.coolFillLight.castShadow = false;
    this.scene.add(this.coolFillLight);

    // Warm muted horizon DirectionalLight (#FF9B6A) with soft 1024x1024 shadows for stable FPS
    this.sunLight = new THREE.DirectionalLight(0xff9b6a, 1.52);
    this.sunLight.position.set(78, 30, -82);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.near = 6;
    this.sunLight.shadow.camera.far = 220;
    const d = 64;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 0.04;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Lightweight procedural Dusk PMREM Environment Map so metallic props (axe blade, pot, lantern frame)
    // reflect cool indigo-lavender sky & coral horizon instead of turning black!
    this._buildDuskEnvironmentMap();

    // Celestial Orb (Sun / Moon / Blood Moon — subtle HDR for horizon glow)
    this.celestialOrb = new THREE.Mesh(
      new THREE.IcosahedronGeometry(5.6, 1),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffc994).multiplyScalar(1.35), fog: false })
    );
    this.scene.add(this.celestialOrb);

    this._buildSkyDome();
    this._buildStarfield();
    this._buildTerrainMesh();
    this._buildWaterPlane();
    this.vista = buildBackgroundVista(this.scene);
    this._buildRainSystem();
    this._buildFireflies();
    this._initEmberSparks();

    // GPU-Instanced Flat-Shaded Grass Blades, Ferns, Orange-Red Berry Accents & Slate Rocks
    buildInstancedForestFlora(this.scene);

    this.worldGroup = new THREE.Group();
    this.scene.add(this.worldGroup);

    this.ghostGroup = new THREE.Group();
    this.scene.add(this.ghostGroup);

    // Post-Processing: ACES Filmic Tone Mapping + Selective UnrealBloomPass
    this._initPostProcessing();

    window.addEventListener('resize', () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      const pr = Math.min(window.devicePixelRatio || 1, 2);
      this.renderer.setPixelRatio(pr);
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      if (this.composer) {
        this.composer.setPixelRatio(pr);
        this.composer.setSize(w, h);
      }
      if (this.bloomPass) {
        this.bloomPass.setSize(w, h);
      }
    });
  }

  _initPostProcessing() {
    this.composer = null;
    this.bloomPass = null;
    try {
      const w = window.innerWidth;
      const h = window.innerHeight;
      const pr = Math.min(window.devicePixelRatio || 1, 2);
      const rt = new THREE.WebGLRenderTarget(Math.max(1, Math.floor(w * pr)), Math.max(1, Math.floor(h * pr)), {
        type: THREE.HalfFloatType,
        samples: this.renderer.capabilities.isWebGL2 ? 4 : 0,
      });
      this.composer = new EffectComposer(this.renderer, rt);
      this.composer.setPixelRatio(pr);
      this.composer.setSize(w, h);

      const renderPass = new RenderPass(this.scene, this.camera);
      this.composer.addPass(renderPass);

      // Selective Bloom: high threshold (~0.92) targets ONLY fire, sparks, lanterns, eyes & horizon strip
      this.bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), 0.4, 0.44, 0.92);
      this.composer.addPass(this.bloomPass);

      const outputPass = new OutputPass();
      this.composer.addPass(outputPass);
    } catch (err) {
      console.warn('[Render] Falling back to direct renderer (Post-Processing unavailable):', err?.message || err);
      this.composer = null;
      this.bloomPass = null;
    }
  }

  _buildDuskEnvironmentMap() {
    try {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      const envScene = new THREE.Scene();
      const envGeo = new THREE.SphereGeometry(20, 24, 16);
      const envMat = new THREE.ShaderMaterial({
        vertexShader: `
          varying vec3 vDir;
          void main() {
            vDir = normalize(position);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          varying vec3 vDir;
          void main() {
            float y = vDir.y;
            vec3 ground = vec3(0.18, 0.21, 0.28);
            vec3 horizon = vec3(0.95, 0.56, 0.43);
            vec3 mid = vec3(0.42, 0.40, 0.58);
            vec3 zenith = vec3(0.22, 0.26, 0.46);
            vec3 sky = mix(horizon, mid, smoothstep(0.0, 0.3, max(0.0, y)));
            sky = mix(sky, zenith, smoothstep(0.25, 0.85, max(0.0, y)));
            vec3 col = y < 0.0 ? mix(horizon * 0.55, ground, smoothstep(0.0, -0.45, y)) : sky;
            gl_FragColor = vec4(col, 1.0);
          }
        `,
        side: THREE.BackSide,
      });
      envScene.add(new THREE.Mesh(envGeo, envMat));
      const rt = pmrem.fromScene(envScene, 0.04);
      this.scene.environment = rt.texture;
      if ('environmentIntensity' in this.scene) {
        this.scene.environmentIntensity = 0.68;
      }
      envGeo.dispose();
      envMat.dispose();
      pmrem.dispose();
    } catch {
      // Safe fallback on constrained WebGL1 contexts
    }
  }

  _buildSkyDome() {
    const skyGeo = new THREE.SphereGeometry(320, 32, 20);
    this.skyUniforms = {
      uZenith: { value: new THREE.Color(0x323c6b) },
      uMid: { value: new THREE.Color(0x665e8a) },
      uHorizon: { value: new THREE.Color(0xf48c6a) },
      uCloudColor: { value: new THREE.Color(0xf69c84) },
      uCloudShadow: { value: new THREE.Color(0x9a6d8e) },
      uSunDir: { value: new THREE.Vector3(0.62, 0.16, -0.76).normalize() },
      uHorizonGlow: { value: 0.38 },
      uCloudOpacity: { value: 0.9 },
      uTime: { value: 0 },
    };

    const skyMat = new THREE.ShaderMaterial({
      uniforms: this.skyUniforms,
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uZenith;
        uniform vec3 uMid;
        uniform vec3 uHorizon;
        uniform vec3 uCloudColor;
        uniform vec3 uCloudShadow;
        uniform vec3 uSunDir;
        uniform float uHorizonGlow;
        uniform float uCloudOpacity;
        uniform float uTime;
        varying vec3 vWorldDir;

        // Crisp stylized flat low-poly cloud ribbon mask (no noisy photoreal fbm)
        float stylizedRibbon(float ang, float h, float centerAng, float centerH, float halfW, float halfH, float skew) {
          float da = mod(ang - centerAng + 3.14159265, 6.2831853) - 3.14159265;
          float dh = h - centerH - da * skew;
          float edge = abs(da) / halfW + abs(dh) / halfH;
          return 1.0 - smoothstep(0.84, 1.0, edge);
        }

        void main() {
          vec3 dir = normalize(vWorldDir);
          float h = clamp(dir.y, 0.0, 1.0);

          // Vertical dusk gradient: #F48C6A horizon -> #665E8A dusty lavender -> #323C6B deep indigo zenith
          vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.28, h));
          col = mix(col, uZenith, smoothstep(0.24, 0.78, h));

          // Warm coral-peach sunset glow band along the horizon azimuth (catches subtle selective Bloom!)
          vec3 sunHoriz = normalize(vec3(uSunDir.x, 0.04, uSunDir.z));
          float azim = max(0.0, dot(normalize(vec3(dir.x, 0.0, dir.z)), normalize(vec3(sunHoriz.x, 0.0, sunHoriz.z))));
          float horizonBand = exp(-h * 10.2) * pow(azim, 2.2);
          col += uHorizon * (horizonBand * uHorizonGlow);

          // Few crisp flat stylized coral-pink cloud ribbons floating visibly above the alpine peaks
          float ang = atan(dir.z, dir.x) + uTime * 0.003;
          float c1 = stylizedRibbon(ang, h, -1.18, 0.22, 0.24, 0.017, 0.03);
          float c2 = stylizedRibbon(ang, h, -0.96, 0.265, 0.18, 0.013, -0.022);
          float c3 = stylizedRibbon(ang, h, -1.42, 0.185, 0.22, 0.015, 0.02);
          float c4 = stylizedRibbon(ang, h, -0.35, 0.295, 0.2, 0.014, -0.018);
          float c5 = stylizedRibbon(ang, h, 0.45, 0.23, 0.24, 0.015, -0.015);
          float c6 = stylizedRibbon(ang, h, 1.95, 0.24, 0.26, 0.016, 0.02);
          float c7 = stylizedRibbon(ang, h, -2.35, 0.25, 0.22, 0.014, -0.018);
          float cloudMask = clamp(max(max(max(c1, c2), max(c3, c4)), max(max(c5, c6), c7)), 0.0, 1.0);

          // Two-tone flat shading inside cloud ribbons (warm coral-pink base, softer dusty mauve top)
          vec3 ribbonCol = mix(uCloudColor, uCloudShadow, smoothstep(0.17, 0.3, h) * 0.36);
          ribbonCol *= (1.0 + pow(azim, 2.6) * 0.2 * uHorizonGlow);
          col = mix(col, ribbonCol, cloudMask * uCloudOpacity * smoothstep(0.04, 0.11, h));

          gl_FragColor = vec4(col, 1.0);
        }
      `,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });

    this.skyDome = new THREE.Mesh(skyGeo, skyMat);
    this.skyDome.renderOrder = -10;
    this.scene.add(this.skyDome);
  }

  _buildTerrainMesh() {
    const indexed = new THREE.PlaneGeometry(TERRAIN_SIZE, TERRAIN_SIZE, TERRAIN_SEGMENTS, TERRAIN_SEGMENTS);
    indexed.rotateX(-Math.PI / 2);

    const iPos = indexed.attributes.position;
    for (let i = 0; i < iPos.count; i++) {
      const x = iPos.getX(i);
      const z = iPos.getZ(i);
      // Identical to getTerrainHeight across the playable map, smooth foothill rim outside r > 102
      iPos.setY(i, getVisualTerrainHeight(x, z));
    }

    // Strictly non-indexed flat-shaded low-poly triangles with clean per-face color facets
    const geo = indexed.toNonIndexed();
    indexed.dispose();

    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i += 3) {
      const cx = (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3;
      const cy = (pos.getY(i) + pos.getY(i + 1) + pos.getY(i + 2)) / 3;
      const cz = (pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2)) / 3;

      const c = getTerrainColor(cx, cz, cy);
      // Subtle deterministic per-triangle tonal variation (±4%) makes flat low-poly facets pop cleanly
      const facetHash = Math.sin(cx * 12.9898 + cz * 78.233) * 43758.5453;
      const facetFrac = facetHash - Math.floor(facetHash);
      const shade = 0.96 + facetFrac * 0.08;

      const r = c.r * shade;
      const g = c.g * shade;
      const b = c.b * shade;
      for (let v = 0; v < 3; v++) {
        const idx = (i + v) * 3;
        colors[idx] = r;
        colors[idx + 1] = g;
        colors[idx + 2] = b;
      }
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.93,
      metalness: 0.0,
      flatShading: true,
    });
    this.terrainMesh = new THREE.Mesh(geo, mat);
    this.terrainMesh.receiveShadow = true;
    this.scene.add(this.terrainMesh);
  }

  _buildWaterPlane() {
    const waterGeo = new THREE.PlaneGeometry(220, 220, 72, 72);
    waterGeo.rotateX(-Math.PI / 2);

    // Precompute local water depth per vertex so shallow banks show dark shoreline silhouette reflection
    const pos = waterGeo.attributes.position;
    const depths = new Float32Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      const wx = pos.getX(i);
      const wz = pos.getZ(i);
      depths[i] = Math.max(0, WATER_LEVEL - getTerrainHeight(wx, wz));
    }
    waterGeo.setAttribute('aDepth', new THREE.BufferAttribute(depths, 1));

    this.waterUniforms = {
      uTime: { value: 0 },
      uBaseColor: { value: new THREE.Color(0x365274) },
      uDeepColor: { value: new THREE.Color(0x253b59) },
      uShoreReflectColor: { value: new THREE.Color(0x1e2e45) },
      uSkyHorizon: { value: new THREE.Color(0xf48c6a) },
      uSkyMid: { value: new THREE.Color(0x665e8a) },
      uSkyZenith: { value: new THREE.Color(0x323c6b) },
      uSunDir: { value: new THREE.Vector3(0.62, 0.16, -0.76).normalize() },
      uFogColor: { value: new THREE.Color(0x5e7596) },
      uFogDensity: { value: 0.0082 },
      uSunSpecStrength: { value: 0.52 },
    };

    this.waterMaterial = new THREE.ShaderMaterial({
      uniforms: this.waterUniforms,
      vertexShader: `
        attribute float aDepth;
        uniform float uTime;
        varying vec3 vWorldPos;
        varying float vDepth;
        void main() {
          vDepth = aDepth;
          vec3 p = position;
          p.y += sin(p.x * 0.22 + uTime * 0.75) * cos(p.z * 0.2 - uTime * 0.6) * 0.022;
          vec4 wp = modelMatrix * vec4(p, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uBaseColor;
        uniform vec3 uDeepColor;
        uniform vec3 uShoreReflectColor;
        uniform vec3 uSkyHorizon;
        uniform vec3 uSkyMid;
        uniform vec3 uSkyZenith;
        uniform vec3 uSunDir;
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        uniform float uSunSpecStrength;
        varying vec3 vWorldPos;
        varying float vDepth;

        void main() {
          vec3 viewVec = cameraPosition - vWorldPos;
          float dist = length(viewVec);
          vec3 V = viewVec / max(dist, 0.0001);

          // Fine calm horizontal evening ripples (natural shimmering broken reflections, zero banding)
          float w1 = sin(vWorldPos.z * 4.2 + sin(vWorldPos.x * 0.75) * 1.4 + uTime * 0.85);
          float w2 = sin(vWorldPos.z * 8.6 - vWorldPos.x * 0.9 - uTime * 0.65);
          float w3 = cos(vWorldPos.x * 2.1 + vWorldPos.z * 1.9 + uTime * 0.5);
          vec3 N = normalize(vec3((w2 + w3) * 0.015, 1.0, (w1 * 0.6 + w2 * 0.4) * 0.028));

          // Reflect view ray into dusk sky gradient
          vec3 R = reflect(-V, N);
          float rh = clamp(R.y, 0.0, 1.0);
          vec3 skyRefl = mix(uSkyHorizon, uSkyMid, smoothstep(0.0, 0.26, rh));
          skyRefl = mix(skyRefl, uSkyZenith, smoothstep(0.22, 0.76, rh));

          // Subtle shimmering peach-coral sunset reflection path across the calm water
          vec3 sunFlat = normalize(vec3(uSunDir.x, 0.12, uSunDir.z));
          float sunAlign = pow(max(0.0, dot(normalize(vec3(R.x, 0.12, R.z)), sunFlat)), 10.0);
          float shimmer = 0.62 + 0.38 * smoothstep(-0.2, 0.85, w1 * 0.55 + w2 * 0.45);
          skyRefl += uSkyHorizon * sunAlign * shimmer * uSunSpecStrength;

          // Deep cool blue-grey water body blended calmly with sky reflection via Fresnel
          float fresnel = clamp(0.14 + 0.62 * pow(1.0 - max(dot(N, V), 0.0), 3.0), 0.0, 0.78);
          vec3 waterBody = mix(uBaseColor, uDeepColor, smoothstep(0.15, 2.4, vDepth));
          vec3 col = mix(waterBody, skyRefl, fresnel);

          // Darker pine & bank silhouette reflection hugging shallow shorelines
          float shoreBand = smoothstep(0.04, 0.38, vDepth) * (1.0 - smoothstep(0.55, 2.0, vDepth));
          float shoreRipple = 0.8 + 0.2 * w1;
          col = mix(col, uShoreReflectColor, shoreBand * 0.58 * shoreRipple);

          // Soft pale slate waterline edge
          float foamEdge = 1.0 - smoothstep(0.0, 0.18, vDepth);
          col = mix(col, mix(uBaseColor, uFogColor, 0.48), foamEdge * 0.3);

          // Seamless exponential distance fog into blue-grey valley haze
          float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
          col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

          float alpha = clamp(0.88 + smoothstep(0.0, 0.5, vDepth) * 0.1, 0.88, 0.98);
          gl_FragColor = vec4(col, alpha);
        }
      `,
      transparent: true,
      depthWrite: true,
    });

    this.waterMesh = new THREE.Mesh(waterGeo, this.waterMaterial);
    this.waterMesh.position.y = WATER_LEVEL;
    this.scene.add(this.waterMesh);
  }

  _initEmberSparks() {
    const count = 200;
    this._emberCount = count;
    this._emberPos = new Float32Array(count * 3);
    this._emberVel = new Float32Array(count * 3);
    this._emberLife = new Float32Array(count);
    this._emberMaxLife = new Float32Array(count);
    this._emberPhase = new Float32Array(count);
    this._emberColor = new Float32Array(count * 3);
    this._emberSize = new Float32Array(count);
    this._emberCursor = 0;

    for (let i = 0; i < count; i++) {
      this._emberLife[i] = 0;
      this._emberMaxLife[i] = 1;
      this._emberPos[i * 3 + 1] = -999;
      this._emberSize[i] = 0;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this._emberPos, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this._emberColor, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this._emberSize, 1));

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
      },
      vertexShader: `
        attribute vec3 aColor;
        attribute float aSize;
        uniform float uPixelRatio;
        varying vec3 vColor;
        void main() {
          vColor = aColor;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp((aSize * uPixelRatio * 108.0) / max(-mv.z, 0.5), 0.0, 14.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        void main() {
          // Fine crisp low-poly diamond ember spark catching selective Bloom softly
          vec2 p = abs(gl_PointCoord * 2.0 - 1.0);
          float d = p.x + p.y;
          if (d > 1.0) discard;
          float core = smoothstep(1.0, 0.2, d);
          gl_FragColor = vec4(vColor * (0.9 + core * 0.5), core);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    });

    this.emberPoints = new THREE.Points(geo, mat);
    this.emberPoints.frustumCulled = false;
    this.scene.add(this.emberPoints);
    this._emberSpawnAccum = 0;
  }

  _spawnEmberSpark(x, y, z, spread = 0.32, speedScale = 1.0) {
    const i = this._emberCursor;
    this._emberCursor = (this._emberCursor + 1) % this._emberCount;

    this._emberPos[i * 3] = x + (Math.random() - 0.5) * spread * 2;
    this._emberPos[i * 3 + 1] = y + Math.random() * 0.25;
    this._emberPos[i * 3 + 2] = z + (Math.random() - 0.5) * spread * 2;

    this._emberVel[i * 3] = (Math.random() - 0.5) * 0.55;
    this._emberVel[i * 3 + 1] = (1.3 + Math.random() * 1.4) * speedScale;
    this._emberVel[i * 3 + 2] = (Math.random() - 0.5) * 0.55;

    const maxLife = 1.2 + Math.random() * 1.6;
    this._emberMaxLife[i] = maxLife;
    this._emberLife[i] = maxLife;
    this._emberPhase[i] = Math.random() * Math.PI * 2;
  }

  _updateEmberSparks(dt, tSec) {
    if (!this.emberPoints) return;

    // Emit rising glowing sparks from every active campfire & torch stand
    this._emberSpawnAccum += dt;
    if (this._emberSpawnAccum >= 0.068) {
      this._emberSpawnAccum = 0;
      for (const entry of this.structureEntries.values()) {
        if (entry.type === 'campfire') {
          this._spawnEmberSpark(entry.group.position.x, entry.group.position.y + 0.62, entry.group.position.z, 0.38, 1.0);
          if (Math.random() < 0.45) {
            this._spawnEmberSpark(entry.group.position.x, entry.group.position.y + 0.85, entry.group.position.z, 0.3, 1.15);
          }
        } else if (entry.type === 'torch_stand') {
          if (Math.random() < 0.42) {
            this._spawnEmberSpark(entry.group.position.x, entry.group.position.y + 2.9, entry.group.position.z, 0.18, 0.85);
          }
        }
      }
    }

    // Advance sparks with thermal curl & HDR color gradient (#FFF2A6 -> #FF881E -> #E04819)
    for (let i = 0; i < this._emberCount; i++) {
      if (this._emberLife[i] <= 0) {
        this._emberSize[i] = 0;
        continue;
      }
      this._emberLife[i] -= dt;
      if (this._emberLife[i] <= 0) {
        this._emberPos[i * 3 + 1] = -999;
        this._emberSize[i] = 0;
        continue;
      }

      const age = 1 - this._emberLife[i] / this._emberMaxLife[i];
      const ph = this._emberPhase[i];
      const curlX = Math.sin(tSec * 3.8 + ph + age * 5.0) * 0.55;
      const curlZ = Math.cos(tSec * 3.2 + ph * 1.4 + age * 4.5) * 0.55;

      this._emberPos[i * 3] += (this._emberVel[i * 3] + curlX) * dt;
      this._emberPos[i * 3 + 1] += this._emberVel[i * 3 + 1] * dt;
      this._emberPos[i * 3 + 2] += (this._emberVel[i * 3 + 2] + curlZ) * dt;

      // HDR linear RGB boosted (>1.5) so selective UnrealBloomPass catches each spark softly
      const fade = Math.max(0, 1 - age * age);
      const boost = 2.35 * fade;
      if (age < 0.35) {
        const k = age / 0.35;
        this._emberColor[i * 3] = lerp(1.0, 1.0, k) * boost;
        this._emberColor[i * 3 + 1] = lerp(0.92, 0.42, k) * boost;
        this._emberColor[i * 3 + 2] = lerp(0.42, 0.04, k) * boost;
      } else {
        const k = (age - 0.35) / 0.65;
        this._emberColor[i * 3] = lerp(1.0, 0.85, k) * boost;
        this._emberColor[i * 3 + 1] = lerp(0.42, 0.14, k) * boost;
        this._emberColor[i * 3 + 2] = lerp(0.04, 0.02, k) * boost;
      }
      this._emberSize[i] = (0.2 + (1 - age) * 0.24) * fade;
    }

    this.emberPoints.geometry.attributes.position.needsUpdate = true;
    this.emberPoints.geometry.attributes.aColor.needsUpdate = true;
    this.emberPoints.geometry.attributes.aSize.needsUpdate = true;
  }

  _buildStarfield() {
    const count = 480;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.random() * Math.PI * 0.44;
      const r = 285;
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = r * Math.cos(phi) + 18;
      positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.starMaterial = new THREE.PointsMaterial({
      color: 0xe6eeff,
      size: 1.5,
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
      color: 0xb7cce6,
      transparent: true,
      opacity: 0.45,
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
      color: new THREE.Color(0xffe896).multiplyScalar(1.5),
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
    this.landmarkLights = [];
  }

  _buildWorldFromInit(init) {
    this._clearWorld();
    this.worldState.dayTime = init.dayTime;
    this.worldState.dayNumber = init.dayNumber;
    this.worldState.phase = init.phase;
    this.worldState.bloodMoon = Boolean(init.bloodMoon);
    this.worldState.weather = init.weather || 'clear';
    this.landmarkProps = init.landmarkProps || [];

    // 1. Landmark Props (Plane Wreck, Rustic Lean-To Shelters with Lanterns, Dark Cave Arch)
    for (const lm of this.landmarkProps) {
      const m = this.models.instantiate(lm.kind);
      m.position.set(lm.x, lm.y - 0.12, lm.z);
      m.rotation.y = lm.yaw || 0;
      this.worldGroup.add(m);
      if (lm.kind === 'cave_arch') {
        const caveLight = new THREE.PointLight(0xff4a1f, 20, 20, 1.45);
        caveLight.position.set(lm.x, lm.y + 2.6, lm.z);
        this.worldGroup.add(caveLight);
        this.landmarkLights.push({ light: caveLight, base: 20, seed: lm.x });
      } else if (lm.kind === 'tent') {
        // Warm glowing amber lantern sitting on the shelter's wooden side crate
        const lanternLight = new THREE.PointLight(0xffa438, 24, 22, 1.38);
        const yaw = lm.yaw || 0;
        const lx = 1.32;
        const lz = -0.68;
        const rx = lx * Math.cos(yaw) + lz * Math.sin(yaw);
        const rz = -lx * Math.sin(yaw) + lz * Math.cos(yaw);
        lanternLight.position.set(lm.x + rx, lm.y + 0.9, lm.z + rz);
        this.worldGroup.add(lanternLight);
        this.landmarkLights.push({ light: lanternLight, base: 24, seed: lm.x + lm.z });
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

        let fireRig = null;
        let light = null;
        let lightBase = 0;
        let gateDoor = null;

        if (s.type === 'campfire' || s.type === 'torch_stand') {
          const fy = s.type === 'torch_stand' ? 2.66 : 0.24;
          const sc = s.type === 'torch_stand' ? 0.62 : 1.05;
          fireRig = createLayeredLowPolyFire(sc);
          fireRig.position.set(0, fy, 0);
          group.add(fireRig);

          if (activeLights < 10) {
            lightBase = s.type === 'campfire' ? 56 : 34;
            light = new THREE.PointLight(0xff8a26, lightBase, s.type === 'campfire' ? 34 : 26, 1.32);
            light.position.set(0, fy + (s.type === 'campfire' ? 1.15 : 0.72), 0);
            group.add(light);
            activeLights++;
          }
        } else if (s.type === 'cabin') {
          lightBase = 28;
          light = new THREE.PointLight(0xffa638, lightBase, 22, 1.36);
          light.position.set(0.95, 2.05, -1.45);
          group.add(light);
        } else if (s.type === 'watchtower') {
          lightBase = 32;
          light = new THREE.PointLight(0xffaa40, lightBase, 26, 1.36);
          light.position.set(0, 5.55, -1.85);
          group.add(light);
        } else if (s.type === 'gate') {
          model.traverse((obj) => {
            if (obj.name && obj.name.includes('gate_door')) gateDoor = obj;
          });
        }

        group.position.set(s.x, s.y, s.z);
        group.rotation.y = s.yaw || 0;
        this.worldGroup.add(group);
        entry = { group, type: s.type, fireRig, light, lightBase, gateDoor, data: s };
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
          new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff9224).multiplyScalar(1.85) })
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

    this._updateEntities(dt, tSec);
    this._updateFallingTreesAndParticles(dt);
    this._updateEmberSparks(dt, tSec);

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
      // Live scenic preview sweeping past the glowing campfire toward the lake & snow-capped peaks
      const sway = Math.sin(tSec * 0.16) * 0.52;
      const baseAng = 2.24 + sway;
      const dist = 16.5;
      const cx = 6.4 + Math.cos(baseAng) * dist;
      const cz = 4.6 + Math.sin(baseAng) * dist;
      const groundY = getTerrainHeight(cx, cz);
      this.camera.position.set(cx, Math.max(groundY + 3.6, 6.2), cz);
      this.camera.lookAt(14.0, 2.8, -10.0);
      this.fpRig.rig.visible = false;
      this.fpTorchLight.intensity = 0;
    }

    this._updateAtmosphereAndWeather(dt, tSec);

    if (this.composer) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  _updateAtmosphereAndWeather(dt, tSec) {
    const dayT = this.worldState.dayTime;
    const isBlood = this.worldState.bloodMoon && this.worldState.phase === 'night';
    const weather = this.worldState.weather;

    // Stylized Firewatch Dusk Palette States (exact reference hexes anchored in Dusk,
    // golden-dusk late afternoon on Day so opening look immediately matches the aesthetic)
    const P_DAY = {
      zenith: weather === 'storm' ? 0x263052 : weather === 'rain' ? 0x2f3b64 : 0x354072,
      mid: weather === 'storm' ? 0x4b4e6e : weather === 'rain' ? 0x5c5b82 : 0x6a6390,
      horizon: weather === 'storm' ? 0x8e7278 : weather === 'rain' ? 0xc2867c : 0xf59472,
      fog: weather === 'storm' ? 0x45556e : weather === 'fog' ? 0x7388a6 : 0x61799b,
      hemiSky: weather === 'storm' ? 0x586694 : 0x7482c2,
      hemiGround: 0x2a332b,
      sun: weather === 'storm' ? 0xc99c8c : 0xffa170,
      shadowFill: 0x5867a8,
      cloud: weather === 'storm' ? 0x786f86 : 0xf7a28a,
      cloudShadow: 0x8d6c90,
      waterBase: 0x3a5678,
      waterDeep: 0x273e5c,
      sunInt: weather === 'storm' ? 0.88 : weather === 'rain' ? 1.18 : 1.56,
      hemiInt: weather === 'storm' ? 0.92 : 1.38,
      fillInt: 0.5,
      backFillInt: weather === 'storm' ? 0.34 : 0.56,
      fogDens: weather === 'fog' ? 0.017 : weather === 'storm' ? 0.013 : weather === 'rain' ? 0.01 : 0.0074,
      horizonGlow: weather === 'storm' ? 0.14 : 0.38,
      cloudOp: weather === 'storm' ? 0.55 : 0.88,
      bloomStr: 0.38,
      mtnLight: 1.05,
    };

    // Exact Dusk Palette from visual specification:
    // Sky: #323C6B -> #665E8A -> #F48C6A | Fog: #5E7596 | Hemi: #6E7BB8 / #2A332B | Sun: #FF9B6A
    const P_DUSK = {
      zenith: 0x323c6b,
      mid: 0x665e8a,
      horizon: 0xf48c6a,
      fog: 0x5e7596,
      hemiSky: 0x6e7bb8,
      hemiGround: 0x2a332b,
      sun: 0xff9b6a,
      shadowFill: 0x5666a8,
      cloud: 0xf69a82,
      cloudShadow: 0x91698b,
      waterBase: 0x365274,
      waterDeep: 0x253b59,
      sunInt: weather === 'storm' ? 0.85 : 1.46,
      hemiInt: 1.34,
      fillInt: 0.52,
      backFillInt: 0.58,
      fogDens: weather === 'fog' ? 0.018 : weather === 'storm' ? 0.014 : 0.0082,
      horizonGlow: 0.44,
      cloudOp: 0.92,
      bloomStr: 0.42,
      mtnLight: 1.0,
    };

    const P_NIGHT = isBlood
      ? {
          zenith: 0x240b18,
          mid: 0x541b2c,
          horizon: 0xb8382c,
          fog: 0x4a1d28,
          hemiSky: 0x8c3c4c,
          hemiGround: 0x28181a,
          sun: 0xe64d3b,
          shadowFill: 0x582538,
          cloud: 0xb54438,
          cloudShadow: 0x581d2a,
          waterBase: 0x441c27,
          waterDeep: 0x291018,
          sunInt: 0.78,
          hemiInt: 0.78,
          fillInt: 0.4,
          backFillInt: 0.36,
          fogDens: Math.max(0.0115, weather === 'fog' ? 0.019 : 0.0115),
          horizonGlow: 0.32,
          cloudOp: 0.65,
          bloomStr: 0.46,
          mtnLight: 0.72,
        }
      : {
          zenith: 0x131a36,
          mid: 0x242f57,
          horizon: 0x42517d,
          fog: 0x273554,
          hemiSky: 0x586bad,
          hemiGround: 0x1e2827,
          sun: 0x94ade4,
          shadowFill: 0x3f4f8c,
          cloud: 0x4e5f8c,
          cloudShadow: 0x2b365c,
          waterBase: 0x213350,
          waterDeep: 0x152238,
          sunInt: 0.62,
          hemiInt: 0.74,
          fillInt: 0.38,
          backFillInt: 0.34,
          fogDens: Math.max(0.011, weather === 'fog' ? 0.019 : 0.011),
          horizonGlow: 0.14,
          cloudOp: 0.48,
          bloomStr: 0.44,
          mtnLight: 0.62,
        };

    const P_DAWN = {
      zenith: 0x343e70,
      mid: 0x73638f,
      horizon: 0xf79f78,
      fog: 0x677c9e,
      hemiSky: 0x7682be,
      hemiGround: 0x2a332b,
      sun: 0xffa675,
      shadowFill: 0x5868a8,
      cloud: 0xf8aa8e,
      cloudShadow: 0x987292,
      waterBase: 0x3a5678,
      waterDeep: 0x283f5e,
      sunInt: 1.42,
      hemiInt: 1.3,
      fillInt: 0.5,
      backFillInt: 0.54,
      fogDens: weather === 'fog' ? 0.018 : 0.008,
      horizonGlow: 0.42,
      cloudOp: 0.88,
      bloomStr: 0.4,
      mtnLight: 0.98,
    };

    const blendPresets = (a, b, t) => {
      this._colZenith.setHex(a.zenith).lerp(new THREE.Color(b.zenith), t);
      this._colMid.setHex(a.mid).lerp(new THREE.Color(b.mid), t);
      this._colHorizon.setHex(a.horizon).lerp(new THREE.Color(b.horizon), t);
      this._colFog.setHex(a.fog).lerp(new THREE.Color(b.fog), t);
      this._colHemiSky.setHex(a.hemiSky).lerp(new THREE.Color(b.hemiSky), t);
      this._colHemiGround.setHex(a.hemiGround).lerp(new THREE.Color(b.hemiGround), t);
      this._colSun.setHex(a.sun).lerp(new THREE.Color(b.sun), t);
      this._colShadowFill.setHex(a.shadowFill).lerp(new THREE.Color(b.shadowFill), t);
      this._colCloud.setHex(a.cloud).lerp(new THREE.Color(b.cloud), t);
      this._colCloudShadow.setHex(a.cloudShadow).lerp(new THREE.Color(b.cloudShadow), t);
      this._colWaterBase.setHex(a.waterBase).lerp(new THREE.Color(b.waterBase), t);
      this._colWaterDeep.setHex(a.waterDeep).lerp(new THREE.Color(b.waterDeep), t);
      return {
        sunInt: lerp(a.sunInt, b.sunInt, t),
        hemiInt: lerp(a.hemiInt, b.hemiInt, t),
        fillInt: lerp(a.fillInt, b.fillInt, t),
        backFillInt: lerp(a.backFillInt, b.backFillInt, t),
        fogDens: lerp(a.fogDens, b.fogDens, t),
        horizonGlow: lerp(a.horizonGlow, b.horizonGlow, t),
        cloudOp: lerp(a.cloudOp, b.cloudOp, t),
        bloomStr: lerp(a.bloomStr, b.bloomStr, t),
        mtnLight: lerp(a.mtnLight, b.mtnLight, t),
      };
    };

    let state;
    let starOpacity = 0;

    if (dayT < 0.44) {
      const k = Math.max(0, (dayT - 0.24) / 0.2);
      state = blendPresets(P_DAY, P_DUSK, k * 0.45);
      starOpacity = 0.08 * k;
    } else if (dayT < 0.60) {
      const k = (dayT - 0.44) / 0.16;
      if (k < 0.6) {
        state = blendPresets(P_DAY, P_DUSK, Math.min(1, 0.45 + (k / 0.6) * 0.55));
        starOpacity = lerp(0.08, 0.28, k / 0.6);
      } else {
        const nk = (k - 0.6) / 0.4;
        state = blendPresets(P_DUSK, P_NIGHT, nk);
        starOpacity = lerp(0.28, weather === 'clear' ? 0.92 : 0.2, nk);
      }
    } else if (dayT < 0.88) {
      state = blendPresets(P_NIGHT, P_NIGHT, 0);
      starOpacity = weather === 'clear' ? 0.92 : 0.2;
    } else {
      const k = (dayT - 0.88) / 0.12;
      if (k < 0.55) {
        state = blendPresets(P_NIGHT, P_DAWN, k / 0.55);
        starOpacity = lerp(0.9, 0.15, k / 0.55);
      } else {
        state = blendPresets(P_DAWN, P_DAY, (k - 0.55) / 0.45);
        starOpacity = lerp(0.15, 0.0, (k - 0.55) / 0.45);
      }
    }

    // Lightning flash spike during thunderstorms
    if (this._lightningFlash > 0) {
      this._lightningFlash = Math.max(0, this._lightningFlash - dt * 3.8);
      this._colHorizon.lerp(this._colFlash, this._lightningFlash * 0.65);
      this._colFog.lerp(this._colFlash, this._lightningFlash * 0.55);
      state.sunInt += this._lightningFlash * 2.4;
    }

    // Apply Scene Fog & Background
    this.scene.background.copy(this._colFog);
    this.scene.fog.color.copy(this._colFog);
    this.scene.fog.density = state.fogDens;

    // Horizon-angled warm evening light sweeping across the Northeast alpine lake massif
    const isNightPhase = dayT >= 0.58 && dayT <= 0.92;
    const sunAzimuth = isNightPhase ? -0.62 + (dayT - 0.58) * 1.4 : -0.78 - dayT * 0.34;
    const sunElev = isNightPhase ? 0.44 : dayT >= 0.44 && dayT < 0.6 ? 0.24 : 0.33;
    const dirX = Math.cos(sunAzimuth) * Math.cos(sunElev);
    const dirY = Math.sin(sunElev);
    const dirZ = Math.sin(sunAzimuth) * Math.cos(sunElev);

    // Anchor soft 1024x1024 shadow frustum around camera so foreground camp & trees stay crisp
    const focusX = Math.round(this.camera.position.x / 2) * 2;
    const focusZ = Math.round(this.camera.position.z / 2) * 2;
    this.sunLight.target.position.set(focusX, 0, focusZ);
    this.sunLight.position.set(focusX + dirX * 115, dirY * 115, focusZ + dirZ * 115);
    this.sunLight.color.copy(this._colSun);
    this.sunLight.intensity = state.sunInt;

    // Warm-Cold Contrast Hemisphere, Non-Black Bluish-Violet Shadow Fill & Opposite Cool Rim Fill
    this.hemiLight.color.copy(this._colHemiSky);
    this.hemiLight.groundColor.copy(this._colHemiGround);
    this.hemiLight.intensity = state.hemiInt;
    this.ambientNight.color.copy(this._colShadowFill);
    this.ambientNight.intensity = state.fillInt;
    if (this.coolFillLight) {
      this.coolFillLight.position.set(focusX - dirX * 95, 42, focusZ - dirZ * 95);
      this.coolFillLight.color.copy(this._colHemiSky);
      this.coolFillLight.intensity = state.backFillInt;
    }
    this.starMaterial.opacity = starOpacity;

    // Keep Sky Dome & Celestial Orb infinitely anchored around camera
    if (this.skyDome) {
      this.skyDome.position.copy(this.camera.position);
      this.skyUniforms.uZenith.value.copy(this._colZenith);
      this.skyUniforms.uMid.value.copy(this._colMid);
      this.skyUniforms.uHorizon.value.copy(this._colHorizon);
      this.skyUniforms.uCloudColor.value.copy(this._colCloud);
      this.skyUniforms.uCloudShadow.value.copy(this._colCloudShadow);
      this.skyUniforms.uSunDir.value.set(dirX, dirY, dirZ).normalize();
      this.skyUniforms.uHorizonGlow.value = state.horizonGlow;
      this.skyUniforms.uCloudOpacity.value = state.cloudOp;
      this.skyUniforms.uTime.value = tSec;
    }

    // Position Celestial Orb softly above horizon (subtle during dusk so mountain peaks dominate)
    this.celestialOrb.position.set(
      this.camera.position.x + dirX * 265,
      this.camera.position.y + Math.max(dirY * 265, 22),
      this.camera.position.z + dirZ * 265
    );
    this.celestialOrb.visible = isNightPhase || isBlood;
    this.celestialOrb.material.color
      .setHex(isBlood ? 0xff3b2f : 0xe4ecff)
      .multiplyScalar(isBlood ? 1.85 : 1.45);

    // Sync Calm Reflective Dusk Water Uniforms
    if (this.waterUniforms) {
      this.waterUniforms.uTime.value = tSec;
      this.waterUniforms.uBaseColor.value.copy(this._colWaterBase);
      this.waterUniforms.uDeepColor.value.copy(this._colWaterDeep);
      this.waterUniforms.uSkyHorizon.value.copy(this._colHorizon);
      this.waterUniforms.uSkyMid.value.copy(this._colMid);
      this.waterUniforms.uSkyZenith.value.copy(this._colZenith);
      this.waterUniforms.uSunDir.value.set(dirX, dirY, dirZ).normalize();
      this.waterUniforms.uFogColor.value.copy(this._colFog);
      this.waterUniforms.uFogDensity.value = state.fogDens;
      this.waterUniforms.uSunSpecStrength.value = isNightPhase ? 0.28 : 0.56;
    }

    // Sync Snow-Capped Alpine Mountain Shader Uniforms (height-graduated blue-grey mist)
    if (this.vista?.mtnUniforms) {
      const mu = this.vista.mtnUniforms;
      mu.uSunDir.value.set(dirX, Math.max(0.24, dirY), dirZ).normalize();
      mu.uSunColor.value.copy(this._colSun);
      mu.uAmbientSky.value.copy(this._colHemiSky);
      mu.uShadowTint.value.copy(this._colShadowFill);
      mu.uFogColor.value.copy(this._colFog);
      mu.uFogStrength.value = weather === 'fog' ? 0.76 : weather === 'storm' ? 0.68 : 0.5;
      mu.uLightScale.value = state.mtnLight;
    }

    // Sync Valley Height-Fog Mist Ribbons with Live Blue-Grey Fog Color
    if (this.vista?.mistMaterials) {
      for (const mat of this.vista.mistMaterials) {
        mat.uniforms.uColor.value.copy(this._colFog).lerp(this._colMid, 0.14);
        mat.uniforms.uTime.value = tSec;
      }
    }

    // Subtle selective Bloom tuning per lighting phase
    if (this.bloomPass) {
      this.bloomPass.strength = state.bloomStr;
    }

    // Nighttime & dusk fireflies
    this.fireflyMat.opacity =
      weather !== 'storm' && (isNightPhase || (dayT >= 0.46 && dayT < 0.6))
        ? (isNightPhase ? 0.62 : 0.32) + Math.sin(tSec * 3.2) * 0.2
        : 0;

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

    // Organic flickering on landmark lanterns (shelters & cave totems)
    for (const item of this.landmarkLights) {
      const fl = 0.9 + Math.sin(tSec * 8.5 + item.seed) * 0.07 + Math.cos(tSec * 14.3 + item.seed) * 0.04;
      item.light.intensity = item.base * fl;
    }

    // Multi-layered Campfire / Torch flames, Warm PointLights (#FF7A24 -> #FFB042) & Gate swing
    for (const entry of this.structureEntries.values()) {
      const seed = entry.group.position.x * 0.73 + entry.group.position.z * 0.41;
      if (entry.type === 'campfire' || entry.type === 'torch_stand') {
        if (entry.fireRig?.userData?.update) {
          entry.fireRig.userData.update(tSec, seed);
        }
        if (entry.light) {
          const waveA = Math.sin(tSec * 11.4 + seed * 3.0);
          const waveB = Math.cos(tSec * 19.2 + seed * 5.1);
          const fl = 0.88 + waveA * 0.1 + waveB * 0.06;
          entry.light.intensity = (entry.lightBase || 50) * fl;
          // Shift warm firelight organically between deep orange (#FF7A24) and golden amber (#FFB042)
          entry.light.color.copy(this._colFireWarmA).lerp(this._colFireWarmB, 0.45 + waveA * 0.35);
        }
      } else if ((entry.type === 'cabin' || entry.type === 'watchtower') && entry.light) {
        const fl = 0.92 + Math.sin(tSec * 6.8 + seed) * 0.06 + Math.cos(tSec * 13.1 + seed) * 0.03;
        entry.light.intensity = (entry.lightBase || 28) * fl;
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
      entry.torchLight.intensity = !isSelf && torchLit ? 22 : 0;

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

      // Handheld Torch with animated 3-layer low-poly flames
      const torchLit = Boolean(me.torchOn || w === 'torch');
      this.fpRig.torchGroup.visible = torchLit;
      if (torchLit) {
        const fl = 0.88 + Math.sin(tSec * 16 + me.x) * 0.1 + Math.cos(tSec * 23) * 0.05;
        const sideX = w === 'torch' ? 0.34 - swing * 0.14 : -0.37;
        this.fpRig.torchGroup.position.set(sideX - swayX, -0.42 - swayY, -0.55 - (w === 'torch' ? swing * 0.18 : 0));
        this.fpRig.torchGroup.rotation.set(0.14 - (w === 'torch' ? swing * 0.9 : 0), w === 'torch' ? -0.18 : 0.2, w === 'torch' ? 0.14 : -0.16);
        this.fpRig.torchFire?.userData?.update?.(tSec, 1.7);
        this.fpTorchLight.intensity = 34 * fl;
        this.fpTorchLight.color.copy(this._colFireWarmA).lerp(this._colFireWarmB, 0.45 + Math.sin(tSec * 13) * 0.3);
      } else {
        this.fpTorchLight.intensity = 0;
      }
    } else {
      this.fpTorchLight.intensity = me.torchOn ? 28 : 0;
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
