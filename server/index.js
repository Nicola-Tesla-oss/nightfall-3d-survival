import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server as SocketIOServer } from 'socket.io';

import {
  BROADCAST_HZ,
  SERVER_TICK_HZ,
  sanitizeRoomId,
} from '../shared/constants.js';
import { GameRoom } from './gameRoom.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const SHARED_DIR = path.join(ROOT_DIR, 'shared');
const THREE_BUILD_DIR = path.join(ROOT_DIR, 'node_modules/three/build');
const THREE_ADDONS_DIR = path.join(ROOT_DIR, 'node_modules/three/examples/jsm');

export function createNightfallServer() {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());

  const httpServer = http.createServer(app);
  const io = new SocketIOServer(httpServer, {
    cors: { origin: '*' },
    pingInterval: 10000,
    pingTimeout: 20000,
  });

  const rooms = new Map();

  function getOrCreateRoom(rawRoomId) {
    const roomId = sanitizeRoomId(rawRoomId);
    let room = rooms.get(roomId);
    if (!room) {
      room = new GameRoom(roomId);
      rooms.set(roomId, room);
    }
    return room;
  }

  /* ==========================================================================
   * HEALTHCHECK & ROOMS INFO API
   * ========================================================================== */
  app.get('/api/health', (_req, res) => {
    let totalPlayers = 0;
    let totalEnemies = 0;
    for (const r of rooms.values()) {
      totalPlayers += r.players.size;
      totalEnemies += r.enemies.size;
    }
    res.json({
      status: 'ok',
      service: 'nightfall-3d-survival',
      version: '2.0.0',
      uptimeSec: Math.round(process.uptime()),
      rooms: rooms.size,
      players: totalPlayers,
      enemies: totalEnemies,
      timestamp: new Date().toISOString(),
    });
  });

  /* ==========================================================================
   * LOCAL THREE.JS VENDOR & STATIC ROUTES (ZERO EXTERNAL CDN)
   * ========================================================================== */
  app.use('/vendor/three/addons', express.static(THREE_ADDONS_DIR, { maxAge: '1d' }));
  app.use('/vendor/three', express.static(THREE_BUILD_DIR, { maxAge: '1d' }));
  app.use('/shared', express.static(SHARED_DIR, { maxAge: '10m' }));

  app.get('/', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  app.use(express.static(PUBLIC_DIR, { maxAge: '5m' }));

  /* ==========================================================================
   * SOCKET.IO PC MULTIPLAYER PROTOCOL (1-CLICK JOIN + ROOMS)
   * ========================================================================== */
  io.on('connection', (socket) => {
    socket.data.roomId = null;
    socket.data.playerId = null;

    const leaveCurrentRoom = () => {
      const prevRoomId = socket.data.roomId;
      if (!prevRoomId) return;
      const room = rooms.get(prevRoomId);
      if (room) {
        room.removePlayerBySocket(socket.id);
      }
      socket.leave(`room:${prevRoomId}`);
      socket.data.roomId = null;
      socket.data.playerId = null;
    };

    // Spectate preview before clicking "Play" so the live 3D forest orbits behind the join card
    socket.on('world:preview', (payload = {}, ack) => {
      const room = getOrCreateRoom(payload.room);
      const init = room.getInitSnapshot();
      if (typeof ack === 'function') ack({ ok: true, roomId: room.roomId, init });
    });

    // 1-Click PC Join
    socket.on('player:join', (payload = {}, ack) => {
      leaveCurrentRoom();
      const room = getOrCreateRoom(payload.room);
      const player = room.addPlayer({
        socketId: socket.id,
        name: payload.name || 'Überlebender',
        color: payload.color || null,
      });

      socket.data.roomId = room.roomId;
      socket.data.playerId = player.id;
      socket.join(`room:${room.roomId}`);

      const init = room.getInitSnapshot();
      const response = {
        ok: true,
        roomId: room.roomId,
        playerId: player.id,
        init,
      };
      socket.emit('world:init', response);
      if (typeof ack === 'function') ack(response);
    });

    socket.on('player:input', (payload = {}) => {
      const room = rooms.get(socket.data.roomId);
      if (!room || !socket.data.playerId) return;
      room.setPlayerInput(socket.data.playerId, payload);
    });

    socket.on('player:weapon', (payload = {}, ack) => {
      const room = rooms.get(socket.data.roomId);
      if (!room || !socket.data.playerId) return;
      const ok = room.setPlayerWeapon(socket.data.playerId, payload.weapon);
      if (typeof ack === 'function') ack({ ok });
    });

    socket.on('player:jump', (_payload, ack) => {
      const room = rooms.get(socket.data.roomId);
      if (!room || !socket.data.playerId) return;
      const ok = room.playerJump(socket.data.playerId);
      if (typeof ack === 'function') ack({ ok });
    });

    socket.on('player:dodge', (_payload, ack) => {
      const room = rooms.get(socket.data.roomId);
      if (!room || !socket.data.playerId) return;
      const ok = room.playerDodge(socket.data.playerId);
      if (typeof ack === 'function') ack({ ok });
    });

    socket.on('player:attack', (_payload, ack) => {
      const room = rooms.get(socket.data.roomId);
      if (!room || !socket.data.playerId) return;
      const ok = room.playerAttack(socket.data.playerId);
      if (typeof ack === 'function') ack({ ok });
    });

    socket.on('player:shootArrow', (payload = {}, ack) => {
      const room = rooms.get(socket.data.roomId);
      if (!room || !socket.data.playerId) return;
      const res = room.playerShootArrow(socket.data.playerId, payload);
      if (typeof ack === 'function') ack(res);
    });

    socket.on('player:interact', (_payload, ack) => {
      const room = rooms.get(socket.data.roomId);
      if (!room || !socket.data.playerId) return;
      const res = room.playerInteract(socket.data.playerId);
      if (typeof ack === 'function') ack(res);
    });

    socket.on('player:torch', (_payload, ack) => {
      const room = rooms.get(socket.data.roomId);
      if (!room || !socket.data.playerId) return;
      const res = room.togglePlayerTorch(socket.data.playerId);
      if (typeof ack === 'function') ack(res);
    });

    socket.on('player:eat', (_payload, ack) => {
      const room = rooms.get(socket.data.roomId);
      if (!room || !socket.data.playerId) return;
      const res = room.playerEat(socket.data.playerId);
      if (typeof ack === 'function') ack(res);
    });

    socket.on('player:build', (payload = {}, ack) => {
      const room = rooms.get(socket.data.roomId);
      if (!room || !socket.data.playerId) return;
      const res = room.playerBuild(socket.data.playerId, payload);
      if (typeof ack === 'function') ack(res);
    });

    socket.on('player:craft', (payload = {}, ack) => {
      const room = rooms.get(socket.data.roomId);
      if (!room || !socket.data.playerId) return;
      const res = room.playerCraft(socket.data.playerId, payload.recipe);
      if (typeof ack === 'function') ack(res);
    });

    socket.on('player:respawn', (_payload, ack) => {
      const room = rooms.get(socket.data.roomId);
      if (!room || !socket.data.playerId) return;
      const ok = room.playerRespawnNow(socket.data.playerId);
      if (typeof ack === 'function') ack({ ok });
    });

    socket.on('world:setPhase', (payload = {}, ack) => {
      const room = rooms.get(socket.data.roomId);
      if (!room) return;
      const ok = room.setDayPhase(payload.phase);
      if (typeof ack === 'function') ack({ ok, phase: room.phase, bloodMoon: room.bloodMoon });
    });

    socket.on('world:setWeather', (payload = {}, ack) => {
      const room = rooms.get(socket.data.roomId);
      if (!room) return;
      const ok = room.setWeather(payload.weather);
      if (typeof ack === 'function') ack({ ok, weather: room.weather });
    });

    socket.on('disconnect', () => {
      leaveCurrentRoom();
    });
  });

  /* ==========================================================================
   * AUTHORITATIVE SIMULATION & BROADCAST LOOPS
   * ========================================================================== */
  let lastTickMs = Date.now();
  const tickInterval = setInterval(() => {
    const now = Date.now();
    const dt = Math.min(0.1, Math.max(0.001, (now - lastTickMs) / 1000));
    lastTickMs = now;

    for (const [roomId, room] of rooms.entries()) {
      if (room.players.size === 0) {
        if (now - room.lastActivityAt > 10 * 60 * 1000) {
          rooms.delete(roomId);
        }
        continue;
      }
      room.step(dt);
    }
  }, Math.round(1000 / SERVER_TICK_HZ));

  const broadcastInterval = setInterval(() => {
    for (const room of rooms.values()) {
      if (room.players.size === 0) continue;
      const snapshot = room.getTickSnapshot();
      io.to(`room:${room.roomId}`).emit('world:state', snapshot);
    }
  }, Math.round(1000 / BROADCAST_HZ));

  const close = async () => {
    clearInterval(tickInterval);
    clearInterval(broadcastInterval);
    await new Promise((resolve) => io.close(() => resolve()));
    await new Promise((resolve) => {
      if (httpServer.listening) httpServer.close(() => resolve());
      else resolve();
    });
  };

  return { app, httpServer, io, rooms, close };
}

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainModule) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '0.0.0.0';
  const server = createNightfallServer();

  server.httpServer.listen(port, host, () => {
    console.log('');
    console.log('==============================================================');
    console.log('  NIGHTFALL v2.0 — PC 3D Multiplayer Survival Server');
    console.log('==============================================================');
    console.log(`  URL:    http://localhost:${port}`);
    console.log(`  Health: http://localhost:${port}/api/health`);
    console.log('==============================================================');
    console.log('');
  });

  const handleShutdown = async () => {
    await server.close();
    process.exit(0);
  };
  process.on('SIGINT', handleShutdown);
  process.on('SIGTERM', handleShutdown);
}
