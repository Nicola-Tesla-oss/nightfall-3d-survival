import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { io as createClient } from 'socket.io-client';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

import { MODEL_NAMES } from '../shared/constants.js';
import { getTerrainHeight, isWater } from '../shared/terrain.js';
import { createNightfallServer } from '../server/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const MODELS_DIR = path.join(ROOT_DIR, 'public/models');

let passed = 0;

async function step(label, fn) {
  process.stdout.write(`  [CHECK] ${label}... `);
  await fn();
  passed++;
  console.log('OK');
}

function waitForEvent(socket, eventName, timeoutMs = 4000, predicate = null) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(eventName, handler);
      reject(new Error(`Timed out waiting for socket event "${eventName}"`));
    }, timeoutMs);

    function handler(data) {
      if (!predicate || predicate(data)) {
        clearTimeout(timer);
        socket.off(eventName, handler);
        resolve(data);
      }
    }
    socket.on(eventName, handler);
  });
}

function emitWithAck(socket, eventName, payload = {}) {
  return new Promise((resolve) => {
    socket.emit(eventName, payload, (res) => resolve(res));
  });
}

async function main() {
  console.log('\n=== NIGHTFALL v2.0 (PC FPS SURVIVAL) — AUTOMATED VERIFICATION ===\n');

  // 1. Validate all 18 procedural glTF 2.0 (.glb) models + Three.js GLTFLoader parsing
  await step('All 18 glTF 2.0 (.glb) models exist, have valid headers & parse via GLTFLoader', async () => {
    const loader = new GLTFLoader();
    assert.equal(MODEL_NAMES.length, 18, 'Expected 18 procedural models');

    for (const name of MODEL_NAMES) {
      const filePath = path.join(MODELS_DIR, `${name}.glb`);
      const buf = await fs.readFile(filePath);
      assert.ok(buf.length > 256, `${name}.glb too small`);
      assert.equal(buf.readUInt32LE(0), 0x46546c67, `${name}.glb invalid magic`);
      assert.equal(buf.readUInt32LE(4), 2, `${name}.glb must be glTF v2`);
      assert.equal(buf.readUInt32LE(8), buf.length, `${name}.glb length mismatch`);

      const jsonLen = buf.readUInt32LE(12);
      assert.equal(buf.readUInt32LE(16), 0x4e4f534a, `${name}.glb missing JSON chunk`);
      const gltfJson = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
      assert.equal(gltfJson.asset.version, '2.0');
      assert.ok(gltfJson.meshes.length > 0);

      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      const parsed = await new Promise((res, rej) => loader.parse(ab, '', res, rej));
      let meshCount = 0;
      parsed.scene.traverse((o) => {
        if (o.isMesh) meshCount++;
      });
      assert.ok(meshCount > 0, `${name}.glb parsed with 0 meshes`);
    }
  });

  // 2. Verify zero external CDN links
  await step('Zero external CDN references in public HTML and JS assets', async () => {
    const files = [
      'public/index.html',
      'public/js/game.js',
      'public/js/models.js',
      'public/js/audio.js',
    ];
    const cdnRegex = /https?:\/\/(cdn\.|unpkg\.com|esm\.sh|cdnjs\.|fonts\.googleapis\.com)/i;
    for (const rel of files) {
      const text = await fs.readFile(path.join(ROOT_DIR, rel), 'utf8');
      assert.ok(!cdnRegex.test(text), `External CDN link found in ${rel}`);
    }
  });

  // 3. Terrain features check (Lake underwater, Crash clearing dry land)
  await step('Shared terrain generates Forest Lake basin & dry landmark clearings', async () => {
    assert.equal(isWater(28, -28), true, 'Forest Lake center (28, -28) should be underwater');
    assert.equal(isWater(0, -4), false, 'Crash site (0, -4) should be dry land');
    assert.equal(isWater(-34, -38), false, 'Old Watchtower hill should be dry land');
  });

  const server = createNightfallServer();
  await new Promise((resolve) => server.httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = server.httpServer.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const sockets = [];

  try {
    // 4. Healthcheck & Static Vendor/Model HTTP Routes
    await step('GET /api/health, local Three.js vendor modules, shared terrain & 18 .glb routes return HTTP 200', async () => {
      const health = await (await fetch(`${baseUrl}/api/health`)).json();
      assert.equal(health.status, 'ok');
      assert.equal(health.version, '2.0.0');

      const routes = [
        '/',
        '/css/game.css',
        '/js/game.js',
        '/vendor/three/three.module.min.js',
        '/vendor/three/three.core.min.js',
        '/vendor/three/addons/loaders/GLTFLoader.js',
        '/vendor/three/addons/utils/BufferGeometryUtils.js',
        '/shared/terrain.js',
        '/shared/constants.js',
        ...MODEL_NAMES.map((m) => `/models/${m}.glb`),
      ];
      for (const r of routes) {
        const res = await fetch(`${baseUrl}${r}`);
        assert.equal(res.status, 200, `Expected 200 for ${r}, got ${res.status}`);
        const ab = await res.arrayBuffer();
        assert.ok(ab.byteLength > 100, `Empty body for ${r}`);
      }
    });

    // 5. Full PC Multiplayer Socket.io Gameplay Integration Test
    await step('PC 1-click join, dense map, combat (axe/bow/parry/dodge), 3D building & gate, Blood Moon & revival', async () => {
      const connect = () => {
        const s = createClient(baseUrl, { transports: ['websocket'], forceNew: true });
        sockets.push(s);
        return s;
      };

      const pc1 = connect();
      const pc2 = connect();
      const pcOther = connect();
      await Promise.all([
        waitForEvent(pc1, 'connect'),
        waitForEvent(pc2, 'connect'),
        waitForEvent(pcOther, 'connect'),
      ]);

      const j1 = await emitWithAck(pc1, 'player:join', { name: 'Nico', room: 'pc_test' });
      const j2 = await emitWithAck(pc2, 'player:join', { name: 'Elena', room: 'pc_test' });
      const jOther = await emitWithAck(pcOther, 'player:join', { name: 'Solo', room: 'other_pc' });

      assert.equal(j1.ok, true);
      assert.equal(j2.ok, true);
      assert.equal(jOther.ok, true);
      assert.ok(j1.init.trees.length >= 150, `Expected dense forest >=150 trees, got ${j1.init.trees.length}`);
      assert.ok(j1.init.landmarkProps.length >= 4, 'Expected 4+ landmark props');

      // Room isolation check
      const stOther = await waitForEvent(pcOther, 'world:state', 3000);
      assert.equal(stOther.players.length, 1, 'Room isolation failed');

      const room = server.rooms.get('pc_test');
      const live1 = room.players.get(j1.playerId);
      const live2 = room.players.get(j2.playerId);

      // Jump & Dodge verification
      const jmp = await emitWithAck(pc1, 'player:jump');
      assert.equal(jmp.ok, true);
      const ddg = await emitWithAck(pc1, 'player:dodge');
      assert.equal(ddg.ok, true);

      // Tree chopping verification
      const tree = room.trees.find((t) => t.alive);
      live1.x = tree.x;
      live1.z = tree.z + 2.0;
      live1.y = getTerrainHeight(live1.x, live1.z);
      live1.yaw = 0;
      live1.grounded = true;
      live1.dodgeTimer = 0;
      const woodBefore = live1.inventory.wood;
      live1.input.attackHeld = true;
      for (let i = 0; i < 65; i++) room.step(0.05);
      live1.input.attackHeld = false;
      assert.equal(tree.alive, false, 'Tree should fall after chopping');
      assert.ok(live1.inventory.wood > woodBefore, 'Chopping should award wood');

      // Weapon switch -> Bow, Craft Arrows, Shoot 3D Arrow Projectile
      live1.actionCooldown = 0;
      live1.inventory.wood = 40;
      live1.inventory.stone = 20;
      const craftRes = await emitWithAck(pc1, 'player:craft', { recipe: 'arrows' });
      assert.equal(craftRes.ok, true);
      await emitWithAck(pc1, 'player:weapon', { weapon: 'bow' });
      const arrowRes = await emitWithAck(pc1, 'player:shootArrow', { charge: 1.0, yaw: 0, pitch: 0.05 });
      assert.equal(arrowRes.ok, true);
      assert.ok(room.projectiles.size >= 1, 'Arrow projectile should be active');

      // 3D Ghost Building: Gate (with open/close interact), Spike Trap & Watchtower on dry land
      await emitWithAck(pc1, 'player:weapon', { weapon: 'axe' });
      live1.x = -14;
      live1.z = 14;
      live1.y = getTerrainHeight(-14, 14);
      live1.yaw = 0;

      const gateRes = await emitWithAck(pc1, 'player:build', {
        type: 'gate',
        x: -14,
        z: 11.8,
        yaw: 0,
      });
      assert.equal(gateRes.ok, true, `Gate build failed: ${gateRes?.reason}`);
      const openRes = await emitWithAck(pc1, 'player:interact');
      assert.equal(openRes.ok, true);
      assert.equal(openRes.isOpen, true, 'Pressing E should open the Palisade Gate');

      const trapRes = await emitWithAck(pc1, 'player:build', {
        type: 'spike_trap',
        x: -9.5,
        z: 14,
        yaw: 0,
      });
      assert.equal(trapRes.ok, true, `Spike trap build failed: ${trapRes?.reason}`);

      const towerRes = await emitWithAck(pc1, 'player:build', {
        type: 'watchtower',
        x: -19,
        z: 16,
        yaw: 0,
      });
      assert.equal(towerRes.ok, true, `Watchtower build failed: ${towerRes?.reason}`);

      // Verify building underwater in the Forest Lake is rejected
      live1.x = 26;
      live1.z = -26;
      const waterBuild = await emitWithAck(pc1, 'player:build', {
        type: 'campfire',
        x: 28,
        z: -28,
        yaw: 0,
      });
      assert.equal(waterBuild.ok, false, 'Building underwater must be rejected');
      live1.x = -14;
      live1.z = 14;
      live1.y = getTerrainHeight(-14, 14);

      // Blood Moon + Storm Weather + Timed Parry + Cooperative Revival
      const bmRes = await emitWithAck(pc1, 'world:setPhase', { phase: 'bloodmoon' });
      assert.equal(bmRes.ok, true);
      assert.equal(bmRes.bloodMoon, true);

      const weatherRes = await emitWithAck(pc1, 'world:setWeather', { weather: 'storm' });
      assert.equal(weatherRes.ok, true);
      assert.equal(weatherRes.weather, 'storm');

      for (let i = 0; i < 16; i++) room.step(0.4);
      assert.ok(room.enemies.size >= 3, 'Blood Moon should spawn a dangerous monster wave');

      // Test Timed Parry blocks 0 damage and staggers attacker!
      const testEnemy = Array.from(room.enemies.values())[0];
      live1.hp = 100;
      live1.blocking = true;
      live1.blockStartedAt = room.simTime - 0.12;
      room._resolveEnemyStrikeOnPlayer(testEnemy, { name: 'Test', damage: 30 }, live1);
      assert.equal(live1.hp, 100, 'Timed parry must block 100% of damage');
      assert.ok(testEnemy.staggerTimer > 1.0, 'Timed parry must stagger attacker');

      // Test Cooperative Revival
      live2.x = live1.x + 1.1;
      live2.z = live1.z + 0.5;
      live2.y = getTerrainHeight(live2.x, live2.z);
      room._downPlayer(live2, 'Test');
      assert.equal(live2.status, 'downed');
      live1.input.interactHeld = true;
      for (let i = 0; i < 65; i++) room.step(0.05);
      live1.input.interactHeld = false;
      assert.equal(live2.status, 'alive', 'Cooperative revival should revive downed teammate');
    });

    console.log(`\n✅ ALL ${passed} VERIFICATION SUITES PASSED!\n`);
  } finally {
    for (const s of sockets) s.disconnect();
    await server.close();
  }
}

main().catch((err) => {
  console.error('\n❌ VERIFICATION FAILED:\n', err);
  process.exit(1);
});
