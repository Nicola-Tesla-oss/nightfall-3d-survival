import {
  BUILD_RECIPES,
  CONTEXT_ACTION_META,
  DAY_CYCLE_SECONDS,
  PLAYER_COLORS,
  WORLD_RADIUS,
  getDayPhase,
  sanitizeDisplayId,
  sanitizePlayerName,
} from '../shared/constants.js';
import { clampToWorld, getTerrainHeight, getTerrainSlope } from '../shared/terrain.js';

function hashString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normalizeAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function lerpAngle(a, b, t) {
  return a + normalizeAngle(b - a) * t;
}

const BOT_NAMES = ['Lukas', 'Mira', 'Jonas', 'Elena', 'Tarek', 'Nora'];

export class GameRoom {
  constructor(roomId) {
    this.roomId = roomId;
    this.createdAt = Date.now();
    this.lastActivityAt = Date.now();
    this.simTime = 0;

    // Day/Night cycle starts in golden morning so survivors can orient & gather
    this.dayTime = 0.14;
    this.dayNumber = 1;
    this.phase = getDayPhase(this.dayTime);

    this.displays = new Map(); // socketId -> { socketId, displayId, mode, joinedAt }
    this.players = new Map(); // playerId -> playerState
    this.enemies = new Map(); // enemyId -> enemyState
    this.structures = new Map(); // structureId -> structureState

    this.trees = [];
    this.rocks = [];
    this.bushes = [];
    this.crates = [];
    this.planeWreck = null;

    this.pendingEvents = [];
    this.dirtyResourceIds = new Set();

    this._nextEntityId = 1;
    this._colorIdx = 0;
    this._enemySpawnTimer = 0;
    this._botNameIdx = 0;

    this._generateWorld();
  }

  _id(prefix) {
    return `${prefix}_${this._nextEntityId++}`;
  }

  _nextColor() {
    const color = PLAYER_COLORS[this._colorIdx % PLAYER_COLORS.length];
    this._colorIdx++;
    return color;
  }

  _emitEvent(event) {
    this.pendingEvents.push({
      ...event,
      t: Number(this.simTime.toFixed(2)),
    });
  }

  _generateWorld() {
    const rng = createRng(hashString(`nightfall_world_${this.roomId}`));

    // Iconic crashed airliner in the central clearing
    const wreckX = 0;
    const wreckZ = -3.0;
    this.planeWreck = {
      id: 'plane_wreck_main',
      x: wreckX,
      y: getTerrainHeight(wreckX, wreckZ),
      z: wreckZ,
      yaw: 0.34,
      radius: 4.5,
    };

    // Starter emergency campfire next to the clearing so opening visuals feel alive & warm
    const fireX = 5.8;
    const fireZ = 4.6;
    const starterFireId = this._id('str');
    this.structures.set(starterFireId, {
      id: starterFireId,
      type: 'campfire',
      x: fireX,
      y: getTerrainHeight(fireX, fireZ),
      z: fireZ,
      yaw: 0,
      hp: BUILD_RECIPES.campfire.maxHp,
      maxHp: BUILD_RECIPES.campfire.maxHp,
      radius: BUILD_RECIPES.campfire.radius,
      ownerName: 'Absturzstelle',
    });

    const placedPoints = [
      { x: wreckX, z: wreckZ, r: 9.5 },
      { x: fireX, z: fireZ, r: 4.2 },
    ];

    const tryPickPoint = (minR, maxR, clearance, maxSlope = 0.24) => {
      for (let attempt = 0; attempt < 40; attempt++) {
        const angle = rng() * Math.PI * 2;
        const dist = minR + Math.sqrt(rng()) * (maxR - minR);
        const x = Math.cos(angle) * dist;
        const z = Math.sin(angle) * dist;
        if (getTerrainSlope(x, z) > maxSlope) continue;
        let ok = true;
        for (const p of placedPoints) {
          const dx = x - p.x;
          const dz = z - p.z;
          const minSep = clearance + p.r;
          if (dx * dx + dz * dz < minSep * minSep) {
            ok = false;
            break;
          }
        }
        if (ok) {
          placedPoints.push({ x, z, r: clearance });
          return { x, y: getTerrainHeight(x, z), z };
        }
      }
      return null;
    };

    // 9 airline supply crates near the crash clearing and nearby trails
    for (let i = 0; i < 9; i++) {
      const pt = tryPickPoint(7.5, 32, 2.0, 0.22);
      if (!pt) continue;
      this.crates.push({
        id: this._id('crate'),
        kind: 'crate',
        x: pt.x,
        y: pt.y,
        z: pt.z,
        yaw: rng() * Math.PI * 2,
        scale: 0.95 + rng() * 0.15,
        radius: 0.9,
        alive: true,
        hp: 1,
        maxHp: 1,
        regrowAt: 0,
      });
    }

    // 88 pine trees creating a dense atmospheric forest around the clearing
    for (let i = 0; i < 88; i++) {
      const minR = i < 16 ? 13 : 20;
      const pt = tryPickPoint(minR, WORLD_RADIUS - 5, 3.3, 0.28);
      if (!pt) continue;
      this.trees.push({
        id: this._id('tree'),
        kind: 'pine_tree',
        x: pt.x,
        y: pt.y,
        z: pt.z,
        yaw: rng() * Math.PI * 2,
        scale: 0.84 + rng() * 0.44,
        radius: 1.0,
        alive: true,
        hp: 100,
        maxHp: 100,
        regrowAt: 0,
      });
    }

    // 32 granite rock outcrops
    for (let i = 0; i < 32; i++) {
      const pt = tryPickPoint(11, WORLD_RADIUS - 7, 2.6, 0.34);
      if (!pt) continue;
      this.rocks.push({
        id: this._id('rock'),
        kind: 'rock',
        x: pt.x,
        y: pt.y,
        z: pt.z,
        yaw: rng() * Math.PI * 2,
        scale: 0.8 + rng() * 0.55,
        radius: 1.35,
        alive: true,
        hp: 100,
        maxHp: 100,
        regrowAt: 0,
      });
    }

    // 28 wild berry bushes
    for (let i = 0; i < 28; i++) {
      const pt = tryPickPoint(10, WORLD_RADIUS - 10, 2.0, 0.24);
      if (!pt) continue;
      this.bushes.push({
        id: this._id('bush'),
        kind: 'bush',
        x: pt.x,
        y: pt.y,
        z: pt.z,
        yaw: rng() * Math.PI * 2,
        scale: 0.85 + rng() * 0.35,
        radius: 0.9,
        alive: true,
        hp: 3, // 3 harvests before regenerating
        maxHp: 3,
        regrowAt: 0,
      });
    }
  }

  getResourceById(id) {
    return (
      this.trees.find((r) => r.id === id) ||
      this.rocks.find((r) => r.id === id) ||
      this.bushes.find((r) => r.id === id) ||
      this.crates.find((r) => r.id === id) ||
      null
    );
  }

  registerDisplay(socketId, rawDisplayId) {
    this.lastActivityAt = Date.now();
    const displayId = sanitizeDisplayId(rawDisplayId);
    const info = {
      socketId,
      displayId,
      mode: 'overview',
      joinedAt: Date.now(),
    };
    this.displays.set(socketId, info);
    return info;
  }

  unregisterDisplay(socketId) {
    const info = this.displays.get(socketId);
    if (!info) return;
    this.displays.delete(socketId);
    // Clean up local solo players / bots owned exclusively by this disconnected display socket
    for (const [pid, player] of this.players.entries()) {
      if (player.ownerDisplaySocket === socketId) {
        this.players.delete(pid);
      }
    }
  }

  _spawnPointNearCamp(index = 0) {
    const angle = index * 1.25 + 0.35;
    const dist = 4.6 + (index % 3) * 1.1;
    const x = 7.2 + Math.cos(angle) * dist;
    const z = 8.4 + Math.sin(angle) * dist;
    const clamped = clampToWorld(x, z, 6);
    return {
      x: clamped.x,
      y: getTerrainHeight(clamped.x, clamped.z),
      z: clamped.z,
    };
  }

  addPlayer({
    socketId = null,
    displayId = 'IPAD-1',
    name = 'Überlebender',
    color = null,
    isBot = false,
    isLocalSolo = false,
    ownerDisplaySocket = null,
  }) {
    this.lastActivityAt = Date.now();
    const id = this._id(isBot ? 'bot' : isLocalSolo ? 'solo' : 'plr');
    const cleanDisplay = sanitizeDisplayId(displayId);
    const spawn = this._spawnPointNearCamp(this.players.size);

    const player = {
      id,
      socketId,
      ownerDisplaySocket,
      displayId: cleanDisplay,
      name: sanitizePlayerName(name, isBot ? 'Bot' : 'Überlebender'),
      color: color || this._nextColor(),
      isBot,
      isLocalSolo,
      x: spawn.x,
      y: spawn.y,
      z: spawn.z,
      vx: 0,
      vz: 0,
      yaw: Math.atan2(spawn.x, spawn.z), // roughly facing the clearing/wreck
      pitch: -0.05,
      hp: 100,
      maxHp: 100,
      warmth: 92,
      hunger: 94,
      stamina: 100,
      torchOn: this.phase === 'night' || this.phase === 'dusk',
      torchFuel: 100,
      inventory: {
        wood: 3,
        stone: 2,
        berries: 2,
      },
      status: 'alive',
      downedTimer: 0,
      reviveProgress: 0,
      isSprinting: false,
      swingTimer: 0,
      hurtTimer: 0,
      actionCooldown: 0,
      kills: 0,
      treesChopped: 0,
      input: {
        moveX: 0,
        moveY: 0,
        lookX: 0,
        lookY: 0,
        sprint: false,
        actionHeld: false,
      },
      contextAction: {
        type: 'attack',
        label: CONTEXT_ACTION_META.attack.label,
        tone: CONTEXT_ACTION_META.attack.tone,
        holdable: true,
        targetId: null,
        targetLabel: null,
        progress: 0,
      },
      botBrain: isBot
        ? {
            goalType: 'idle',
            targetId: null,
            rethinkAt: 0,
            wanderX: spawn.x,
            wanderZ: spawn.z,
          }
        : null,
    };

    this.players.set(id, player);
    this._emitEvent({
      type: 'player_join',
      playerId: player.id,
      name: player.name,
      displayId: player.displayId,
      x: player.x,
      z: player.z,
    });
    return player;
  }

  removePlayer(playerId) {
    const player = this.players.get(playerId);
    if (!player) return null;
    this.players.delete(playerId);
    this._emitEvent({
      type: 'player_leave',
      playerId,
      name: player.name,
    });
    return player;
  }

  removePlayerBySocket(socketId) {
    for (const [id, p] of this.players.entries()) {
      if (p.socketId === socketId) {
        return this.removePlayer(id);
      }
    }
    return null;
  }

  spawnBotForDisplay(displayId, ownerDisplaySocket) {
    const cleanDisplay = sanitizeDisplayId(displayId);
    const assigned = Array.from(this.players.values()).filter((p) => p.displayId === cleanDisplay);
    if (assigned.length >= 4) return null;
    const botName = `${BOT_NAMES[this._botNameIdx % BOT_NAMES.length]} (Bot)`;
    this._botNameIdx++;
    return this.addPlayer({
      displayId: cleanDisplay,
      name: botName,
      isBot: true,
      ownerDisplaySocket,
    });
  }

  removeBotForDisplay(displayId) {
    const cleanDisplay = sanitizeDisplayId(displayId);
    const bots = Array.from(this.players.values()).filter(
      (p) => p.displayId === cleanDisplay && p.isBot
    );
    if (bots.length === 0) return null;
    return this.removePlayer(bots[bots.length - 1].id);
  }

  toggleSoloPlayerForDisplay(displayId, ownerDisplaySocket, name = 'Solo-Tester') {
    const cleanDisplay = sanitizeDisplayId(displayId);
    const existing = Array.from(this.players.values()).find(
      (p) => p.displayId === cleanDisplay && p.isLocalSolo
    );
    if (existing) {
      this.removePlayer(existing.id);
      return { active: false, player: null };
    }
    const player = this.addPlayer({
      displayId: cleanDisplay,
      name,
      isLocalSolo: true,
      ownerDisplaySocket,
    });
    return { active: true, player };
  }

  setPlayerInput(playerId, input) {
    const p = this.players.get(playerId);
    if (!p) return;
    this.lastActivityAt = Date.now();
    if (typeof input.moveX === 'number') p.input.moveX = Math.max(-1, Math.min(1, input.moveX));
    if (typeof input.moveY === 'number') p.input.moveY = Math.max(-1, Math.min(1, input.moveY));
    if (typeof input.lookX === 'number') p.input.lookX = Math.max(-1, Math.min(1, input.lookX));
    if (typeof input.lookY === 'number') p.input.lookY = Math.max(-1, Math.min(1, input.lookY));
    if (typeof input.sprint === 'boolean') p.input.sprint = input.sprint;
    if (typeof input.actionHeld === 'boolean') p.input.actionHeld = input.actionHeld;
    if (typeof input.yawDelta === 'number' && Number.isFinite(input.yawDelta)) {
      p.yaw = normalizeAngle(p.yaw + Math.max(-0.6, Math.min(0.6, input.yawDelta)));
    }
    if (typeof input.pitchDelta === 'number' && Number.isFinite(input.pitchDelta)) {
      p.pitch = Math.max(-1.05, Math.min(1.05, p.pitch + Math.max(-0.4, Math.min(0.4, input.pitchDelta))));
    }
  }

  triggerPlayerAction(playerId) {
    const p = this.players.get(playerId);
    if (!p || p.status !== 'alive') return false;
    this.lastActivityAt = Date.now();
    this._computeContextAction(p);
    if (p.contextAction.type === 'revive') {
      return this._performReviveTick(p, 0.32);
    }
    if (p.actionCooldown <= 0) {
      return this._performPrimarySwing(p);
    }
    return false;
  }

  togglePlayerTorch(playerId) {
    const p = this.players.get(playerId);
    if (!p || p.status !== 'alive') return null;
    this.lastActivityAt = Date.now();
    if (!p.torchOn && p.torchFuel <= 2) {
      return { ok: false, reason: 'Fackel muss am Lagerfeuer neu entfacht werden' };
    }
    p.torchOn = !p.torchOn;
    this._emitEvent({
      type: 'torch_toggle',
      playerId: p.id,
      on: p.torchOn,
      x: p.x,
      z: p.z,
    });
    return { ok: true, torchOn: p.torchOn };
  }

  playerEat(playerId) {
    const p = this.players.get(playerId);
    if (!p || p.status !== 'alive') return { ok: false, reason: 'Nicht möglich' };
    this.lastActivityAt = Date.now();
    if (p.inventory.berries <= 0) {
      return { ok: false, reason: 'Keine Beeren im Inventar' };
    }
    p.inventory.berries -= 1;
    p.hunger = Math.min(100, p.hunger + 34);
    p.hp = Math.min(p.maxHp, p.hp + 16);
    p.stamina = Math.min(100, p.stamina + 18);
    this._emitEvent({
      type: 'eat',
      playerId: p.id,
      x: p.x,
      z: p.z,
    });
    return { ok: true };
  }

  playerBuild(playerId, structureType) {
    const p = this.players.get(playerId);
    const recipe = BUILD_RECIPES[structureType];
    if (!p || p.status !== 'alive' || !recipe) {
      return { ok: false, reason: 'Unbekanntes Bauwerk' };
    }
    this.lastActivityAt = Date.now();
    if (p.inventory.wood < recipe.cost.wood || p.inventory.stone < recipe.cost.stone) {
      return {
        ok: false,
        reason: `Benötigt ${recipe.cost.wood} Holz, ${recipe.cost.stone} Stein`,
      };
    }

    const dirX = -Math.sin(p.yaw);
    const dirZ = -Math.cos(p.yaw);
    const rawX = p.x + dirX * recipe.placeDistance;
    const rawZ = p.z + dirZ * recipe.placeDistance;
    const clamped = clampToWorld(rawX, rawZ, 5);
    const px = clamped.x;
    const pz = clamped.z;

    // Prevent placing directly inside the plane wreck or directly overlapping another structure
    const dWreck = Math.hypot(px - this.planeWreck.x, pz - this.planeWreck.z);
    if (dWreck < this.planeWreck.radius + recipe.radius) {
      return { ok: false, reason: 'Zu nah am Flugzeugwrack' };
    }
    for (const s of this.structures.values()) {
      const minSep = s.radius + recipe.radius + 0.4;
      if (Math.hypot(px - s.x, pz - s.z) < minSep) {
        return { ok: false, reason: 'Zu nah an einem anderen Bauwerk' };
      }
    }

    p.inventory.wood -= recipe.cost.wood;
    p.inventory.stone -= recipe.cost.stone;

    const strId = this._id('str');
    const structure = {
      id: strId,
      type: structureType,
      x: px,
      y: getTerrainHeight(px, pz),
      z: pz,
      yaw: p.yaw,
      hp: recipe.maxHp,
      maxHp: recipe.maxHp,
      radius: recipe.radius,
      ownerName: p.name,
    };
    this.structures.set(strId, structure);

    this._emitEvent({
      type: 'build',
      playerId: p.id,
      structureId: strId,
      structureType,
      name: recipe.name,
      x: px,
      z: pz,
    });
    return { ok: true, structure };
  }

  setDayPhase(targetPhase) {
    const targets = {
      day: 0.16,
      dusk: 0.52,
      night: 0.66,
      dawn: 0.91,
    };
    if (!(targetPhase in targets)) return false;
    const prevPhase = this.phase;
    this.dayTime = targets[targetPhase];
    this.phase = getDayPhase(this.dayTime);
    if (prevPhase !== this.phase) {
      this._onPhaseChanged(prevPhase, this.phase);
    }
    return true;
  }

  _onPhaseChanged(prevPhase, nextPhase) {
    this._emitEvent({
      type: 'phase_change',
      from: prevPhase,
      phase: nextPhase,
      dayNumber: this.dayNumber,
    });
    if (nextPhase === 'night' && this.players.size > 0) {
      // Trigger an atmospheric opening howl
      const firstPlayer = this.players.values().next().value;
      this._emitEvent({
        type: 'enemy_howl',
        x: firstPlayer.x + 28,
        z: firstPlayer.z - 22,
      });
    }
  }

  /* ==========================================================================
   * MAIN AUTHORITATIVE SIMULATION STEP
   * ========================================================================== */
  step(dt) {
    this.simTime += dt;

    // Advance day/night cycle
    const prevTime = this.dayTime;
    this.dayTime = (this.dayTime + dt / DAY_CYCLE_SECONDS) % 1;
    if (this.dayTime < prevTime) {
      this.dayNumber += 1;
    }
    const nextPhase = getDayPhase(this.dayTime);
    if (nextPhase !== this.phase) {
      const prev = this.phase;
      this.phase = nextPhase;
      this._onPhaseChanged(prev, nextPhase);
    }

    // Regrow depleted resources over time
    this._stepResourceRegrowth();

    // Update AI bots before player physics
    for (const player of this.players.values()) {
      if (player.isBot) {
        this._stepBotAI(player, dt);
      }
    }

    // Update players (movement, terrain height, vitals, actions)
    for (const player of this.players.values()) {
      this._stepPlayer(player, dt);
    }

    // Spawn & simulate nocturnal enemies
    this._stepEnemies(dt);
  }

  _stepResourceRegrowth() {
    const checkList = (list, fullHp) => {
      for (const item of list) {
        if (!item.alive && item.regrowAt > 0 && this.simTime >= item.regrowAt) {
          item.alive = true;
          item.hp = fullHp;
          item.regrowAt = 0;
          this.dirtyResourceIds.add(item.id);
        }
      }
    };
    checkList(this.trees, 100);
    checkList(this.rocks, 100);
    checkList(this.bushes, 3);
  }

  _stepPlayer(p, dt) {
    if (p.swingTimer > 0) p.swingTimer = Math.max(0, p.swingTimer - dt);
    if (p.hurtTimer > 0) p.hurtTimer = Math.max(0, p.hurtTimer - dt);
    if (p.actionCooldown > 0) p.actionCooldown = Math.max(0, p.actionCooldown - dt);

    // Look rotation from right thumbstick
    const lookYawSpeed = 2.65;
    const lookPitchSpeed = 1.65;
    if (Math.abs(p.input.lookX) > 0.04) {
      p.yaw = normalizeAngle(p.yaw - p.input.lookX * lookYawSpeed * dt);
    }
    if (Math.abs(p.input.lookY) > 0.04) {
      p.pitch = Math.max(-1.05, Math.min(1.05, p.pitch - p.input.lookY * lookPitchSpeed * dt));
    }

    // Downed state handling (crawl slowly + bleed-out -> cooperative revival!)
    if (p.status === 'downed') {
      p.isSprinting = false;
      p.torchOn = false;
      p.downedTimer -= dt;
      // Decay revive progress slowly if nobody is actively reviving
      p.reviveProgress = Math.max(0, p.reviveProgress - dt * 0.08);
      // Slow crawl
      const crawlMag = Math.min(1, Math.hypot(p.input.moveX, p.input.moveY));
      if (crawlMag > 0.1) {
        const fwdX = -Math.sin(p.yaw);
        const fwdZ = -Math.cos(p.yaw);
        const rightX = Math.cos(p.yaw);
        const rightZ = -Math.sin(p.yaw);
        const vx = (fwdX * p.input.moveY + rightX * p.input.moveX) * 1.4;
        const vz = (fwdZ * p.input.moveY + rightZ * p.input.moveX) * 1.4;
        this._moveEntityWithCollisions(p, vx, vz, dt, 0.55);
      }
      if (p.downedTimer <= 0) {
        // Respawn at crash site so sessions never hard-lock
        const spawn = this._spawnPointNearCamp(Math.floor(Math.random() * 6));
        p.x = spawn.x;
        p.z = spawn.z;
        p.y = spawn.y;
        p.hp = 65;
        p.warmth = 70;
        p.hunger = Math.max(55, p.hunger);
        p.stamina = 80;
        p.status = 'alive';
        p.reviveProgress = 0;
        this._emitEvent({
          type: 'player_respawn',
          playerId: p.id,
          name: p.name,
          x: p.x,
          z: p.z,
        });
      }
      p.contextAction = {
        type: 'revive',
        label: 'Hilfe rufen',
        tone: 'crimson',
        holdable: false,
        targetId: null,
        targetLabel: 'Warte auf Rettung',
        progress: p.reviveProgress,
      };
      return;
    }

    // Alive movement relative to facing yaw (-Z forward)
    const moveMag = Math.min(1, Math.hypot(p.input.moveX, p.input.moveY));
    const wantsSprint = p.input.sprint && moveMag > 0.65 && p.stamina > 6;
    p.isSprinting = wantsSprint;

    if (wantsSprint) {
      p.stamina = Math.max(0, p.stamina - 18.5 * dt);
    } else {
      const regen = moveMag > 0.1 ? 11.5 : 19.0;
      p.stamina = Math.min(100, p.stamina + regen * dt);
    }

    const baseSpeed = wantsSprint ? 8.8 : 5.3;
    if (moveMag > 0.05) {
      const fwdX = -Math.sin(p.yaw);
      const fwdZ = -Math.cos(p.yaw);
      const rightX = Math.cos(p.yaw);
      const rightZ = -Math.sin(p.yaw);
      const nx = p.input.moveX / (moveMag > 1 ? moveMag : 1);
      const ny = p.input.moveY / (moveMag > 1 ? moveMag : 1);
      const vx = (fwdX * ny + rightX * nx) * baseSpeed;
      const vz = (fwdZ * ny + rightZ * nx) * baseSpeed;
      this._moveEntityWithCollisions(p, vx, vz, dt, 0.55);
    } else {
      p.vx = 0;
      p.vz = 0;
      p.y = getTerrainHeight(p.x, p.z);
    }

    // Warmth, campfire aura, cabin shelter, torch fuel, hunger & health vitals
    let nearCampfire = false;
    let nearCabin = false;
    for (const s of this.structures.values()) {
      const d = Math.hypot(p.x - s.x, p.z - s.z);
      if (s.type === 'campfire' && d <= BUILD_RECIPES.campfire.warmthRadius) {
        nearCampfire = true;
      } else if (s.type === 'cabin' && d <= BUILD_RECIPES.cabin.warmthRadius) {
        nearCabin = true;
      }
    }

    if (p.torchOn) {
      if (nearCampfire) {
        p.torchFuel = Math.min(100, p.torchFuel + 12 * dt);
      } else {
        p.torchFuel = Math.max(0, p.torchFuel - 0.55 * dt);
        if (p.torchFuel <= 0) {
          p.torchOn = false;
          this._emitEvent({ type: 'torch_toggle', playerId: p.id, on: false, x: p.x, z: p.z });
        }
      }
    } else if (nearCampfire) {
      p.torchFuel = Math.min(100, p.torchFuel + 15 * dt);
    }

    let warmthRate =
      this.phase === 'day'
        ? 2.2
        : this.phase === 'dusk'
          ? -0.9
          : this.phase === 'night'
            ? -3.4
            : -1.4;
    if (nearCampfire) warmthRate += 15.0;
    if (nearCabin) warmthRate += 11.0;
    if (p.torchOn) warmthRate += 2.4;
    p.warmth = Math.max(0, Math.min(100, p.warmth + warmthRate * dt));

    const hungerDrain = p.isSprinting ? 0.85 : 0.48;
    p.hunger = Math.max(0, p.hunger - hungerDrain * dt);

    // Health consequences of freezing / starving vs shelter comfort
    let hpDelta = 0;
    if (p.warmth <= 0) hpDelta -= 3.2;
    if (p.hunger <= 0) hpDelta -= 2.4;
    if (hpDelta === 0 && p.hunger > 55 && p.warmth > 45) {
      hpDelta += nearCabin || nearCampfire ? 2.6 : 0.8;
    }
    if (hpDelta !== 0) {
      p.hp = Math.max(0, Math.min(p.maxHp, p.hp + hpDelta * dt));
      if (p.hp <= 0) {
        this._downPlayer(p, 'Kälte oder Erschöpfung');
        return;
      }
    }

    // Recompute nearest context-sensitive action
    this._computeContextAction(p);

    // Continuous hold-to-act support (chop / mine / forage / revive / attack)
    if (p.input.actionHeld) {
      if (p.contextAction.type === 'revive') {
        this._performReviveTick(p, dt);
      } else if (p.actionCooldown <= 0) {
        this._performPrimarySwing(p);
      }
    }
  }

  _moveEntityWithCollisions(ent, vx, vz, dt, entityRadius) {
    let nx = ent.x + vx * dt;
    let nz = ent.z + vz * dt;

    // Collide smoothly with plane wreck
    const dwx = nx - this.planeWreck.x;
    const dwz = nz - this.planeWreck.z;
    const wMin = this.planeWreck.radius + entityRadius;
    const wDist = Math.hypot(dwx, dwz);
    if (wDist < wMin && wDist > 0.001) {
      nx = this.planeWreck.x + (dwx / wDist) * wMin;
      nz = this.planeWreck.z + (dwz / wDist) * wMin;
    }

    // Collide with living trees & rocks
    for (const tree of this.trees) {
      if (!tree.alive) continue;
      const dx = nx - tree.x;
      const dz = nz - tree.z;
      const minD = tree.radius * 0.55 + entityRadius;
      const d = Math.hypot(dx, dz);
      if (d < minD && d > 0.001) {
        nx = tree.x + (dx / d) * minD;
        nz = tree.z + (dz / d) * minD;
      }
    }
    for (const rock of this.rocks) {
      if (!rock.alive) continue;
      const dx = nx - rock.x;
      const dz = nz - rock.z;
      const minD = rock.radius * 0.8 + entityRadius;
      const d = Math.hypot(dx, dz);
      if (d < minD && d > 0.001) {
        nx = rock.x + (dx / d) * minD;
        nz = rock.z + (dz / d) * minD;
      }
    }

    // Collide with campfires & barricades (cabins allow stepping near/in doorway)
    for (const s of this.structures.values()) {
      if (s.type === 'cabin') continue;
      const dx = nx - s.x;
      const dz = nz - s.z;
      const minD = s.radius * 0.78 + entityRadius;
      const d = Math.hypot(dx, dz);
      if (d < minD && d > 0.001) {
        nx = s.x + (dx / d) * minD;
        nz = s.z + (dz / d) * minD;
      }
    }

    const clamped = clampToWorld(nx, nz, 2.8);
    ent.vx = (clamped.x - ent.x) / Math.max(dt, 0.001);
    ent.vz = (clamped.z - ent.z) / Math.max(dt, 0.001);
    ent.x = clamped.x;
    ent.z = clamped.z;
    ent.y = getTerrainHeight(ent.x, ent.z);
  }

  _computeContextAction(p) {
    const fwdX = -Math.sin(p.yaw);
    const fwdZ = -Math.cos(p.yaw);

    // 1. Downed teammate revival (highest priority)
    let bestDowned = null;
    let bestDownedDist = 3.6;
    for (const ally of this.players.values()) {
      if (ally.id === p.id || ally.status !== 'downed') continue;
      const d = Math.hypot(ally.x - p.x, ally.z - p.z);
      if (d < bestDownedDist) {
        bestDownedDist = d;
        bestDowned = ally;
      }
    }
    if (bestDowned) {
      p.contextAction = {
        ...CONTEXT_ACTION_META.revive,
        targetId: bestDowned.id,
        targetLabel: bestDowned.name,
        progress: bestDowned.reviveProgress,
      };
      return;
    }

    // 2. Enemy cannibal in melee range
    let bestEnemy = null;
    let bestEnemyScore = Infinity;
    for (const e of this.enemies.values()) {
      const dx = e.x - p.x;
      const dz = e.z - p.z;
      const d = Math.hypot(dx, dz);
      if (d > 4.0) continue;
      const dot = (dx * fwdX + dz * fwdZ) / (d || 1);
      if (dot < -0.15 && d > 1.8) continue;
      const score = d - dot * 1.1;
      if (score < bestEnemyScore) {
        bestEnemyScore = score;
        bestEnemy = e;
      }
    }
    if (bestEnemy) {
      p.contextAction = {
        ...CONTEXT_ACTION_META.attack,
        targetId: bestEnemy.id,
        targetLabel: 'Waldbewohner',
        progress: 1 - bestEnemy.hp / bestEnemy.maxHp,
      };
      return;
    }

    // 3. Nearest interactable world resource (crate > bush > tree > rock weighted by facing)
    const findBest = (list, maxDist) => {
      let winner = null;
      let winnerScore = Infinity;
      for (const item of list) {
        if (!item.alive) continue;
        const dx = item.x - p.x;
        const dz = item.z - p.z;
        const d = Math.hypot(dx, dz);
        if (d > maxDist) continue;
        const dot = (dx * fwdX + dz * fwdZ) / (d || 1);
        if (dot < -0.25 && d > 1.7) continue;
        const score = d - dot * 1.25;
        if (score < winnerScore) {
          winnerScore = score;
          winner = item;
        }
      }
      return winner;
    };

    const crate = findBest(this.crates, 3.2);
    if (crate) {
      p.contextAction = {
        ...CONTEXT_ACTION_META.loot,
        targetId: crate.id,
        targetLabel: 'Frachtkiste',
        progress: 0,
      };
      return;
    }

    const bush = findBest(this.bushes, 3.1);
    if (bush) {
      p.contextAction = {
        ...CONTEXT_ACTION_META.forage,
        targetId: bush.id,
        targetLabel: 'Beerenstrauch',
        progress: 1 - bush.hp / bush.maxHp,
      };
      return;
    }

    const tree = findBest(this.trees, 3.6);
    if (tree) {
      p.contextAction = {
        ...CONTEXT_ACTION_META.chop,
        targetId: tree.id,
        targetLabel: 'Kiefer',
        progress: 1 - tree.hp / tree.maxHp,
      };
      return;
    }

    const rock = findBest(this.rocks, 3.5);
    if (rock) {
      p.contextAction = {
        ...CONTEXT_ACTION_META.mine,
        targetId: rock.id,
        targetLabel: 'Felsen',
        progress: 1 - rock.hp / rock.maxHp,
      };
      return;
    }

    p.contextAction = {
      ...CONTEXT_ACTION_META.attack,
      targetId: null,
      targetLabel: null,
      progress: 0,
    };
  }

  _performReviveTick(healer, dt) {
    const ally = this.players.get(healer.contextAction.targetId);
    if (!ally || ally.status !== 'downed') return false;
    if (Math.hypot(ally.x - healer.x, ally.z - healer.z) > 4.0) return false;

    ally.reviveProgress = Math.min(1, ally.reviveProgress + dt * 0.45);
    healer.contextAction.progress = ally.reviveProgress;

    if (ally.reviveProgress >= 1) {
      ally.status = 'alive';
      ally.hp = 60;
      ally.warmth = Math.max(55, ally.warmth);
      ally.reviveProgress = 0;
      ally.downedTimer = 0;
      this._emitEvent({
        type: 'revive_complete',
        healerId: healer.id,
        healerName: healer.name,
        targetId: ally.id,
        targetName: ally.name,
        x: ally.x,
        z: ally.z,
      });
    }
    return true;
  }

  _performPrimarySwing(p) {
    p.swingTimer = 0.34;
    p.actionCooldown = 0.46;
    p.stamina = Math.max(0, p.stamina - 6);

    const ctx = p.contextAction;

    // 1. Check combat hit against any enemy in melee arc
    const fwdX = -Math.sin(p.yaw);
    const fwdZ = -Math.cos(p.yaw);
    let hitAnyEnemy = false;
    for (const e of Array.from(this.enemies.values())) {
      const dx = e.x - p.x;
      const dz = e.z - p.z;
      const d = Math.hypot(dx, dz);
      if (d > 3.7) continue;
      const dot = (dx * fwdX + dz * fwdZ) / (d || 1);
      if (dot < 0.1 && d > 1.7) continue;

      hitAnyEnemy = true;
      const dmg = p.torchOn ? 32 : 28;
      e.hp -= dmg;
      e.hurtTimer = 0.3;
      e.staggerTimer = 0.35;
      // Knockback
      const kx = (dx / (d || 1)) * 2.2;
      const kz = (dz / (d || 1)) * 2.2;
      const knocked = clampToWorld(e.x + kx, e.z + kz, 3);
      e.x = knocked.x;
      e.z = knocked.z;
      e.y = getTerrainHeight(e.x, e.z);

      if (e.hp <= 0) {
        this.enemies.delete(e.id);
        p.kills += 1;
        this._emitEvent({
          type: 'enemy_killed',
          playerId: p.id,
          enemyId: e.id,
          x: e.x,
          z: e.z,
        });
      } else {
        this._emitEvent({
          type: 'combat_hit',
          playerId: p.id,
          enemyId: e.id,
          x: e.x,
          z: e.z,
        });
      }
    }
    if (hitAnyEnemy) return true;

    // 2. Context resource interaction
    const target = ctx.targetId ? this.getResourceById(ctx.targetId) : null;
    if (target && target.alive) {
      if (ctx.type === 'chop') {
        target.hp -= 25;
        this.dirtyResourceIds.add(target.id);
        this._emitEvent({
          type: 'wood_chop',
          playerId: p.id,
          targetId: target.id,
          x: target.x,
          z: target.z,
        });
        if (target.hp <= 0) {
          target.alive = false;
          target.regrowAt = this.simTime + 150;
          p.inventory.wood += 4;
          p.treesChopped += 1;
          this._emitEvent({
            type: 'tree_fall',
            playerId: p.id,
            targetId: target.id,
            x: target.x,
            z: target.z,
            dirX: fwdX,
            dirZ: fwdZ,
          });
        }
        return true;
      }

      if (ctx.type === 'mine') {
        target.hp -= 25;
        this.dirtyResourceIds.add(target.id);
        this._emitEvent({
          type: 'stone_mine',
          playerId: p.id,
          targetId: target.id,
          x: target.x,
          z: target.z,
        });
        if (target.hp <= 0) {
          target.alive = false;
          target.regrowAt = this.simTime + 170;
          p.inventory.stone += 3;
        }
        return true;
      }

      if (ctx.type === 'forage') {
        target.hp -= 1;
        p.inventory.berries += 2;
        this.dirtyResourceIds.add(target.id);
        this._emitEvent({
          type: 'forage',
          playerId: p.id,
          targetId: target.id,
          x: target.x,
          z: target.z,
        });
        if (target.hp <= 0) {
          target.alive = false;
          target.regrowAt = this.simTime + 110;
        }
        return true;
      }

      if (ctx.type === 'loot') {
        target.alive = false;
        target.hp = 0;
        target.regrowAt = 0;
        this.dirtyResourceIds.add(target.id);
        p.inventory.wood += 4;
        p.inventory.stone += 2;
        p.inventory.berries += 3;
        this._emitEvent({
          type: 'crate_loot',
          playerId: p.id,
          targetId: target.id,
          x: target.x,
          z: target.z,
        });
        return true;
      }
    }

    this._emitEvent({
      type: 'axe_swing',
      playerId: p.id,
      x: p.x,
      z: p.z,
    });
    return true;
  }

  _downPlayer(p, cause) {
    if (p.status === 'downed') return;
    p.status = 'downed';
    p.hp = 0;
    p.downedTimer = 45;
    p.reviveProgress = 0;
    p.torchOn = false;
    this._emitEvent({
      type: 'player_downed',
      playerId: p.id,
      name: p.name,
      cause,
      x: p.x,
      z: p.z,
    });
  }

  /* ==========================================================================
   * NOCTURNAL ENEMIES (CANNIBALS WITH GLOWING EYES)
   * ========================================================================== */
  _stepEnemies(dt) {
    const alivePlayers = Array.from(this.players.values()).filter((p) => p.status === 'alive');

    // Target enemy count based on phase & dayNumber
    let targetEnemyCount = 0;
    if (alivePlayers.length > 0) {
      if (this.phase === 'dusk') {
        targetEnemyCount = Math.min(3, 1 + Math.floor(alivePlayers.length / 2));
      } else if (this.phase === 'night') {
        targetEnemyCount = Math.min(12, 3 + this.dayNumber * 2 + alivePlayers.length);
      }
    }

    this._enemySpawnTimer -= dt;
    if (this.enemies.size < targetEnemyCount && this._enemySpawnTimer <= 0 && alivePlayers.length > 0) {
      this._spawnEnemyNear(alivePlayers);
      this._enemySpawnTimer = this.phase === 'night' ? 4.5 : 8.5;
    }

    for (const [eid, e] of Array.from(this.enemies.entries())) {
      if (e.hurtTimer > 0) e.hurtTimer = Math.max(0, e.hurtTimer - dt);
      if (e.attackCooldown > 0) e.attackCooldown = Math.max(0, e.attackCooldown - dt);
      if (e.howlCooldown > 0) e.howlCooldown = Math.max(0, e.howlCooldown - dt);
      if (e.staggerTimer > 0) {
        e.staggerTimer = Math.max(0, e.staggerTimer - dt);
        continue;
      }

      // Retreat and despawn during daylight / dawn
      if (this.phase === 'day' || this.phase === 'dawn' || alivePlayers.length === 0) {
        const fleeAngle = Math.atan2(e.x, e.z);
        const speed = 7.4;
        const fx = Math.sin(fleeAngle) * speed;
        const fz = Math.cos(fleeAngle) * speed;
        e.yaw = Math.atan2(-fx, -fz);
        e.x += fx * dt;
        e.z += fz * dt;
        e.y = getTerrainHeight(e.x, e.z);
        e.state = 'fleeing';
        if (Math.hypot(e.x, e.z) > WORLD_RADIUS - 4) {
          this.enemies.delete(eid);
        }
        continue;
      }

      // Pick closest living survivor
      let target = null;
      let targetDist = Infinity;
      for (const p of alivePlayers) {
        const d = Math.hypot(p.x - e.x, p.z - e.z);
        if (d < targetDist) {
          targetDist = d;
          target = p;
        }
      }
      if (!target) continue;

      // Occasional eerie night howl when stalking from mid-range
      if (e.howlCooldown <= 0 && targetDist > 12 && targetDist < 34) {
        e.howlCooldown = 18 + Math.random() * 14;
        this._emitEvent({
          type: 'enemy_howl',
          enemyId: e.id,
          x: e.x,
          z: e.z,
        });
      }

      // Check if a barricade or cabin blocks the enemy
      let blockingStructure = null;
      for (const s of this.structures.values()) {
        if (s.type === 'campfire') continue;
        const ds = Math.hypot(s.x - e.x, s.z - e.z);
        if (ds < s.radius + 1.55) {
          blockingStructure = s;
          break;
        }
      }

      if (blockingStructure && e.attackCooldown <= 0) {
        e.attackCooldown = 1.4;
        e.state = 'attacking';
        blockingStructure.hp -= 16;
        if (blockingStructure.type === 'barricade') {
          e.hp -= BUILD_RECIPES.barricade.spikeDamage;
          e.hurtTimer = 0.2;
        }
        if (blockingStructure.hp <= 0) {
          this.structures.delete(blockingStructure.id);
          this._emitEvent({
            type: 'structure_destroyed',
            structureId: blockingStructure.id,
            structureType: blockingStructure.type,
            x: blockingStructure.x,
            z: blockingStructure.z,
          });
        }
        if (e.hp <= 0) {
          this.enemies.delete(eid);
          this._emitEvent({ type: 'enemy_killed', enemyId: e.id, x: e.x, z: e.z });
          continue;
        }
        continue;
      }

      // Compute steering toward survivor with slight eerie flanking orbit near firelight
      const dx = target.x - e.x;
      const dz = target.z - e.z;
      const dist = Math.hypot(dx, dz) || 1;
      let dirX = dx / dist;
      let dirZ = dz / dist;

      // Slight circling strafe when near bright campfires
      let nearFire = false;
      for (const s of this.structures.values()) {
        if (s.type === 'campfire' && Math.hypot(e.x - s.x, e.z - s.z) < 7.5) {
          nearFire = true;
          break;
        }
      }
      if (nearFire && dist > 3.2) {
        const strafe = e.strafeDir;
        dirX = dirX * 0.68 - (dz / dist) * 0.55 * strafe;
        dirZ = dirZ * 0.68 + (dx / dist) * 0.55 * strafe;
      }

      const desiredYaw = Math.atan2(-dirX, -dirZ);
      e.yaw = lerpAngle(e.yaw, desiredYaw, Math.min(1, dt * 8));

      if (dist > 1.85) {
        e.state = dist < 14 ? 'chasing' : 'stalking';
        const speed = (e.state === 'chasing' ? 5.25 : 3.9) * (nearFire ? 0.84 : 1.0);
        const clamped = clampToWorld(e.x + dirX * speed * dt, e.z + dirZ * speed * dt, 3);
        e.x = clamped.x;
        e.z = clamped.z;
        e.y = getTerrainHeight(e.x, e.z);
      } else if (e.attackCooldown <= 0) {
        e.state = 'attacking';
        e.attackCooldown = 1.35;
        const dmg = 14 + Math.min(8, this.dayNumber * 2);
        target.hp = Math.max(0, target.hp - dmg);
        target.hurtTimer = 0.45;
        this._emitEvent({
          type: 'player_hurt',
          playerId: target.id,
          enemyId: e.id,
          damage: dmg,
          x: target.x,
          z: target.z,
        });
        if (target.hp <= 0) {
          this._downPlayer(target, 'Nächtlicher Angriff');
        }
      }
    }
  }

  _spawnEnemyNear(alivePlayers) {
    const anchor = alivePlayers[Math.floor(Math.random() * alivePlayers.length)];
    const angle = Math.random() * Math.PI * 2;
    const dist = 28 + Math.random() * 18;
    const pos = clampToWorld(anchor.x + Math.cos(angle) * dist, anchor.z + Math.sin(angle) * dist, 5);
    const id = this._id('can');
    const maxHp = 75 + Math.min(45, (this.dayNumber - 1) * 12);
    this.enemies.set(id, {
      id,
      x: pos.x,
      y: getTerrainHeight(pos.x, pos.z),
      z: pos.z,
      yaw: Math.atan2(-(anchor.x - pos.x), -(anchor.z - pos.z)),
      hp: maxHp,
      maxHp,
      state: 'stalking',
      hurtTimer: 0,
      staggerTimer: 0,
      attackCooldown: 0.6,
      howlCooldown: 3 + Math.random() * 6,
      strafeDir: Math.random() < 0.5 ? 1 : -1,
    });
  }

  /* ==========================================================================
   * INTELLIGENT DEMO-BOT AI (FOR IMMEDIATE 1P-4P SPLITSCREEN TESTING)
   * ========================================================================== */
  _stepBotAI(bot, dt) {
    if (bot.status !== 'alive') {
      bot.input.moveX = 0;
      bot.input.moveY = 0;
      bot.input.actionHeld = false;
      bot.input.sprint = false;
      return;
    }

    // Eat berries if hungry or hurt
    if ((bot.hunger < 55 || bot.hp < 65) && bot.inventory.berries > 0) {
      this.playerEat(bot.id);
    }

    // Manage torch automatically at night
    const isDark = this.phase === 'night' || this.phase === 'dusk';
    if (isDark && !bot.torchOn && bot.torchFuel > 15) {
      bot.torchOn = true;
    } else if (!isDark && bot.torchOn) {
      bot.torchOn = false;
    }

    const steerToward = (tx, tz, stopDist, shouldSprint = false) => {
      const dx = tx - bot.x;
      const dz = tz - bot.z;
      const d = Math.hypot(dx, dz);
      const targetYaw = Math.atan2(-dx, -dz);
      bot.yaw = lerpAngle(bot.yaw, targetYaw, Math.min(1, dt * 6));
      bot.pitch = -0.04;
      if (d > stopDist) {
        bot.input.moveX = 0;
        bot.input.moveY = 1;
        bot.input.sprint = shouldSprint && bot.stamina > 35;
      } else {
        bot.input.moveX = 0;
        bot.input.moveY = 0;
        bot.input.sprint = false;
      }
      return d;
    };

    // Priority 1: Revive downed teammate
    let downedAlly = null;
    for (const p of this.players.values()) {
      if (p.id !== bot.id && p.status === 'downed') {
        downedAlly = p;
        break;
      }
    }
    if (downedAlly) {
      const d = steerToward(downedAlly.x, downedAlly.z, 2.2, true);
      bot.input.actionHeld = d <= 3.1;
      return;
    }

    // Priority 2: Defend against nearby cannibals
    let nearestEnemy = null;
    let nearestEnemyDist = 15;
    for (const e of this.enemies.values()) {
      const d = Math.hypot(e.x - bot.x, e.z - bot.z);
      if (d < nearestEnemyDist) {
        nearestEnemyDist = d;
        nearestEnemy = e;
      }
    }
    if (nearestEnemy) {
      const d = steerToward(nearestEnemy.x, nearestEnemy.z, 2.4, true);
      bot.input.actionHeld = d <= 3.3;
      return;
    }

    // Priority 3: Warm up at a campfire when cold or at night
    if (bot.warmth < 52 || (this.phase === 'night' && Math.hypot(bot.x - 5.8, bot.z - 4.6) > 13)) {
      let bestFire = null;
      let bestFireDist = Infinity;
      for (const s of this.structures.values()) {
        if (s.type !== 'campfire') continue;
        const d = Math.hypot(s.x - bot.x, s.z - bot.z);
        if (d < bestFireDist) {
          bestFireDist = d;
          bestFire = s;
        }
      }
      if (bestFire) {
        steerToward(bestFire.x, bestFire.z, 4.2, false);
        bot.input.actionHeld = false;
        return;
      }
    }

    // Priority 4: Build a barricade near camp if rich in wood
    if (bot.inventory.wood >= 7 && this.structures.size < 8 && Math.hypot(bot.x, bot.z) < 22) {
      this.playerBuild(bot.id, 'barricade');
    }

    // Priority 5: Forage, loot crates, chop trees, or mine rocks
    const brain = bot.botBrain;
    let targetObj = brain.targetId ? this.getResourceById(brain.targetId) : null;
    if (!targetObj || !targetObj.alive || this.simTime >= brain.rethinkAt) {
      brain.rethinkAt = this.simTime + 14;
      const pool =
        bot.inventory.berries < 3
          ? [...this.bushes, ...this.crates]
          : bot.inventory.wood < 8
            ? this.trees
            : this.rocks;
      let closest = null;
      let bestD = Infinity;
      for (const item of pool) {
        if (!item.alive) continue;
        const d = Math.hypot(item.x - bot.x, item.z - bot.z);
        if (d < bestD && Math.hypot(item.x, item.z) < 48) {
          bestD = d;
          closest = item;
        }
      }
      brain.targetId = closest?.id || null;
      targetObj = closest;
    }

    if (targetObj && targetObj.alive) {
      const d = steerToward(targetObj.x, targetObj.z, 2.5, dGreater(bot, targetObj, 14));
      bot.input.actionHeld = d <= 3.1;
    } else {
      bot.input.moveX = 0;
      bot.input.moveY = 0;
      bot.input.actionHeld = false;
    }
  }

  /* ==========================================================================
   * SNAPSHOT SERIALIZATION
   * ========================================================================== */
  getInitSnapshot() {
    return {
      roomId: this.roomId,
      dayTime: this.dayTime,
      dayNumber: this.dayNumber,
      phase: this.phase,
      planeWreck: this.planeWreck,
      trees: this.trees,
      rocks: this.rocks,
      bushes: this.bushes,
      crates: this.crates,
      structures: Array.from(this.structures.values()),
      players: Array.from(this.players.values()).map((p) => this._serializePlayer(p)),
      enemies: Array.from(this.enemies.values()).map((e) => this._serializeEnemy(e)),
    };
  }

  getTickSnapshot() {
    const resourceUpdates = [];
    if (this.dirtyResourceIds.size > 0) {
      for (const id of this.dirtyResourceIds) {
        const res = this.getResourceById(id);
        if (res) {
          resourceUpdates.push({
            id: res.id,
            kind: res.kind,
            alive: res.alive,
            hp: res.hp,
          });
        }
      }
      this.dirtyResourceIds.clear();
    }

    const events = this.pendingEvents.splice(0, this.pendingEvents.length);

    return {
      roomId: this.roomId,
      simTime: Number(this.simTime.toFixed(2)),
      dayTime: Number(this.dayTime.toFixed(4)),
      dayNumber: this.dayNumber,
      phase: this.phase,
      players: Array.from(this.players.values()).map((p) => this._serializePlayer(p)),
      enemies: Array.from(this.enemies.values()).map((e) => this._serializeEnemy(e)),
      structures: Array.from(this.structures.values()),
      resourceUpdates,
      events,
    };
  }

  _serializePlayer(p) {
    return {
      id: p.id,
      displayId: p.displayId,
      name: p.name,
      color: p.color,
      isBot: p.isBot,
      isLocalSolo: p.isLocalSolo,
      x: Number(p.x.toFixed(2)),
      y: Number(p.y.toFixed(2)),
      z: Number(p.z.toFixed(2)),
      yaw: Number(p.yaw.toFixed(3)),
      pitch: Number(p.pitch.toFixed(3)),
      hp: Math.round(p.hp),
      maxHp: p.maxHp,
      warmth: Math.round(p.warmth),
      hunger: Math.round(p.hunger),
      stamina: Math.round(p.stamina),
      torchOn: p.torchOn,
      torchFuel: Math.round(p.torchFuel),
      inventory: { ...p.inventory },
      status: p.status,
      downedTimer: Math.ceil(p.downedTimer),
      reviveProgress: Number(p.reviveProgress.toFixed(2)),
      isSprinting: p.isSprinting,
      speed: Number(Math.hypot(p.vx, p.vz).toFixed(2)),
      swingTimer: Number(p.swingTimer.toFixed(2)),
      hurtTimer: Number(p.hurtTimer.toFixed(2)),
      kills: p.kills,
      treesChopped: p.treesChopped,
      contextAction: p.contextAction,
    };
  }

  _serializeEnemy(e) {
    return {
      id: e.id,
      x: Number(e.x.toFixed(2)),
      y: Number(e.y.toFixed(2)),
      z: Number(e.z.toFixed(2)),
      yaw: Number(e.yaw.toFixed(3)),
      hp: Math.round(e.hp),
      maxHp: e.maxHp,
      state: e.state,
      hurtTimer: Number(e.hurtTimer.toFixed(2)),
    };
  }
}

function dGreater(a, b, threshold) {
  return Math.hypot(a.x - b.x, a.z - b.z) > threshold;
}
