import {
  BUILD_RECIPES,
  CRAFT_RECIPES,
  DAY_CYCLE_SECONDS,
  ENEMY_TYPES,
  LANDMARKS,
  PLAYER_COLORS,
  WATER_LEVEL,
  WEAPONS,
  WORLD_RADIUS,
  getDayPhase,
  isBloodMoonNight,
  sanitizePlayerName,
} from '../shared/constants.js';
import {
  clampToWorld,
  getTerrainHeight,
  getTerrainSlope,
  getWaterDepth,
  isWater,
} from '../shared/terrain.js';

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

export class GameRoom {
  constructor(roomId) {
    this.roomId = roomId;
    this.createdAt = Date.now();
    this.lastActivityAt = Date.now();
    this.simTime = 0;

    // Start in crisp morning sunlight so players immediately see the dense forest & lake
    this.dayTime = 0.14;
    this.dayNumber = 1;
    this.phase = getDayPhase(this.dayTime);
    this.bloodMoon = false;

    // Dynamic weather state
    this.weather = 'clear'; // 'clear' | 'fog' | 'rain' | 'storm'
    this._weatherChangeAt = 85;
    this._nextLightningAt = 0;

    this.players = new Map();
    this.enemies = new Map();
    this.structures = new Map();
    this.projectiles = new Map();

    this.trees = [];
    this.rocks = [];
    this.bushes = [];
    this.crates = [];
    this.landmarkProps = []; // plane_wreck, tents, cave_arch, old_watchtower

    this.pendingEvents = [];
    this.dirtyResourceIds = new Set();

    this._nextEntityId = 1;
    this._colorIdx = 0;
    this._enemySpawnTimer = 2.0;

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

  /* ==========================================================================
   * DENSE WORLD GENERATION: 4 LANDMARKS, LAKE, 185 TREES, 52 ROCKS, 42 BUSHES
   * ========================================================================== */
  _generateWorld() {
    const rng = createRng(hashString(`nightfall_v2_${this.roomId}`));

    const crash = LANDMARKS[0]; // (0, -4)
    const camp = LANDMARKS[1]; // (-38, 24)
    const cave = LANDMARKS[2]; // (48, 32)
    const tower = LANDMARKS[3]; // (-34, -38)

    // 1. Crashed Airliner Landmark
    this.landmarkProps.push({
      id: 'poi_plane_wreck',
      kind: 'plane_wreck',
      name: crash.name,
      x: crash.x,
      y: getTerrainHeight(crash.x, crash.z),
      z: crash.z,
      yaw: 0.34,
      radius: 4.8,
    });

    // Starter warm campfire right near the wreck clearing
    const starterFireId = this._id('str');
    this.structures.set(starterFireId, {
      id: starterFireId,
      type: 'campfire',
      x: 6.4,
      y: getTerrainHeight(6.4, 4.6),
      z: 4.6,
      yaw: 0,
      hp: BUILD_RECIPES.campfire.maxHp,
      maxHp: BUILD_RECIPES.campfire.maxHp,
      radius: BUILD_RECIPES.campfire.radius,
      isOpen: false,
      ownerName: 'Absturzstelle',
    });

    // 2. Abandoned Expedition Camp Landmark (-38, 24)
    this.landmarkProps.push(
      {
        id: 'poi_tent_1',
        kind: 'tent',
        name: camp.name,
        x: camp.x - 3.2,
        y: getTerrainHeight(camp.x - 3.2, camp.z - 1.5),
        z: camp.z - 1.5,
        yaw: 0.55,
        radius: 2.1,
      },
      {
        id: 'poi_tent_2',
        kind: 'tent',
        name: camp.name,
        x: camp.x + 3.4,
        y: getTerrainHeight(camp.x + 3.4, camp.z + 1.8),
        z: camp.z + 1.8,
        yaw: -1.2,
        radius: 2.1,
      }
    );
    const campTorchId = this._id('str');
    this.structures.set(campTorchId, {
      id: campTorchId,
      type: 'torch_stand',
      x: camp.x,
      y: getTerrainHeight(camp.x, camp.z + 2.8),
      z: camp.z + 2.8,
      yaw: 0,
      hp: BUILD_RECIPES.torch_stand.maxHp,
      maxHp: BUILD_RECIPES.torch_stand.maxHp,
      radius: BUILD_RECIPES.torch_stand.radius,
      isOpen: false,
      ownerName: 'Zeltlager',
    });

    // 3. Dark Cave Entrance Landmark (48, 32)
    this.landmarkProps.push({
      id: 'poi_cave_arch',
      kind: 'cave_arch',
      name: cave.name,
      x: cave.x + 1.5,
      y: getTerrainHeight(cave.x + 1.5, cave.z + 1.5),
      z: cave.z + 1.5,
      yaw: 0.78, // faces northwest toward clearing
      radius: 4.5,
    });

    // 4. Old Watchtower on Northern Hill (-34, -38) — real climbable watchtower structure!
    const oldTowerId = this._id('str');
    this.structures.set(oldTowerId, {
      id: oldTowerId,
      type: 'watchtower',
      x: tower.x,
      y: getTerrainHeight(tower.x, tower.z),
      z: tower.z,
      yaw: 0.65,
      hp: BUILD_RECIPES.watchtower.maxHp,
      maxHp: BUILD_RECIPES.watchtower.maxHp,
      radius: BUILD_RECIPES.watchtower.radius,
      isOpen: false,
      ownerName: 'Alter Wachturm',
    });

    // Track occupied circles so trees/rocks never clip into landmarks or spawn zones
    const reserved = [
      { x: crash.x, z: crash.z, r: 10.5 },
      { x: 6.4, z: 4.6, r: 4.5 },
      { x: 7.5, z: 9.0, r: 5.5 }, // player spawn clearing
      { x: camp.x, z: camp.z, r: 8.5 },
      { x: cave.x, z: cave.z, r: 9.5 },
      { x: tower.x, z: tower.z, r: 8.5 },
    ];

    // Add curated Supply Crates at every POI (rich exploration rewards!)
    const addCrateAt = (cx, cz, tier = 1) => {
      if (isWater(cx, cz)) return;
      this.crates.push({
        id: this._id('crate'),
        kind: 'crate',
        x: cx,
        y: getTerrainHeight(cx, cz),
        z: cz,
        yaw: rng() * Math.PI * 2,
        scale: 0.95 + rng() * 0.15,
        radius: 0.9,
        alive: true,
        hp: 1,
        maxHp: 1,
        tier,
        regrowAt: 0,
      });
      reserved.push({ x: cx, z: cz, r: 1.8 });
    };

    // Crash site starter crates
    addCrateAt(-6.8, 3.2, 1);
    addCrateAt(9.5, -1.5, 1);
    addCrateAt(-2.5, 8.8, 1);
    addCrateAt(11.2, 8.5, 1);

    // Abandoned camp crates
    addCrateAt(camp.x - 0.5, camp.z - 2.6, 2);
    addCrateAt(camp.x + 4.8, camp.z - 1.2, 2);
    addCrateAt(camp.x - 4.2, camp.z + 3.2, 2);

    // Dark cave high-tier crates
    addCrateAt(cave.x - 4.5, cave.z - 3.0, 3);
    addCrateAt(cave.x - 2.0, cave.z - 5.2, 3);
    addCrateAt(cave.x - 6.2, cave.z + 0.8, 3);

    // Old watchtower crates
    addCrateAt(tower.x + 4.2, tower.z + 3.4, 2);
    addCrateAt(tower.x - 3.8, tower.z + 4.0, 2);
    addCrateAt(tower.x + 3.5, tower.z - 3.2, 3);

    const tryPickLandPoint = (minR, maxR, clearance, maxSlope = 0.28) => {
      for (let attempt = 0; attempt < 45; attempt++) {
        const angle = rng() * Math.PI * 2;
        const dist = minR + Math.sqrt(rng()) * (maxR - minR);
        const x = Math.cos(angle) * dist;
        const z = Math.sin(angle) * dist;
        if (isWater(x, z)) continue;
        if (getTerrainHeight(x, z) < WATER_LEVEL + 0.32) continue;
        if (getTerrainSlope(x, z) > maxSlope) continue;
        let ok = true;
        for (const p of reserved) {
          const dx = x - p.x;
          const dz = z - p.z;
          const sep = clearance + p.r;
          if (dx * dx + dz * dz < sep * sep) {
            ok = false;
            break;
          }
        }
        if (ok) {
          reserved.push({ x, z, r: clearance });
          return { x, y: getTerrainHeight(x, z), z };
        }
      }
      return null;
    };

    // 4 extra wild forest crates hidden off trails
    for (let i = 0; i < 4; i++) {
      const pt = tryPickLandPoint(24, WORLD_RADIUS - 14, 2.0, 0.24);
      if (pt) addCrateAt(pt.x, pt.z, 2);
    }

    // 230 dense Pine Trees blanketing the hills, ridges, and lakeshore!
    for (let i = 0; i < 230; i++) {
      const minR = i < 32 ? 12.5 : 16;
      const pt = tryPickLandPoint(minR, WORLD_RADIUS - 4, 2.55, 0.33);
      if (!pt) continue;
      this.trees.push({
        id: this._id('tree'),
        kind: 'pine_tree',
        x: pt.x,
        y: pt.y,
        z: pt.z,
        yaw: rng() * Math.PI * 2,
        scale: 0.8 + rng() * 0.58,
        radius: 0.95,
        alive: true,
        hp: 100,
        maxHp: 100,
        regrowAt: 0,
      });
    }

    // 52 granite rock formations
    for (let i = 0; i < 52; i++) {
      const pt = tryPickLandPoint(11, WORLD_RADIUS - 6, 2.2, 0.36);
      if (!pt) continue;
      this.rocks.push({
        id: this._id('rock'),
        kind: 'rock',
        x: pt.x,
        y: pt.y,
        z: pt.z,
        yaw: rng() * Math.PI * 2,
        scale: 0.75 + rng() * 0.65,
        radius: 1.3,
        alive: true,
        hp: 100,
        maxHp: 100,
        regrowAt: 0,
      });
    }

    // 42 wild berry bushes
    for (let i = 0; i < 42; i++) {
      const pt = tryPickLandPoint(10, WORLD_RADIUS - 10, 1.8, 0.26);
      if (!pt) continue;
      this.bushes.push({
        id: this._id('bush'),
        kind: 'bush',
        x: pt.x,
        y: pt.y,
        z: pt.z,
        yaw: rng() * Math.PI * 2,
        scale: 0.85 + rng() * 0.38,
        radius: 0.85,
        alive: true,
        hp: 3,
        maxHp: 3,
        regrowAt: 0,
      });
    }

    // Guard the Dark Cave with 2 permanent daytime/nighttime cave stalkers!
    this._spawnEnemyAt('stalker', cave.x - 5.5, cave.z - 4.0, true);
    this._spawnEnemyAt('cannibal', cave.x - 1.5, cave.z - 6.5, true);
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

  /**
   * Computes walkable floor elevation at (x, z), supporting both natural terrain
   * AND walkable elevated Watchtower ramps & sniper decks!
   */
  getFloorHeight(x, z, currentY = -999) {
    let floorY = getTerrainHeight(x, z);

    for (const s of this.structures.values()) {
      if (s.type !== 'watchtower') continue;
      const dx = x - s.x;
      const dz = z - s.z;
      if (dx * dx + dz * dz > 52) continue;

      // Transform into watchtower local space (inverse rotation by s.yaw)
      const cosY = Math.cos(-s.yaw);
      const sinY = Math.sin(-s.yaw);
      const lx = dx * cosY - dz * sinY;
      const lz = dx * sinY + dz * cosY;

      const deckY = s.y + BUILD_RECIPES.watchtower.platformHeight;

      // Platform deck footprint (-2.0..2.0, -2.0..2.0)
      if (Math.abs(lx) <= 2.05 && Math.abs(lz) <= 2.05) {
        if (currentY >= deckY - 1.4 || currentY === -999) {
          floorY = Math.max(floorY, deckY);
        }
      }
      // Climbing ramp on +Z side (lz from 1.7 to 5.6, width |lx| <= 1.0)
      if (Math.abs(lx) <= 1.05 && lz >= 1.55 && lz <= 5.75) {
        const t = Math.max(0, Math.min(1, (5.6 - lz) / (5.6 - 1.75)));
        const rampY = s.y + t * BUILD_RECIPES.watchtower.platformHeight;
        if (currentY >= rampY - 1.4 || currentY === -999) {
          floorY = Math.max(floorY, rampY);
        }
      }
    }

    return floorY;
  }

  /* ==========================================================================
   * PLAYER LIFECYCLE & INPUT HANDLING
   * ========================================================================== */
  _spawnPointNearCamp(index = 0) {
    const angle = index * 1.15 + 2.35;
    const dist = 3.2 + (index % 3) * 1.0;
    const x = -2.0 + Math.cos(angle) * dist;
    const z = 8.2 + Math.sin(angle) * dist;
    const clamped = clampToWorld(x, z, 6);
    return {
      x: clamped.x,
      y: getTerrainHeight(clamped.x, clamped.z),
      z: clamped.z,
    };
  }

  addPlayer({ socketId, name = 'Überlebender', color = null }) {
    this.lastActivityAt = Date.now();
    const id = this._id('plr');
    const spawn = this._spawnPointNearCamp(this.players.size);

    const player = {
      id,
      socketId,
      name: sanitizePlayerName(name, 'Überlebender'),
      color: color || this._nextColor(),
      x: spawn.x,
      y: spawn.y,
      z: spawn.z,
      vx: 0,
      vy: 0,
      vz: 0,
      grounded: true,
      yaw: -0.32, // scenic view across campfire, crashed plane wreck & dense pine forest!
      pitch: -0.04,
      hp: 100,
      maxHp: 100,
      warmth: 94,
      hunger: 95,
      stamina: 100,
      weapon: 'axe', // 'axe' | 'spear' | 'bow' | 'torch'
      torchOn: this.phase === 'night' || this.phase === 'dusk',
      torchFuel: 100,
      blocking: false,
      blockStartedAt: 0,
      dodgeTimer: 0,
      dodgeCooldown: 0,
      dodgeDirX: 0,
      dodgeDirZ: 0,
      invulnTimer: 0,
      inventory: {
        wood: 6,
        stone: 3,
        berries: 3,
        arrows: 12,
      },
      status: 'alive',
      downedTimer: 0,
      reviveProgress: 0,
      isSprinting: false,
      inWater: false,
      sheltered: false,
      swingTimer: 0,
      hurtTimer: 0,
      actionCooldown: 0,
      kills: 0,
      treesChopped: 0,
      input: {
        moveX: 0,
        moveY: 0,
        sprint: false,
        blocking: false,
        interactHeld: false,
        attackHeld: false,
      },
      interactPrompt: null,
    };

    this.players.set(id, player);
    this._emitEvent({
      type: 'player_join',
      playerId: player.id,
      name: player.name,
      x: player.x,
      z: player.z,
    });
    return player;
  }

  removePlayerBySocket(socketId) {
    for (const [id, p] of this.players.entries()) {
      if (p.socketId === socketId) {
        this.players.delete(id);
        this._emitEvent({ type: 'player_leave', playerId: id, name: p.name });
        return p;
      }
    }
    return null;
  }

  setPlayerInput(playerId, input) {
    const p = this.players.get(playerId);
    if (!p) return;
    this.lastActivityAt = Date.now();
    if (typeof input.moveX === 'number') p.input.moveX = Math.max(-1, Math.min(1, input.moveX));
    if (typeof input.moveY === 'number') p.input.moveY = Math.max(-1, Math.min(1, input.moveY));
    if (typeof input.yaw === 'number' && Number.isFinite(input.yaw)) p.yaw = normalizeAngle(input.yaw);
    if (typeof input.pitch === 'number' && Number.isFinite(input.pitch)) {
      p.pitch = Math.max(-1.35, Math.min(1.35, input.pitch));
    }
    if (typeof input.sprint === 'boolean') p.input.sprint = input.sprint;
    if (typeof input.interactHeld === 'boolean') p.input.interactHeld = input.interactHeld;
    if (typeof input.attackHeld === 'boolean') p.input.attackHeld = input.attackHeld;

    if (typeof input.blocking === 'boolean') {
      const canBlock = Boolean(WEAPONS[p.weapon]?.canBlock) && p.status === 'alive';
      const nextBlock = input.blocking && canBlock;
      if (nextBlock && !p.blocking) {
        p.blockStartedAt = this.simTime;
      }
      p.blocking = nextBlock;
      p.input.blocking = nextBlock;
    }
  }

  setPlayerWeapon(playerId, weaponId) {
    const p = this.players.get(playerId);
    if (!p || !WEAPONS[weaponId]) return false;
    p.weapon = weaponId;
    if (weaponId === 'torch' && p.torchFuel > 2) {
      p.torchOn = true;
    }
    if (!WEAPONS[weaponId].canBlock) {
      p.blocking = false;
      p.input.blocking = false;
    }
    return true;
  }

  playerJump(playerId) {
    const p = this.players.get(playerId);
    if (!p || p.status !== 'alive' || !p.grounded || p.stamina < 8) return false;
    p.vy = 7.4;
    p.grounded = false;
    p.stamina = Math.max(0, p.stamina - 8);
    return true;
  }

  playerDodge(playerId) {
    const p = this.players.get(playerId);
    if (!p || p.status !== 'alive' || p.dodgeCooldown > 0 || p.stamina < 18) return false;

    const fwdX = -Math.sin(p.yaw);
    const fwdZ = -Math.cos(p.yaw);
    const rightX = Math.cos(p.yaw);
    const rightZ = -Math.sin(p.yaw);

    let dx = fwdX * p.input.moveY + rightX * p.input.moveX;
    let dz = fwdZ * p.input.moveY + rightZ * p.input.moveX;
    const mag = Math.hypot(dx, dz);
    if (mag < 0.1) {
      // Dodge backward if standing still
      dx = -fwdX;
      dz = -fwdZ;
    } else {
      dx /= mag;
      dz /= mag;
    }

    p.dodgeDirX = dx;
    p.dodgeDirZ = dz;
    p.dodgeTimer = 0.24;
    p.dodgeCooldown = 1.05;
    p.invulnTimer = 0.3;
    p.stamina = Math.max(0, p.stamina - 18);
    this._emitEvent({ type: 'dodge', playerId: p.id, x: p.x, z: p.z });
    return true;
  }

  togglePlayerTorch(playerId) {
    const p = this.players.get(playerId);
    if (!p || p.status !== 'alive') return { ok: false };
    if (!p.torchOn && p.torchFuel <= 2) {
      return { ok: false, reason: 'Fackel am Lagerfeuer neu entfachen' };
    }
    p.torchOn = !p.torchOn;
    this._emitEvent({ type: 'torch_toggle', playerId: p.id, on: p.torchOn, x: p.x, z: p.z });
    return { ok: true, torchOn: p.torchOn };
  }

  playerEat(playerId) {
    const p = this.players.get(playerId);
    if (!p || p.status !== 'alive') return { ok: false };
    if (p.inventory.berries <= 0) return { ok: false, reason: 'Keine Beeren im Inventar' };
    p.inventory.berries -= 1;
    p.hunger = Math.min(100, p.hunger + 34);
    p.hp = Math.min(p.maxHp, p.hp + 18);
    p.stamina = Math.min(100, p.stamina + 20);
    this._emitEvent({ type: 'eat', playerId: p.id, x: p.x, z: p.z });
    return { ok: true };
  }

  playerRespawnNow(playerId) {
    const p = this.players.get(playerId);
    if (!p) return false;
    const sp = this._spawnPointNearCamp(Math.floor(Math.random() * 6));
    p.x = sp.x;
    p.z = sp.z;
    p.y = sp.y;
    p.vy = 0;
    p.hp = 100;
    p.warmth = 85;
    p.hunger = Math.max(70, p.hunger);
    p.stamina = 100;
    p.status = 'alive';
    p.reviveProgress = 0;
    p.downedTimer = 0;
    this._emitEvent({ type: 'player_respawn', playerId: p.id, name: p.name, x: p.x, z: p.z });
    return true;
  }

  /* ==========================================================================
   * COMBAT: MELEE SWING, CRIT, BOW ARROW SHOOTING & INTERACTION
   * ========================================================================== */
  playerAttack(playerId) {
    const p = this.players.get(playerId);
    if (!p || p.status !== 'alive' || p.actionCooldown > 0) return false;
    if (p.weapon === 'bow') return false; // Bow uses shootArrow on release

    const wDef = WEAPONS[p.weapon] || WEAPONS.axe;
    if (p.stamina < wDef.staminaCost) return false;

    p.swingTimer = Math.min(0.36, wDef.cooldown * 0.85);
    p.actionCooldown = wDef.cooldown;
    p.stamina = Math.max(0, p.stamina - wDef.staminaCost);

    const fwdX = -Math.sin(p.yaw);
    const fwdZ = -Math.cos(p.yaw);

    // 1. Check enemy hits in weapon melee cone
    let hitEnemy = false;
    for (const e of Array.from(this.enemies.values())) {
      const dx = e.x - p.x;
      const dz = e.z - p.z;
      const d = Math.hypot(dx, dz);
      const dy = Math.abs((e.y + 1.0) - (p.y + 1.1));
      if (d > wDef.range || dy > 2.6) continue;
      const dot = (dx * fwdX + dz * fwdZ) / (d || 1);
      if (dot < 0.25 && d > 1.6) continue;

      hitEnemy = true;
      // Critical Hit if enemy is parry-staggered, player is jump-attacking, or backstabbing!
      const eFwdX = -Math.sin(e.yaw);
      const eFwdZ = -Math.cos(e.yaw);
      const behindDot = (dx * eFwdX + dz * eFwdZ) / (d || 1);
      const isCrit = e.parryVulnerableTimer > 0 || !p.grounded || behindDot > 0.45;
      const dmg = isCrit ? wDef.critDamage : wDef.damage;

      this._damageEnemy(e, dmg, p, {
        crit: isCrit,
        knockback: p.weapon === 'axe' ? 2.4 : 1.7,
        ignite: p.weapon === 'torch' || p.torchOn && isCrit,
        dirX: dx / (d || 1),
        dirZ: dz / (d || 1),
      });
    }
    if (hitEnemy) return true;

    // 2. Harvest trees or rocks directly in front
    const harvestPower = p.weapon === 'axe' ? 25 : p.weapon === 'spear' ? 12 : 8;
    const hitTree = this._findBestTargetInCone(p, this.trees, 3.8);
    if (hitTree) {
      hitTree.hp -= harvestPower;
      this.dirtyResourceIds.add(hitTree.id);
      this._emitEvent({ type: 'wood_chop', playerId: p.id, targetId: hitTree.id, x: hitTree.x, z: hitTree.z });
      if (hitTree.hp <= 0) {
        hitTree.alive = false;
        hitTree.regrowAt = this.simTime + 180;
        p.inventory.wood += 4;
        p.treesChopped += 1;
        this._emitEvent({
          type: 'tree_fall',
          playerId: p.id,
          targetId: hitTree.id,
          x: hitTree.x,
          z: hitTree.z,
          dirX: fwdX,
          dirZ: fwdZ,
        });
      }
      return true;
    }

    const hitRock = this._findBestTargetInCone(p, this.rocks, 3.6);
    if (hitRock) {
      hitRock.hp -= harvestPower;
      this.dirtyResourceIds.add(hitRock.id);
      this._emitEvent({ type: 'stone_mine', playerId: p.id, targetId: hitRock.id, x: hitRock.x, z: hitRock.z });
      if (hitRock.hp <= 0) {
        hitRock.alive = false;
        hitRock.regrowAt = this.simTime + 190;
        p.inventory.stone += 3;
      }
      return true;
    }

    this._emitEvent({ type: 'axe_swing', playerId: p.id, weapon: p.weapon, x: p.x, z: p.z });
    return true;
  }

  playerShootArrow(playerId, { charge = 1, yaw, pitch } = {}) {
    const p = this.players.get(playerId);
    if (!p || p.status !== 'alive' || p.weapon !== 'bow') return { ok: false };
    if (p.inventory.arrows <= 0) return { ok: false, reason: 'Keine Pfeile! Crafte neue im Baumenü [B]' };
    if (p.actionCooldown > 0) return { ok: false };

    const c = Math.max(0.2, Math.min(1, Number(charge) || 0.5));
    const shotYaw = typeof yaw === 'number' ? normalizeAngle(yaw) : p.yaw;
    const shotPitch = typeof pitch === 'number' ? Math.max(-1.3, Math.min(1.3, pitch)) : p.pitch;

    p.inventory.arrows -= 1;
    p.actionCooldown = 0.42;
    p.stamina = Math.max(0, p.stamina - WEAPONS.bow.staminaCost);

    const cosP = Math.cos(shotPitch);
    const dirX = -Math.sin(shotYaw) * cosP;
    const dirY = Math.sin(shotPitch);
    const dirZ = -Math.cos(shotYaw) * cosP;

    const speed = WEAPONS.bow.speed * (0.55 + 0.45 * c);
    const damage = Math.round(WEAPONS.bow.minDamage + (WEAPONS.bow.maxDamage - WEAPONS.bow.minDamage) * c);

    const id = this._id('arr');
    this.projectiles.set(id, {
      id,
      ownerId: p.id,
      x: p.x + dirX * 0.7,
      y: p.y + 1.56 + dirY * 0.5,
      z: p.z + dirZ * 0.7,
      vx: dirX * speed,
      vy: dirY * speed,
      vz: dirZ * speed,
      damage,
      charge: c,
      life: 2.6,
    });

    this._emitEvent({ type: 'bow_release', playerId: p.id, x: p.x, z: p.z });
    return { ok: true, arrowId: id };
  }

  playerInteract(playerId) {
    const p = this.players.get(playerId);
    if (!p || p.status !== 'alive') return { ok: false };
    this._computeInteractPrompt(p);
    const prompt = p.interactPrompt;
    if (!prompt) return { ok: false };

    if (prompt.type === 'gate') {
      const gate = this.structures.get(prompt.targetId);
      if (!gate) return { ok: false };
      gate.isOpen = !gate.isOpen;
      this._emitEvent({
        type: 'gate_toggle',
        playerId: p.id,
        structureId: gate.id,
        isOpen: gate.isOpen,
        x: gate.x,
        z: gate.z,
      });
      return { ok: true, isOpen: gate.isOpen };
    }

    if (prompt.type === 'loot') {
      const crate = this.crates.find((c) => c.id === prompt.targetId && c.alive);
      if (!crate) return { ok: false };
      crate.alive = false;
      crate.hp = 0;
      this.dirtyResourceIds.add(crate.id);

      const tier = crate.tier || 1;
      const wood = 3 + tier * 2;
      const stone = 2 + tier;
      const berries = 2 + tier;
      const arrows = 4 + tier * 2;
      p.inventory.wood += wood;
      p.inventory.stone += stone;
      p.inventory.berries += berries;
      p.inventory.arrows += arrows;

      this._emitEvent({
        type: 'crate_loot',
        playerId: p.id,
        targetId: crate.id,
        lootText: `+${wood} Holz, +${stone} Stein, +${berries} Beeren, +${arrows} Pfeile`,
        x: crate.x,
        z: crate.z,
      });
      return { ok: true };
    }

    if (prompt.type === 'forage') {
      const bush = this.bushes.find((b) => b.id === prompt.targetId && b.alive);
      if (!bush) return { ok: false };
      bush.hp -= 1;
      p.inventory.berries += 2;
      this.dirtyResourceIds.add(bush.id);
      if (bush.hp <= 0) {
        bush.alive = false;
        bush.regrowAt = this.simTime + 120;
      }
      this._emitEvent({ type: 'forage', playerId: p.id, targetId: bush.id, x: bush.x, z: bush.z });
      return { ok: true };
    }

    if (prompt.type === 'revive') {
      this._performReviveTick(p, 0.35);
      return { ok: true };
    }

    return { ok: false };
  }

  /* ==========================================================================
   * 3D GHOST PLACEMENT BUILDING & CRAFTING
   * ========================================================================== */
  playerBuild(playerId, { type, x, z, yaw } = {}) {
    const p = this.players.get(playerId);
    const recipe = BUILD_RECIPES[type];
    if (!p || p.status !== 'alive' || !recipe) {
      return { ok: false, reason: 'Unbekannter Bauplan' };
    }
    this.lastActivityAt = Date.now();
    if (p.inventory.wood < recipe.cost.wood || p.inventory.stone < recipe.cost.stone) {
      return {
        ok: false,
        reason: `Benötigt ${recipe.cost.wood} Holz, ${recipe.cost.stone} Stein`,
      };
    }

    let px = typeof x === 'number' && Number.isFinite(x) ? x : p.x - Math.sin(p.yaw) * recipe.placeDistance;
    let pz = typeof z === 'number' && Number.isFinite(z) ? z : p.z - Math.cos(p.yaw) * recipe.placeDistance;
    const pyaw = typeof yaw === 'number' && Number.isFinite(yaw) ? normalizeAngle(yaw) : p.yaw;

    if (Math.hypot(px - p.x, pz - p.z) > 13.5) {
      return { ok: false, reason: 'Zu weit entfernt zum Bauen' };
    }

    const clamped = clampToWorld(px, pz, 5);
    px = clamped.x;
    pz = clamped.z;

    if (isWater(px, pz)) {
      return { ok: false, reason: 'Kann nicht im Wasser gebaut werden' };
    }
    if (getTerrainSlope(px, pz) > 0.38) {
      return { ok: false, reason: 'Gelände zu steil' };
    }

    for (const lm of this.landmarkProps) {
      if (Math.hypot(px - lm.x, pz - lm.z) < lm.radius + recipe.radius * 0.7) {
        return { ok: false, reason: 'Zu nah an einem Ortsobjekt' };
      }
    }

    for (const s of this.structures.values()) {
      const bothWalls =
        (recipe.snappable && BUILD_RECIPES[s.type]?.snappable) ||
        type === 'spike_trap' ||
        s.type === 'spike_trap';
      const minSep = bothWalls ? (s.radius + recipe.radius) * 0.62 : s.radius + recipe.radius + 0.25;
      if (Math.hypot(px - s.x, pz - s.z) < minSep) {
        return { ok: false, reason: 'Überschneidet sich mit anderem Bauwerk' };
      }
    }

    p.inventory.wood -= recipe.cost.wood;
    p.inventory.stone -= recipe.cost.stone;

    const strId = this._id('str');
    const structure = {
      id: strId,
      type,
      x: px,
      y: getTerrainHeight(px, pz),
      z: pz,
      yaw: pyaw,
      hp: recipe.maxHp,
      maxHp: recipe.maxHp,
      radius: recipe.radius,
      isOpen: false,
      ownerName: p.name,
    };
    this.structures.set(strId, structure);

    this._emitEvent({
      type: 'build',
      playerId: p.id,
      structureId: strId,
      structureType: type,
      name: recipe.name,
      x: px,
      z: pz,
    });
    return { ok: true, structure };
  }

  playerCraft(playerId, recipeId) {
    const p = this.players.get(playerId);
    const recipe = CRAFT_RECIPES[recipeId];
    if (!p || p.status !== 'alive' || !recipe) return { ok: false, reason: 'Unbekanntes Rezept' };
    if (p.inventory.wood < recipe.cost.wood || p.inventory.stone < recipe.cost.stone) {
      return { ok: false, reason: `Benötigt ${recipe.cost.wood} Holz, ${recipe.cost.stone} Stein` };
    }
    p.inventory.wood -= recipe.cost.wood;
    p.inventory.stone -= recipe.cost.stone;
    if (recipe.yieldArrows) {
      p.inventory.arrows += recipe.yieldArrows;
    }
    this._emitEvent({ type: 'craft', playerId: p.id, name: recipe.name, x: p.x, z: p.z });
    return { ok: true, arrows: p.inventory.arrows };
  }

  /* ==========================================================================
   * HOST CONTROLS (PHASE / BLOOD MOON / WEATHER TESTING)
   * ========================================================================== */
  setDayPhase(targetPhase) {
    if (targetPhase === 'bloodmoon') {
      if (this.dayNumber < 3 || this.dayNumber % 3 !== 0) {
        this.dayNumber = Math.max(3, Math.ceil(this.dayNumber / 3) * 3);
      }
      this.dayTime = 0.63;
      const prev = this.phase;
      this.phase = 'night';
      this.bloodMoon = true;
      this._onPhaseChanged(prev, 'night', true);
      return true;
    }
    const targets = { day: 0.16, dusk: 0.51, night: 0.64, dawn: 0.91 };
    if (!(targetPhase in targets)) return false;
    const prev = this.phase;
    this.dayTime = targets[targetPhase];
    this.phase = getDayPhase(this.dayTime);
    this.bloodMoon = this.phase === 'night' && isBloodMoonNight(this.dayNumber);
    this._onPhaseChanged(prev, this.phase, this.bloodMoon);
    return true;
  }

  setWeather(nextWeather) {
    if (!['clear', 'fog', 'rain', 'storm'].includes(nextWeather)) return false;
    this.weather = nextWeather;
    this._weatherChangeAt = this.simTime + 110;
    if (nextWeather === 'storm') {
      this._nextLightningAt = this.simTime + 3.5;
    }
    this._emitEvent({ type: 'weather_change', weather: this.weather });
    return true;
  }

  _onPhaseChanged(prevPhase, nextPhase, bloodMoonNow = false) {
    this._emitEvent({
      type: 'phase_change',
      from: prevPhase,
      phase: nextPhase,
      dayNumber: this.dayNumber,
      bloodMoon: bloodMoonNow,
    });
    if (nextPhase === 'night' && this.players.size > 0) {
      const first = this.players.values().next().value;
      this._emitEvent({
        type: bloodMoonNow ? 'bloodmoon_horn' : 'enemy_howl',
        x: first.x + 28,
        z: first.z - 22,
      });
    }
    if (nextPhase === 'dawn') {
      // Dawn survival reward
      for (const p of this.players.values()) {
        if (p.status === 'alive') {
          p.hp = Math.min(p.maxHp, p.hp + 20);
          p.stamina = 100;
        }
      }
    }
  }

  /* ==========================================================================
   * MAIN AUTHORITATIVE SIMULATION TICK (20 Hz)
   * ========================================================================== */
  step(dt) {
    this.simTime += dt;

    // 1. Day/Night Cycle & Blood Moon Detection
    const prevTime = this.dayTime;
    this.dayTime = (this.dayTime + dt / DAY_CYCLE_SECONDS) % 1;
    if (this.dayTime < prevTime) {
      this.dayNumber += 1;
    }
    const nextPhase = getDayPhase(this.dayTime);
    if (nextPhase !== this.phase) {
      const prev = this.phase;
      this.phase = nextPhase;
      this.bloodMoon = this.phase === 'night' && isBloodMoonNight(this.dayNumber);
      this._onPhaseChanged(prev, nextPhase, this.bloodMoon);
    }

    // 2. Dynamic Weather Progression & Lightning Strikes
    this._stepWeather();

    // 3. Regrow depleted resources
    this._stepResourceRegrowth();

    // 4. Step Players
    for (const p of this.players.values()) {
      this._stepPlayer(p, dt);
    }

    // 5. Step Arrow Projectiles
    this._stepProjectiles(dt);

    // 6. Step Monsters (Stalkers, Cannibals, Brutes)
    this._stepEnemies(dt);
  }

  _stepWeather() {
    if (this.simTime >= this._weatherChangeAt) {
      this._weatherChangeAt = this.simTime + 75 + Math.random() * 55;
      const r = Math.random();
      let next = 'clear';
      if (this.phase === 'night' || this.phase === 'dusk') {
        next = r < 0.28 ? 'clear' : r < 0.56 ? 'fog' : r < 0.80 ? 'rain' : 'storm';
      } else {
        next = r < 0.50 ? 'clear' : r < 0.72 ? 'fog' : r < 0.89 ? 'rain' : 'storm';
      }
      if (next !== this.weather) {
        this.weather = next;
        this._emitEvent({ type: 'weather_change', weather: this.weather });
      }
    }

    if (this.weather === 'storm' && this.simTime >= this._nextLightningAt) {
      this._nextLightningAt = this.simTime + 7 + Math.random() * 11;
      this._emitEvent({
        type: 'lightning',
        intensity: 0.7 + Math.random() * 0.4,
      });
    }
  }

  _stepResourceRegrowth() {
    const check = (list, fullHp) => {
      for (const item of list) {
        if (!item.alive && item.regrowAt > 0 && this.simTime >= item.regrowAt) {
          item.alive = true;
          item.hp = fullHp;
          item.regrowAt = 0;
          this.dirtyResourceIds.add(item.id);
        }
      }
    };
    check(this.trees, 100);
    check(this.rocks, 100);
    check(this.bushes, 3);
  }

  _stepPlayer(p, dt) {
    if (p.swingTimer > 0) p.swingTimer = Math.max(0, p.swingTimer - dt);
    if (p.hurtTimer > 0) p.hurtTimer = Math.max(0, p.hurtTimer - dt);
    if (p.actionCooldown > 0) p.actionCooldown = Math.max(0, p.actionCooldown - dt);
    if (p.dodgeTimer > 0) p.dodgeTimer = Math.max(0, p.dodgeTimer - dt);
    if (p.dodgeCooldown > 0) p.dodgeCooldown = Math.max(0, p.dodgeCooldown - dt);
    if (p.invulnTimer > 0) p.invulnTimer = Math.max(0, p.invulnTimer - dt);

    // Downed State
    if (p.status === 'downed') {
      p.blocking = false;
      p.isSprinting = false;
      p.torchOn = false;
      p.downedTimer -= dt;
      p.reviveProgress = Math.max(0, p.reviveProgress - dt * 0.06);
      if (p.downedTimer <= 0) {
        this.playerRespawnNow(p.id);
      }
      return;
    }

    // Horizontal Movement + Dodge Dash + Water Wading
    const depth = getWaterDepth(p.x, p.z);
    p.inWater = depth > 0.18;

    let vx = 0;
    let vz = 0;

    if (p.dodgeTimer > 0) {
      vx = p.dodgeDirX * 13.8;
      vz = p.dodgeDirZ * 13.8;
      p.isSprinting = false;
    } else {
      const moveMag = Math.min(1, Math.hypot(p.input.moveX, p.input.moveY));
      const wantsSprint = p.input.sprint && !p.blocking && moveMag > 0.4 && p.stamina > 6;
      p.isSprinting = wantsSprint;

      if (wantsSprint) {
        p.stamina = Math.max(0, p.stamina - 17 * dt);
      } else {
        const regen = p.blocking ? 6 : moveMag > 0.1 ? 13 : 21;
        p.stamina = Math.min(100, p.stamina + regen * dt);
      }

      if (moveMag > 0.04) {
        const fwdX = -Math.sin(p.yaw);
        const fwdZ = -Math.cos(p.yaw);
        const rightX = Math.cos(p.yaw);
        const rightZ = -Math.sin(p.yaw);
        const nx = p.input.moveX / (moveMag > 1 ? moveMag : 1);
        const ny = p.input.moveY / (moveMag > 1 ? moveMag : 1);
        let speed = wantsSprint ? 9.2 : 5.6;
        if (p.blocking) speed *= 0.6;
        if (p.inWater) speed *= 0.72;
        vx = (fwdX * ny + rightX * nx) * speed;
        vz = (fwdZ * ny + rightZ * nx) * speed;
      }
    }

    this._movePlayerWithCollisions(p, vx, vz, dt);

    // Warmth, Shelter, Campfires, Weather Chill & Hunger Vitals
    let nearCampfire = false;
    let nearCabin = false;
    for (const s of this.structures.values()) {
      const d = Math.hypot(p.x - s.x, p.z - s.z);
      if (s.type === 'campfire' && d <= BUILD_RECIPES.campfire.warmthRadius) nearCampfire = true;
      else if (s.type === 'torch_stand' && d <= BUILD_RECIPES.torch_stand.warmthRadius) nearCampfire = true;
      else if (s.type === 'cabin' && d <= BUILD_RECIPES.cabin.warmthRadius) nearCabin = true;
    }
    p.sheltered = nearCabin;

    if (p.torchOn) {
      if (nearCampfire) p.torchFuel = Math.min(100, p.torchFuel + 15 * dt);
      else {
        p.torchFuel = Math.max(0, p.torchFuel - 0.5 * dt);
        if (p.torchFuel <= 0) {
          p.torchOn = false;
          this._emitEvent({ type: 'torch_toggle', playerId: p.id, on: false, x: p.x, z: p.z });
        }
      }
    } else if (nearCampfire) {
      p.torchFuel = Math.min(100, p.torchFuel + 16 * dt);
    }

    let warmthRate =
      this.phase === 'day' ? 1.8 : this.phase === 'dusk' ? -1.1 : this.phase === 'night' ? -3.6 : -1.5;
    if ((this.weather === 'rain' || this.weather === 'storm') && !nearCabin) {
      warmthRate -= this.weather === 'storm' ? 2.4 : 1.5;
    }
    if (p.inWater) warmthRate -= 2.0;
    if (nearCampfire) warmthRate += 16.0;
    if (nearCabin) warmthRate += 12.0;
    if (p.torchOn) warmthRate += 2.6;
    p.warmth = Math.max(0, Math.min(100, p.warmth + warmthRate * dt));

    const hungerDrain = p.isSprinting ? 0.72 : 0.4;
    p.hunger = Math.max(0, p.hunger - hungerDrain * dt);

    let hpDelta = 0;
    if (p.warmth <= 0) hpDelta -= 3.2;
    if (p.hunger <= 0) hpDelta -= 2.2;
    if (hpDelta === 0 && p.hunger > 55 && p.warmth > 45) {
      hpDelta += nearCabin || nearCampfire ? 2.8 : 0.7;
    }
    if (hpDelta !== 0) {
      p.hp = Math.max(0, Math.min(p.maxHp, p.hp + hpDelta * dt));
      if (p.hp <= 0) {
        this._downPlayer(p, 'Unterkühlung oder Erschöpfung');
        return;
      }
    }

    // Recompute [E] Interact Prompt & Continuous Actions
    this._computeInteractPrompt(p);

    if (p.input.interactHeld && p.interactPrompt?.type === 'revive') {
      this._performReviveTick(p, dt);
    }

    if (p.input.attackHeld && p.weapon !== 'bow' && p.actionCooldown <= 0) {
      this.playerAttack(p.id);
    }
  }

  _movePlayerWithCollisions(p, vx, vz, dt) {
    let nx = p.x + vx * dt;
    let nz = p.z + vz * dt;
    const entityRadius = 0.55;

    // Prevent wading into overly deep center lake (>1.05m deep)
    if (getWaterDepth(nx, nz) > 1.05) {
      nx = p.x;
      nz = p.z;
    }

    // Collide with landmarks
    for (const lm of this.landmarkProps) {
      const dx = nx - lm.x;
      const dz = nz - lm.z;
      const minD = lm.radius + entityRadius;
      const d = Math.hypot(dx, dz);
      if (d < minD && d > 0.001) {
        nx = lm.x + (dx / d) * minD;
        nz = lm.z + (dz / d) * minD;
      }
    }

    // Collide with trees & rocks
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
      const minD = rock.radius * 0.78 + entityRadius;
      const d = Math.hypot(dx, dz);
      if (d < minD && d > 0.001) {
        nx = rock.x + (dx / d) * minD;
        nz = rock.z + (dz / d) * minD;
      }
    }

    // Collide with solid structures (skip cabins, spike_traps, watchtowers, open gates!)
    for (const s of this.structures.values()) {
      if (s.type === 'cabin' || s.type === 'spike_trap' || s.type === 'watchtower') continue;
      if (s.type === 'gate' && s.isOpen) continue;
      const dx = nx - s.x;
      const dz = nz - s.z;
      const minD = s.radius * 0.78 + entityRadius;
      const d = Math.hypot(dx, dz);
      if (d < minD && d > 0.001) {
        nx = s.x + (dx / d) * minD;
        nz = s.z + (dz / d) * minD;
      }
    }

    const clamped = clampToWorld(nx, nz, 3.0);
    p.vx = (clamped.x - p.x) / Math.max(dt, 0.001);
    p.vz = (clamped.z - p.z) / Math.max(dt, 0.001);
    p.x = clamped.x;
    p.z = clamped.z;

    // Vertical gravity + walkable Watchtower deck/ramp elevation
    const floorY = this.getFloorHeight(p.x, p.z, p.y);
    if (!p.grounded || p.y > floorY + 0.08) {
      p.vy -= 21.5 * dt;
      p.y += p.vy * dt;
      if (p.y <= floorY) {
        p.y = floorY;
        p.vy = 0;
        p.grounded = true;
      } else {
        p.grounded = false;
      }
    } else {
      p.y = floorY;
      p.vy = 0;
      p.grounded = true;
    }
  }

  _findBestTargetInCone(p, list, maxDist) {
    const fwdX = -Math.sin(p.yaw);
    const fwdZ = -Math.cos(p.yaw);
    let winner = null;
    let bestScore = Infinity;
    for (const item of list) {
      if (!item.alive) continue;
      const dx = item.x - p.x;
      const dz = item.z - p.z;
      const d = Math.hypot(dx, dz);
      if (d > maxDist) continue;
      const dot = (dx * fwdX + dz * fwdZ) / (d || 1);
      if (dot < 0.25 && d > 1.6) continue;
      const score = d - dot * 1.3;
      if (score < bestScore) {
        bestScore = score;
        winner = item;
      }
    }
    return winner;
  }

  _computeInteractPrompt(p) {
    // 1. Downed teammate revive
    for (const ally of this.players.values()) {
      if (ally.id === p.id || ally.status !== 'downed') continue;
      if (Math.hypot(ally.x - p.x, ally.z - p.z) < 3.6) {
        p.interactPrompt = {
          type: 'revive',
          targetId: ally.id,
          label: `[E] gedrückt halten — ${ally.name} wiederbeleben`,
          progress: ally.reviveProgress,
        };
        return;
      }
    }

    // 2. Supply crate
    const crate = this._findBestTargetInCone(p, this.crates, 3.4);
    if (crate) {
      p.interactPrompt = {
        type: 'loot',
        targetId: crate.id,
        label: '[E] Frachtkiste plündern',
        progress: 0,
      };
      return;
    }

    // 3. Palisade Gate open/close
    let bestGate = null;
    let bestGateD = 3.6;
    for (const s of this.structures.values()) {
      if (s.type !== 'gate') continue;
      const d = Math.hypot(s.x - p.x, s.z - p.z);
      if (d < bestGateD) {
        bestGateD = d;
        bestGate = s;
      }
    }
    if (bestGate) {
      p.interactPrompt = {
        type: 'gate',
        targetId: bestGate.id,
        label: bestGate.isOpen ? '[E] Palisadentor schließen' : '[E] Palisadentor öffnen',
        progress: 0,
      };
      return;
    }

    // 4. Berry bush
    const bush = this._findBestTargetInCone(p, this.bushes, 3.2);
    if (bush) {
      p.interactPrompt = {
        type: 'forage',
        targetId: bush.id,
        label: '[E] Beeren sammeln',
        progress: 0,
      };
      return;
    }

    p.interactPrompt = null;
  }

  _performReviveTick(healer, dt) {
    const ally = this.players.get(healer.interactPrompt?.targetId);
    if (!ally || ally.status !== 'downed') return;
    if (Math.hypot(ally.x - healer.x, ally.z - healer.z) > 4.0) return;

    ally.reviveProgress = Math.min(1, ally.reviveProgress + dt * 0.45);
    healer.interactPrompt.progress = ally.reviveProgress;

    if (ally.reviveProgress >= 1) {
      ally.status = 'alive';
      ally.hp = 65;
      ally.warmth = Math.max(60, ally.warmth);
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
  }

  /* ==========================================================================
   * 3D ARROW PROJECTILE SIMULATION
   * ========================================================================== */
  _stepProjectiles(dt) {
    for (const [id, proj] of Array.from(this.projectiles.entries())) {
      proj.life -= dt;
      proj.vy -= 14.5 * dt;
      const nx = proj.x + proj.vx * dt;
      const ny = proj.y + proj.vy * dt;
      const nz = proj.z + proj.vz * dt;

      let hit = false;

      // Test enemy hits
      for (const e of Array.from(this.enemies.values())) {
        const typeDef = ENEMY_TYPES[e.variant] || ENEMY_TYPES.cannibal;
        const bodyR = 0.85 * typeDef.scale;
        const bodyH = 2.0 * typeDef.scale;
        const dx = nx - e.x;
        const dz = nz - e.z;
        if (dx * dx + dz * dz <= bodyR * bodyR && ny >= e.y && ny <= e.y + bodyH) {
          const isHeadshot = ny >= e.y + bodyH * 0.66;
          const dmg = isHeadshot ? Math.round(proj.damage * WEAPONS.bow.critMultiplier) : proj.damage;
          const shooter = this.players.get(proj.ownerId);
          this._damageEnemy(e, dmg, shooter, {
            crit: isHeadshot,
            knockback: 1.4,
            ignite: false,
            dirX: proj.vx / (Math.hypot(proj.vx, proj.vz) || 1),
            dirZ: proj.vz / (Math.hypot(proj.vx, proj.vz) || 1),
            viaArrow: true,
          });
          hit = true;
          break;
        }
      }

      // Ground collision
      if (!hit && ny <= getTerrainHeight(nx, nz)) {
        hit = true;
      }

      if (hit || proj.life <= 0) {
        this.projectiles.delete(id);
      } else {
        proj.x = nx;
        proj.y = ny;
        proj.z = nz;
      }
    }
  }

  _damageEnemy(e, damage, attacker, opts = {}) {
    e.hp -= damage;
    e.hurtTimer = 0.3;
    e.staggerTimer = Math.max(e.staggerTimer, opts.crit ? 0.55 : 0.25);
    if (opts.ignite) {
      e.burnTimer = 4.2;
    }

    // Knockback (Brutes resist knockback unless crit!)
    const kbMult = e.variant === 'brute' ? (opts.crit ? 0.55 : 0.18) : 1.0;
    const kb = (opts.knockback || 1.6) * kbMult;
    const clamped = clampToWorld(e.x + (opts.dirX || 0) * kb, e.z + (opts.dirZ || 0) * kb, 4);
    if (!isWater(clamped.x, clamped.z)) {
      e.x = clamped.x;
      e.z = clamped.z;
      e.y = getTerrainHeight(e.x, e.z);
    }

    if (e.hp <= 0) {
      this.enemies.delete(e.id);
      if (attacker) {
        attacker.kills += 1;
        // Brutes drop bonus arrows & supplies
        if (e.variant === 'brute') {
          attacker.inventory.arrows += 6;
          attacker.inventory.wood += 4;
        } else if (opts.viaArrow && Math.random() < 0.5) {
          attacker.inventory.arrows += 1;
        }
      }
      this._emitEvent({
        type: 'enemy_killed',
        playerId: attacker?.id || null,
        enemyId: e.id,
        variant: e.variant,
        crit: Boolean(opts.crit),
        damage,
        x: e.x,
        z: e.z,
      });
    } else {
      this._emitEvent({
        type: opts.viaArrow ? 'arrow_hit' : 'combat_hit',
        playerId: attacker?.id || null,
        enemyId: e.id,
        variant: e.variant,
        crit: Boolean(opts.crit),
        damage,
        x: e.x,
        z: e.z,
      });
    }
  }

  _downPlayer(p, cause) {
    if (p.status === 'downed') return;
    p.status = 'downed';
    p.hp = 0;
    p.blocking = false;
    p.downedTimer = this.players.size <= 1 ? 6 : 38;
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
   * TACTICAL MONSTER AI (STALKER, CANNIBAL, BRUTE, PACK FLANKING & BLOOD MOON)
   * ========================================================================== */
  _spawnEnemyAt(variant, x, z, isCaveGuard = false) {
    const def = ENEMY_TYPES[variant] || ENEMY_TYPES.cannibal;
    const id = this._id('mon');
    const dayScale = 1 + Math.min(0.85, (this.dayNumber - 1) * 0.14) + (this.bloodMoon ? 0.25 : 0);
    const maxHp = Math.round(def.hp * dayScale);
    const clamped = clampToWorld(x, z, 5);

    const enemy = {
      id,
      variant,
      name: def.name,
      x: clamped.x,
      y: getTerrainHeight(clamped.x, clamped.z),
      z: clamped.z,
      yaw: 0,
      hp: maxHp,
      maxHp,
      scale: def.scale,
      state: 'stalking', // 'stalking' | 'chasing' | 'windup' | 'attacking' | 'fleeing'
      windupTimer: 0,
      windupTargetId: null,
      hurtTimer: 0,
      staggerTimer: 0,
      parryVulnerableTimer: 0,
      slowTimer: 0,
      burnTimer: 0,
      attackCooldown: 0.7,
      howlCooldown: 4 + Math.random() * 10,
      flankAngle: (Math.random() < 0.5 ? 1 : -1) * (0.45 + Math.random() * 0.65),
      isCaveGuard,
      homeX: clamped.x,
      homeZ: clamped.z,
    };
    this.enemies.set(id, enemy);
    return enemy;
  }

  _spawnNightEnemyNear(alivePlayers) {
    const anchor = alivePlayers[Math.floor(Math.random() * alivePlayers.length)];
    let px = anchor.x;
    let pz = anchor.z;
    for (let attempt = 0; attempt < 20; attempt++) {
      const a = Math.random() * Math.PI * 2;
      const dist = 28 + Math.random() * 22;
      const tx = anchor.x + Math.cos(a) * dist;
      const tz = anchor.z + Math.sin(a) * dist;
      const cl = clampToWorld(tx, tz, 6);
      if (!isWater(cl.x, cl.z)) {
        px = cl.x;
        pz = cl.z;
        break;
      }
    }

    // Choose monster variant based on night number & Blood Moon!
    const brutesAlive = Array.from(this.enemies.values()).filter((e) => e.variant === 'brute').length;
    const maxBrutes = this.bloodMoon ? 3 : this.dayNumber >= 2 ? 1 + Math.floor(this.dayNumber / 3) : 0;
    const r = Math.random();

    let variant = 'cannibal';
    if (brutesAlive < maxBrutes && (this.bloodMoon ? r < 0.34 : r < 0.22)) {
      variant = 'brute';
    } else if (r < 0.48) {
      variant = 'stalker';
    }

    const spawned = this._spawnEnemyAt(variant, px, pz, false);
    if (variant === 'brute') {
      this._emitEvent({ type: 'brute_roar', enemyId: spawned.id, x: px, z: pz });
    }
    return spawned;
  }

  _stepEnemies(dt) {
    const alivePlayers = Array.from(this.players.values()).filter((p) => p.status === 'alive');
    const nightEnemies = Array.from(this.enemies.values()).filter((e) => !e.isCaveGuard);

    let targetCount = 0;
    if (alivePlayers.length > 0) {
      if (this.phase === 'dusk') {
        targetCount = Math.min(5, 2 + alivePlayers.length);
      } else if (this.phase === 'night') {
        const base = 5 + this.dayNumber * 2 + alivePlayers.length * 2;
        targetCount = Math.min(this.bloodMoon ? 16 : 12, this.bloodMoon ? base + 4 : base);
      }
    }

    this._enemySpawnTimer -= dt;
    if (nightEnemies.length < targetCount && this._enemySpawnTimer <= 0 && alivePlayers.length > 0) {
      this._spawnNightEnemyNear(alivePlayers);
      this._enemySpawnTimer = this.bloodMoon ? 2.6 : this.phase === 'night' ? 3.8 : 7.5;
    }

    for (const [eid, e] of Array.from(this.enemies.entries())) {
      const def = ENEMY_TYPES[e.variant] || ENEMY_TYPES.cannibal;

      if (e.hurtTimer > 0) e.hurtTimer = Math.max(0, e.hurtTimer - dt);
      if (e.attackCooldown > 0) e.attackCooldown = Math.max(0, e.attackCooldown - dt);
      if (e.howlCooldown > 0) e.howlCooldown = Math.max(0, e.howlCooldown - dt);
      if (e.parryVulnerableTimer > 0) e.parryVulnerableTimer = Math.max(0, e.parryVulnerableTimer - dt);
      if (e.slowTimer > 0) e.slowTimer = Math.max(0, e.slowTimer - dt);

      // Fire burn DoT from torch hits
      if (e.burnTimer > 0) {
        e.burnTimer = Math.max(0, e.burnTimer - dt);
        e.hp -= 8 * dt;
        if (e.hp <= 0) {
          this.enemies.delete(eid);
          this._emitEvent({ type: 'enemy_killed', enemyId: eid, variant: e.variant, x: e.x, z: e.z });
          continue;
        }
      }

      if (e.staggerTimer > 0) {
        e.staggerTimer = Math.max(0, e.staggerTimer - dt);
        e.windupTimer = 0;
        continue;
      }

      // Check Spike Traps underfoot!
      for (const s of Array.from(this.structures.values())) {
        if (s.type !== 'spike_trap') continue;
        if (Math.hypot(e.x - s.x, e.z - s.z) < s.radius + 0.45 && e.slowTimer <= 0.2) {
          e.slowTimer = 2.6;
          e.staggerTimer = 0.45;
          e.hp -= BUILD_RECIPES.spike_trap.trapDamage;
          s.hp -= 28;
          this._emitEvent({ type: 'trap_snap', enemyId: e.id, x: s.x, z: s.z });
          if (s.hp <= 0) {
            this.structures.delete(s.id);
            this._emitEvent({ type: 'structure_destroyed', structureId: s.id, structureType: s.type, x: s.x, z: s.z });
          }
          break;
        }
      }
      if (e.hp <= 0) {
        this.enemies.delete(eid);
        this._emitEvent({ type: 'enemy_killed', enemyId: eid, variant: e.variant, x: e.x, z: e.z });
        continue;
      }

      // Non-cave monsters flee at dawn/daylight
      if (!e.isCaveGuard && (this.phase === 'day' || this.phase === 'dawn' || alivePlayers.length === 0)) {
        const fleeAngle = Math.atan2(e.x, e.z);
        const fx = Math.sin(fleeAngle) * 8.0;
        const fz = Math.cos(fleeAngle) * 8.0;
        e.yaw = Math.atan2(-fx, -fz);
        e.x += fx * dt;
        e.z += fz * dt;
        e.y = getTerrainHeight(e.x, e.z);
        e.state = 'fleeing';
        if (Math.hypot(e.x, e.z) > WORLD_RADIUS - 5) {
          this.enemies.delete(eid);
        }
        continue;
      }

      // Find nearest living player
      let target = null;
      let targetDist = Infinity;
      for (const p of alivePlayers) {
        const d = Math.hypot(p.x - e.x, p.z - e.z);
        if (d < targetDist) {
          targetDist = d;
          target = p;
        }
      }

      // Cave guards patrol around the cave unless a player approaches within 22m
      if (e.isCaveGuard && (!target || targetDist > 24)) {
        const dh = Math.hypot(e.homeX - e.x, e.homeZ - e.z);
        if (dh > 2.5) {
          const dirX = (e.homeX - e.x) / dh;
          const dirZ = (e.homeZ - e.z) / dh;
          e.x += dirX * 3.2 * dt;
          e.z += dirZ * 3.2 * dt;
          e.y = getTerrainHeight(e.x, e.z);
          e.yaw = Math.atan2(-dirX, -dirZ);
        }
        e.state = 'stalking';
        continue;
      }

      if (!target) continue;

      // Resolve telegraphed melee attack wind-up (allows skilled Right-Click Block & Timed Parry!)
      if (e.windupTimer > 0) {
        e.windupTimer -= dt;
        e.state = 'windup';
        e.yaw = Math.atan2(-(target.x - e.x), -(target.z - e.z));
        if (e.windupTimer <= 0) {
          const strikeTarget = this.players.get(e.windupTargetId);
          e.attackCooldown = def.cooldown * (this.bloodMoon ? 0.84 : 1.0);
          e.state = 'attacking';

          if (
            strikeTarget &&
            strikeTarget.status === 'alive' &&
            Math.hypot(strikeTarget.x - e.x, strikeTarget.z - e.z) <= def.range + 0.9 &&
            Math.abs(strikeTarget.y - e.y) < 2.4
          ) {
            this._resolveEnemyStrikeOnPlayer(e, def, strikeTarget);
          }
        }
        continue;
      }

      // Eerie nocturnal howling / brute roaring
      if (e.howlCooldown <= 0 && targetDist > 10 && targetDist < 38) {
        e.howlCooldown = 16 + Math.random() * 14;
        this._emitEvent({
          type: e.variant === 'brute' ? 'brute_roar' : 'enemy_howl',
          enemyId: e.id,
          x: e.x,
          z: e.z,
        });
      }

      // Attack blocking structures (Palisades, Closed Gates, Cabins, Watchtowers)
      let blockingStr = null;
      for (const s of this.structures.values()) {
        if (s.type === 'campfire' || s.type === 'spike_trap' || s.type === 'torch_stand') continue;
        if (s.type === 'gate' && s.isOpen) continue;
        if (Math.hypot(s.x - e.x, s.z - e.z) < s.radius + 1.5) {
          blockingStr = s;
          break;
        }
      }

      if (blockingStr && e.attackCooldown <= 0) {
        e.attackCooldown = def.cooldown;
        e.state = 'attacking';
        blockingStr.hp -= def.structureDamage * (this.bloodMoon ? 1.25 : 1.0);
        if (blockingStr.type === 'barricade') {
          e.hp -= BUILD_RECIPES.barricade.spikeDamage;
          e.hurtTimer = 0.2;
        }
        if (blockingStr.hp <= 0) {
          this.structures.delete(blockingStr.id);
          this._emitEvent({
            type: 'structure_destroyed',
            structureId: blockingStr.id,
            structureType: blockingStr.type,
            x: blockingStr.x,
            z: blockingStr.z,
          });
        }
        if (e.hp <= 0) {
          this.enemies.delete(eid);
          this._emitEvent({ type: 'enemy_killed', enemyId: eid, variant: e.variant, x: e.x, z: e.z });
        }
        continue;
      }

      // Pack flanking steering (Stalkers flank wide, Cannibals spread around players, Brutes charge direct!)
      const dx = target.x - e.x;
      const dz = target.z - e.z;
      const dist = Math.hypot(dx, dz) || 1;
      let dirX = dx / dist;
      let dirZ = dz / dist;

      if (dist > 4.2 && dist < 24 && e.variant !== 'brute') {
        const flankWeight = e.variant === 'stalker' ? 0.58 : 0.3;
        const rot = e.flankAngle * flankWeight;
        const cR = Math.cos(rot);
        const sR = Math.sin(rot);
        const rx = dirX * cR - dirZ * sR;
        const rz = dirX * sR + dirZ * cR;
        dirX = rx;
        dirZ = rz;
      }

      e.yaw = lerpAngle(e.yaw, Math.atan2(-dirX, -dirZ), Math.min(1, dt * 9));

      // If player is elevated on a Watchtower, melee enemies attack the Watchtower supports or circle below!
      const playerTooHigh = target.y - e.y > 2.2;

      if (dist > def.range || playerTooHigh) {
        e.state = dist < 17 ? 'chasing' : 'stalking';
        let spd = e.state === 'chasing' ? def.chaseSpeed : def.speed;
        if (this.bloodMoon) spd *= 1.18;
        if (e.slowTimer > 0) spd *= 0.42;

        const nx = e.x + dirX * spd * dt;
        const nz = e.z + dirZ * spd * dt;
        const cl = clampToWorld(nx, nz, 3.5);
        // Monsters skirt around deep water
        if (getWaterDepth(cl.x, cl.z) < 0.75) {
          e.x = cl.x;
          e.z = cl.z;
          e.y = getTerrainHeight(e.x, e.z);
        }
      } else if (e.attackCooldown <= 0) {
        // Begin telegraphed wind-up strike!
        e.windupTimer = def.windup * (this.bloodMoon ? 0.88 : 1.0);
        e.windupTargetId = target.id;
        e.state = 'windup';
      }
    }
  }

  _resolveEnemyStrikeOnPlayer(e, def, target) {
    // Dodge i-frames completely evade the blow!
    if (target.invulnTimer > 0) {
      this._emitEvent({ type: 'dodge_evade', playerId: target.id, x: target.x, z: target.z });
      return;
    }

    const rawDamage = Math.round(
      (def.damage + Math.min(10, (this.dayNumber - 1) * 2)) * (this.bloodMoon ? 1.2 : 1.0)
    );

    // Check Right-Click Block / Timed Parry!
    if (target.blocking) {
      const timeSinceBlock = this.simTime - target.blockStartedAt;
      if (timeSinceBlock <= 0.32) {
        // PERFECT TIMED PARRY! Zero damage, stagger attacker & expose for CRIT!
        target.stamina = Math.min(100, target.stamina + 14);
        e.staggerTimer = 1.5;
        e.parryVulnerableTimer = 2.6;
        this._emitEvent({
          type: 'combat_parry',
          playerId: target.id,
          enemyId: e.id,
          x: target.x,
          z: target.z,
        });
        return;
      }

      // Standard Guard Block: 75% damage reduction
      const reduced = Math.max(3, Math.round(rawDamage * 0.25));
      target.stamina = Math.max(0, target.stamina - 12);
      target.hp = Math.max(0, target.hp - reduced);
      target.hurtTimer = 0.22;
      this._emitEvent({
        type: 'combat_block',
        playerId: target.id,
        enemyId: e.id,
        damage: reduced,
        x: target.x,
        z: target.z,
      });
      if (target.hp <= 0) this._downPlayer(target, `${def.name}-Angriff`);
      return;
    }

    // Full unblocked hit
    target.hp = Math.max(0, target.hp - rawDamage);
    target.hurtTimer = 0.48;
    this._emitEvent({
      type: 'player_hurt',
      playerId: target.id,
      enemyId: e.id,
      variant: e.variant,
      damage: rawDamage,
      x: target.x,
      z: target.z,
    });
    if (target.hp <= 0) {
      this._downPlayer(target, `${def.name}-Angriff`);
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
      bloodMoon: this.bloodMoon,
      weather: this.weather,
      landmarkProps: this.landmarkProps,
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
          resourceUpdates.push({ id: res.id, kind: res.kind, alive: res.alive, hp: res.hp });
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
      bloodMoon: this.bloodMoon,
      weather: this.weather,
      players: Array.from(this.players.values()).map((p) => this._serializePlayer(p)),
      enemies: Array.from(this.enemies.values()).map((e) => this._serializeEnemy(e)),
      structures: Array.from(this.structures.values()),
      projectiles: Array.from(this.projectiles.values()).map((pr) => ({
        id: pr.id,
        x: Number(pr.x.toFixed(2)),
        y: Number(pr.y.toFixed(2)),
        z: Number(pr.z.toFixed(2)),
        vx: Number(pr.vx.toFixed(1)),
        vy: Number(pr.vy.toFixed(1)),
        vz: Number(pr.vz.toFixed(1)),
      })),
      resourceUpdates,
      events,
    };
  }

  _serializePlayer(p) {
    return {
      id: p.id,
      name: p.name,
      color: p.color,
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
      weapon: p.weapon,
      blocking: p.blocking,
      torchOn: p.torchOn,
      torchFuel: Math.round(p.torchFuel),
      inventory: { ...p.inventory },
      status: p.status,
      downedTimer: Math.ceil(p.downedTimer),
      reviveProgress: Number(p.reviveProgress.toFixed(2)),
      isSprinting: p.isSprinting,
      inWater: p.inWater,
      sheltered: p.sheltered,
      grounded: p.grounded,
      speed: Number(Math.hypot(p.vx, p.vz).toFixed(2)),
      swingTimer: Number(p.swingTimer.toFixed(2)),
      hurtTimer: Number(p.hurtTimer.toFixed(2)),
      kills: p.kills,
      treesChopped: p.treesChopped,
      interactPrompt: p.interactPrompt,
    };
  }

  _serializeEnemy(e) {
    return {
      id: e.id,
      variant: e.variant,
      name: e.name,
      x: Number(e.x.toFixed(2)),
      y: Number(e.y.toFixed(2)),
      z: Number(e.z.toFixed(2)),
      yaw: Number(e.yaw.toFixed(3)),
      hp: Math.round(e.hp),
      maxHp: e.maxHp,
      scale: e.scale,
      state: e.state,
      windup: e.windupTimer > 0,
      burning: e.burnTimer > 0,
      staggered: e.staggerTimer > 0 || e.parryVulnerableTimer > 0,
      hurtTimer: Number(e.hurtTimer.toFixed(2)),
    };
  }
}
