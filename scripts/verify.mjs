import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { io as createClient } from 'socket.io-client';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

import { MODEL_NAMES } from '../shared/constants.js';
import { getTerrainHeight } from '../shared/terrain.js';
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
  console.log('\n=== NIGHTFALL 3D SURVIVAL — AUTOMATED VERIFICATION ===\n');

  // 1. Validate all 10 procedural glTF 2.0 (.glb) binary files + Three.js GLTFLoader parsing
  await step('All 10 glTF 2.0 (.glb) models exist, have valid GLB headers & parse with GLTFLoader', async () => {
    const loader = new GLTFLoader();
    assert.equal(MODEL_NAMES.length, 10, 'Expected 10 model names');

    for (const name of MODEL_NAMES) {
      const filePath = path.join(MODELS_DIR, `${name}.glb`);
      const buf = await fs.readFile(filePath);
      assert.ok(buf.length > 256, `${name}.glb too small`);

      // Binary GLB header verification
      assert.equal(buf.readUInt32LE(0), 0x46546c67, `${name}.glb invalid magic`);
      assert.equal(buf.readUInt32LE(4), 2, `${name}.glb must be glTF version 2`);
      assert.equal(buf.readUInt32LE(8), buf.length, `${name}.glb length mismatch`);

      // JSON chunk verification
      const jsonLen = buf.readUInt32LE(12);
      assert.equal(buf.readUInt32LE(16), 0x4e4f534a, `${name}.glb missing JSON chunk`);
      const jsonStr = buf.subarray(20, 20 + jsonLen).toString('utf8');
      const gltfJson = JSON.parse(jsonStr);
      assert.equal(gltfJson.asset.version, '2.0');
      assert.ok(gltfJson.meshes.length > 0, `${name}.glb has no meshes`);

      // BIN chunk verification
      const binOffset = 20 + jsonLen;
      assert.equal(buf.readUInt32LE(binOffset + 4), 0x004e4942, `${name}.glb missing BIN chunk`);

      // Real Three.js GLTFLoader parse verification
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      const parsed = await new Promise((res, rej) => loader.parse(ab, '', res, rej));
      let meshCount = 0;
      parsed.scene.traverse((o) => {
        if (o.isMesh) meshCount++;
      });
      assert.ok(meshCount > 0, `${name}.glb parsed with 0 meshes`);
    }
  });

  // 2. Verify zero external CDN links in public HTML & JS files
  await step('Zero external CDN references in public HTML and JS assets', async () => {
    const filesToScan = [
      'public/index.html',
      'public/controller.html',
      'public/js/display.js',
      'public/js/models.js',
      'public/js/audio.js',
      'public/js/controller.js',
    ];
    const cdnRegex = /https?:\/\/(cdn\.|unpkg\.com|esm\.sh|cdnjs\.|fonts\.googleapis\.com)/i;
    for (const rel of filesToScan) {
      const text = await fs.readFile(path.join(ROOT_DIR, rel), 'utf8');
      assert.ok(!cdnRegex.test(text), `External CDN link found in ${rel}`);
    }
  });

  // 3. Boot ephemeral Express + Socket.io server for live HTTP & WebSocket integration checks
  const server = createNightfallServer();
  await new Promise((resolve) => server.httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = server.httpServer.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const socketsToClose = [];

  try {
    // 4. Healthcheck endpoint
    await step('GET /api/health returns status ok and telemetry metadata', async () => {
      const res = await fetch(`${baseUrl}/api/health`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.status, 'ok');
      assert.equal(body.service, 'nightfall-3d-survival');
      assert.equal(typeof body.lanIp, 'string');
    });

    // 5. QR endpoint: default localhost -> LAN IP auto-detection + reverse proxy + PUBLIC_URL
    await step('GET /api/qr supports display/room params, LAN IP auto-detect, reverse proxy & PUBLIC_URL', async () => {
      const resLocal = await fetch(`${baseUrl}/api/qr?display=IPAD-ALPHA&room=camp1`);
      assert.equal(resLocal.status, 200);
      const localJson = await resLocal.json();
      assert.equal(localJson.ok, true);
      assert.equal(localJson.display, 'IPAD-ALPHA');
      assert.equal(localJson.room, 'camp1');
      assert.ok(localJson.qrDataUrl.startsWith('data:image/png;base64,'));
      assert.ok(localJson.url.includes('/controller?display=IPAD-ALPHA&room=camp1'));

      // Reverse proxy headers simulation (Render / Nginx / Caddy)
      const resProxy = await fetch(`${baseUrl}/api/qr?display=IPAD-BETA&room=forest`, {
        headers: {
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'nightfall-3d-survival.onrender.com',
        },
      });
      const proxyJson = await resProxy.json();
      assert.equal(proxyJson.resolveMode, 'reverse_proxy');
      assert.equal(
        proxyJson.url,
        'https://nightfall-3d-survival.onrender.com/controller?display=IPAD-BETA&room=forest'
      );

      // PUBLIC_URL env override
      const prevPublic = process.env.PUBLIC_URL;
      process.env.PUBLIC_URL = 'https://play.nightfall.example';
      try {
        const resPub = await fetch(`${baseUrl}/api/qr?display=IPAD-PUB`);
        const pubJson = await resPub.json();
        assert.equal(pubJson.resolveMode, 'public_url');
        assert.equal(pubJson.url, 'https://play.nightfall.example/controller?display=IPAD-PUB');
      } finally {
        if (prevPublic === undefined) delete process.env.PUBLIC_URL;
        else process.env.PUBLIC_URL = prevPublic;
      }
    });

    // 6. Local Three.js vendor files, shared terrain, HTML pages & all 10 .glb HTTP routes
    await step('Local Three.js vendor modules, Importmap pages, shared terrain & 10 .glb models serve HTTP 200', async () => {
      const paths = [
        '/',
        '/controller?display=IPAD-1',
        '/vendor/three/three.module.min.js',
        '/vendor/three/three.core.min.js',
        '/vendor/three/addons/loaders/GLTFLoader.js',
        '/vendor/three/addons/utils/BufferGeometryUtils.js',
        '/shared/terrain.js',
        '/shared/constants.js',
        ...MODEL_NAMES.map((m) => `/models/${m}.glb`),
      ];

      for (const p of paths) {
        const res = await fetch(`${baseUrl}${p}`);
        assert.equal(res.status, 200, `Expected 200 for ${p}, got ${res.status}`);
        const buf = await res.arrayBuffer();
        assert.ok(buf.byteLength > 100, `Empty body for ${p}`);
      }

      const indexHtml = await (await fetch(`${baseUrl}/`)).text();
      assert.ok(indexHtml.includes('type="importmap"'), 'Missing importmap in index.html');
      assert.ok(indexHtml.includes('/vendor/three/three.module.min.js'), 'Missing local three.module.min.js in importmap');
    });

    // 7. Multi-iPad + Multi-Smartphone Socket.io Integration & Shared World Verification
    await step('Multi-iPad shared 3D world sync, movement on shared terrain, build, torch, eat, bots & room isolation', async () => {
      const connectSocket = () => {
        const s = createClient(baseUrl, { transports: ['websocket'], forceNew: true });
        socketsToClose.push(s);
        return s;
      };

      const ipad1 = connectSocket();
      const ipad2 = connectSocket();
      const ipadOtherRoom = connectSocket();
      const phone1 = connectSocket();
      const phone2 = connectSocket();

      await Promise.all([
        waitForEvent(ipad1, 'connect'),
        waitForEvent(ipad2, 'connect'),
        waitForEvent(ipadOtherRoom, 'connect'),
        waitForEvent(phone1, 'connect'),
        waitForEvent(phone2, 'connect'),
      ]);

      // Two iPads join the SAME shared room ('verify_room') with distinct Display IDs
      const d1 = await emitWithAck(ipad1, 'display:join', { displayId: 'IPAD-A', room: 'verify_room' });
      const d2 = await emitWithAck(ipad2, 'display:join', { displayId: 'IPAD-B', room: 'verify_room' });
      const dOther = await emitWithAck(ipadOtherRoom, 'display:join', { displayId: 'IPAD-Z', room: 'isolated_room' });

      assert.equal(d1.ok, true);
      assert.equal(d2.ok, true);
      assert.equal(dOther.ok, true);
      assert.ok(d1.init.trees.length >= 60, 'Expected dense generated forest');
      assert.equal(d1.init.planeWreck.x, d2.init.planeWreck.x, 'Both iPads must share identical plane wreck');

      // Two smartphones connect to DIFFERENT iPads in the SAME room
      const p1Join = await emitWithAck(phone1, 'controller:join', {
        displayId: 'IPAD-A',
        room: 'verify_room',
        name: 'Klara',
      });
      const p2Join = await emitWithAck(phone2, 'controller:join', {
        displayId: 'IPAD-B',
        room: 'verify_room',
        name: 'Marco',
      });
      assert.equal(p1Join.ok, true);
      assert.equal(p2Join.ok, true);

      // Verify both iPads receive BOTH players in the shared room, while isolated room has 0 players
      const sharedState = await waitForEvent(
        ipad2,
        'world:state',
        3000,
        (s) => s.players.length === 2
      );
      const p1Initial = sharedState.players.find((p) => p.id === p1Join.playerId);
      const p2Initial = sharedState.players.find((p) => p.id === p2Join.playerId);
      assert.equal(p1Initial.displayId, 'IPAD-A');
      assert.equal(p2Initial.displayId, 'IPAD-B');

      const isolatedState = await waitForEvent(ipadOtherRoom, 'world:state', 3000);
      assert.equal(isolatedState.players.length, 0, 'Room isolation failed');

      // Verify movement + auto-sprint updates position flush with shared terrain height
      const startX = p1Initial.x;
      const startZ = p1Initial.z;
      phone1.emit('player:input', { moveX: 0, moveY: 1, sprint: true, actionHeld: false });

      const movedState = await waitForEvent(
        ipad1,
        'world:state',
        3000,
        (s) => {
          const p = s.players.find((x) => x.id === p1Join.playerId);
          return p && Math.hypot(p.x - startX, p.z - startZ) > 0.8;
        }
      );
      phone1.emit('player:input', { moveX: 0, moveY: 0, sprint: false });

      const movedP1 = movedState.players.find((p) => p.id === p1Join.playerId);
      const expectedTerrainY = Number(getTerrainHeight(movedP1.x, movedP1.z).toFixed(2));
      assert.ok(
        Math.abs(movedP1.y - expectedTerrainY) < 0.08,
        `Player Y (${movedP1.y}) does not match shared terrain height (${expectedTerrainY})`
      );

      // Verify Torch toggle & Eating
      const torchRes = await emitWithAck(phone1, 'player:torch');
      assert.equal(torchRes.ok, true);
      assert.equal(torchRes.torchOn, true);

      const eatRes = await emitWithAck(phone1, 'player:eat');
      assert.equal(eatRes.ok, true);

      // Verify tree chopping & wood harvesting
      const room = server.rooms.get('verify_room');
      const liveP1 = room.players.get(p1Join.playerId);
      liveP1.input.moveX = 0;
      liveP1.input.moveY = 0;
      liveP1.input.sprint = false;
      const firstTree = room.trees.find((t) => t.alive);
      assert.ok(firstTree, 'Expected at least one alive tree');
      liveP1.x = firstTree.x;
      liveP1.z = firstTree.z + 2.0;
      liveP1.y = getTerrainHeight(liveP1.x, liveP1.z);
      liveP1.yaw = 0; // faces -Z directly toward tree
      const woodBefore = liveP1.inventory.wood;
      liveP1.input.actionHeld = true;
      for (let i = 0; i < 60; i++) {
        room.step(0.05);
      }
      liveP1.input.actionHeld = false;
      assert.equal(firstTree.alive, false, 'Tree should be felled after chopping');
      assert.ok(liveP1.inventory.wood > woodBefore, 'Chopping tree should award wood');

      // Move to open clearing and verify building a barricade
      liveP1.x = 16;
      liveP1.z = 16;
      liveP1.y = getTerrainHeight(16, 16);
      liveP1.yaw = Math.PI; // facing outward (+Z)
      liveP1.inventory.wood = 12;
      liveP1.inventory.stone = 6;

      const buildRes = await emitWithAck(phone1, 'player:build', { type: 'barricade' });
      assert.equal(buildRes.ok, true, `Expected build to succeed: ${buildRes?.reason}`);
      assert.equal(buildRes.structure.type, 'barricade');

      // Verify Night phase transition spawns nocturnal cannibals
      const phaseRes = await emitWithAck(ipad1, 'display:setPhase', { phase: 'night' });
      assert.equal(phaseRes.ok, true);
      assert.equal(phaseRes.phase, 'night');
      for (let i = 0; i < 10; i++) {
        room.step(0.5);
      }
      assert.ok(room.enemies.size > 0, 'Night phase should spawn nocturnal cannibals');

      // Simulate cooperative revival: down player 2 near player 1 and hold action
      const liveP2 = room.players.get(p2Join.playerId);
      liveP2.x = liveP1.x + 1.1;
      liveP2.z = liveP1.z + 0.4;
      liveP2.y = getTerrainHeight(liveP2.x, liveP2.z);
      room._downPlayer(liveP2, 'Test');
      assert.equal(liveP2.status, 'downed');

      liveP1.input.actionHeld = true;
      for (let i = 0; i < 65; i++) {
        room.step(0.05);
      }
      liveP1.input.actionHeld = false;
      assert.equal(liveP2.status, 'alive', 'Cooperative revival should restore downed teammate');
      assert.ok(liveP2.hp >= 50, 'Revived player should regain health');

      // Verify Demo-Bots & Solo test mode on iPad 1
      const botRes = await emitWithAck(ipad1, 'display:addBot');
      assert.equal(botRes.ok, true);
      const soloRes = await emitWithAck(ipad1, 'display:toggleSolo');
      assert.equal(soloRes.ok, true);
      assert.equal(soloRes.active, true);
    });

    console.log(`\n✅ ALL ${passed} VERIFICATION SUITES PASSED!\n`);
  } finally {
    for (const s of socketsToClose) {
      s.disconnect();
    }
    await server.close();
  }
}

main().catch((err) => {
  console.error('\n❌ VERIFICATION FAILED:\n', err);
  process.exit(1);
});
