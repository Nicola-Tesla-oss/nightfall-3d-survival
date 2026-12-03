import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server as SocketIOServer } from 'socket.io';
import QRCode from 'qrcode';

import {
  BROADCAST_HZ,
  SERVER_TICK_HZ,
  sanitizeDisplayId,
  sanitizeRoomId,
} from '../shared/constants.js';
import { GameRoom } from './gameRoom.js';
import { getLanIpAddress, resolvePublicBaseUrl } from './network.js';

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

  const rooms = new Map(); // roomId -> GameRoom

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
   * REST API ENDPOINTS
   * ========================================================================== */
  app.get('/api/health', (req, res) => {
    let totalDisplays = 0;
    let totalPlayers = 0;
    let totalEnemies = 0;
    for (const r of rooms.values()) {
      totalDisplays += r.displays.size;
      totalPlayers += r.players.size;
      totalEnemies += r.enemies.size;
    }
    res.json({
      status: 'ok',
      service: 'nightfall-3d-survival',
      uptimeSec: Math.round(process.uptime()),
      rooms: rooms.size,
      displays: totalDisplays,
      players: totalPlayers,
      enemies: totalEnemies,
      lanIp: getLanIpAddress(),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/qr', async (req, res) => {
    try {
      const display = sanitizeDisplayId(req.query.display || 'IPAD-1');
      const rawRoom = typeof req.query.room === 'string' ? req.query.room.trim() : '';
      const room = sanitizeRoomId(rawRoom || 'forest');

      const { baseUrl, lanIp, mode } = resolvePublicBaseUrl(req);
      const params = new URLSearchParams();
      params.set('display', display);
      if (rawRoom && room !== 'forest') {
        params.set('room', room);
      } else if (rawRoom) {
        params.set('room', room);
      }

      const controllerUrl = `${baseUrl}/controller?${params.toString()}`;
      const format = String(req.query.format || 'json').toLowerCase();

      if (format === 'svg') {
        const svg = await QRCode.toString(controllerUrl, {
          type: 'svg',
          margin: 1,
          color: { dark: '#141a15', light: '#f4efe6' },
        });
        res.type('image/svg+xml').send(svg);
        return;
      }

      if (format === 'png') {
        const png = await QRCode.toBuffer(controllerUrl, {
          width: 320,
          margin: 1,
          color: { dark: '#141a15', light: '#f4efe6' },
        });
        res.type('image/png').send(png);
        return;
      }

      const qrDataUrl = await QRCode.toDataURL(controllerUrl, {
        width: 320,
        margin: 1,
        errorCorrectionLevel: 'M',
        color: { dark: '#141a15', light: '#f4efe6' },
      });

      res.json({
        ok: true,
        display,
        room,
        url: controllerUrl,
        qrDataUrl,
        baseUrl,
        resolveMode: mode,
        lanIp,
      });
    } catch (err) {
      console.error('QR generation failed:', err);
      res.status(500).json({ ok: false, error: 'QR generation failed' });
    }
  });

  /* ==========================================================================
   * LOCAL THREE.JS VENDOR & STATIC ROUTES (ZERO EXTERNAL CDN)
   * ========================================================================== */
  app.use(
    '/vendor/three/addons',
    express.static(THREE_ADDONS_DIR, { maxAge: '1d', immutable: false })
  );
  app.use(
    '/vendor/three',
    express.static(THREE_BUILD_DIR, { maxAge: '1d', immutable: false })
  );
  app.use('/shared', express.static(SHARED_DIR, { maxAge: '1h' }));
  app.get('/controller', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(path.join(PUBLIC_DIR, 'controller.html'));
  });

  app.get('/', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  app.use(express.static(PUBLIC_DIR, { maxAge: '1m' }));

  /* ==========================================================================
   * SOCKET.IO MULTI-IPAD & SMARTPHONE CONTROLLER PROTOCOL
   * ========================================================================== */
  io.on('connection', (socket) => {
    socket.data.role = null;
    socket.data.roomId = null;
    socket.data.displayId = null;
    socket.data.playerId = null;

    const leaveCurrentRoom = () => {
      const prevRoomId = socket.data.roomId;
      if (!prevRoomId) return;
      const room = rooms.get(prevRoomId);
      if (room) {
        if (socket.data.role === 'display') {
          room.unregisterDisplay(socket.id);
        } else if (socket.data.role === 'controller') {
          room.removePlayerBySocket(socket.id);
        }
      }
      socket.leave(`room:${prevRoomId}`);
      socket.leave(`displays:${prevRoomId}`);
      socket.leave(`controllers:${prevRoomId}`);
    };

    const resolveTargetPlayerId = (room, requestedPlayerId) => {
      if (socket.data.role === 'controller') {
        return socket.data.playerId;
      }
      if (socket.data.role === 'display') {
        if (requestedPlayerId) {
          const p = room.players.get(requestedPlayerId);
          if (p && p.ownerDisplaySocket === socket.id) return p.id;
        }
        for (const p of room.players.values()) {
          if (p.ownerDisplaySocket === socket.id && p.isLocalSolo) return p.id;
        }
      }
      return null;
    };

    socket.on('display:join', (payload = {}, ack) => {
      leaveCurrentRoom();
      const room = getOrCreateRoom(payload.room);
      const displayInfo = room.registerDisplay(socket.id, payload.displayId);

      socket.data.role = 'display';
      socket.data.roomId = room.roomId;
      socket.data.displayId = displayInfo.displayId;

      socket.join(`room:${room.roomId}`);
      socket.join(`displays:${room.roomId}`);

      const snapshot = room.getInitSnapshot();
      socket.emit('world:init', snapshot);
      if (typeof ack === 'function') {
        ack({ ok: true, roomId: room.roomId, displayId: displayInfo.displayId, init: snapshot });
      }
    });

    socket.on('display:addBot', (_payload, ack) => {
      const room = rooms.get(socket.data.roomId);
      if (!room || socket.data.role !== 'display') {
        if (typeof ack === 'function') ack({ ok: false });
        return;
      }
      const bot = room.spawnBotForDisplay(socket.data.displayId, socket.id);
      if (typeof ack === 'function') {
        ack({ ok: Boolean(bot), botId: bot?.id || null });
      }
    });

    socket.on('display:removeBot', (_payload, ack) => {
      const room = rooms.get(socket.data.roomId);
      if (!room || socket.data.role !== 'display') {
        if (typeof ack === 'function') ack({ ok: false });
        return;
      }
      const removed = room.removeBotForDisplay(socket.data.displayId);
      if (typeof ack === 'function') {
        ack({ ok: Boolean(removed), removedId: removed?.id || null });
      }
    });

    socket.on('display:toggleSolo', (payload = {}, ack) => {
      const room = rooms.get(socket.data.roomId);
      if (!room || socket.data.role !== 'display') {
        if (typeof ack === 'function') ack({ ok: false });
        return;
      }
      const result = room.toggleSoloPlayerForDisplay(
        socket.data.displayId,
        socket.id,
        payload.name || 'Solo-Tester'
      );
      if (typeof ack === 'function') {
        ack({ ok: true, active: result.active, playerId: result.player?.id || null });
      }
    });

    socket.on('display:setPhase', (payload = {}, ack) => {
      const room = rooms.get(socket.data.roomId);
      if (!room || socket.data.role !== 'display') {
        if (typeof ack === 'function') ack({ ok: false });
        return;
      }
      const ok = room.setDayPhase(payload.phase);
      if (typeof ack === 'function') ack({ ok, phase: room.phase });
    });

    socket.on('controller:join', (payload = {}, ack) => {
      leaveCurrentRoom();
      const room = getOrCreateRoom(payload.room);
      const displayId = sanitizeDisplayId(payload.displayId || 'IPAD-1');
      const player = room.addPlayer({
        socketId: socket.id,
        displayId,
        name: payload.name || 'Überlebender',
        color: payload.color || null,
      });

      socket.data.role = 'controller';
      socket.data.roomId = room.roomId;
      socket.data.displayId = displayId;
      socket.data.playerId = player.id;

      socket.join(`room:${room.roomId}`);
      socket.join(`controllers:${room.roomId}`);

      const joinedPayload = {
        ok: true,
        roomId: room.roomId,
        displayId,
        playerId: player.id,
        player: room._serializePlayer(player),
      };
      socket.emit('controller:joined', joinedPayload);
      if (typeof ack === 'function') ack(joinedPayload);
    });

    socket.on('player:input', (payload = {}) => {
      const room = rooms.get(socket.data.roomId);
      if (!room) return;
      const pid = resolveTargetPlayerId(room, payload.playerId);
      if (!pid) return;
      room.setPlayerInput(pid, payload);
    });

    socket.on('player:action', (payload = {}, ack) => {
      const room = rooms.get(socket.data.roomId);
      if (!room) return;
      const pid = resolveTargetPlayerId(room, payload.playerId);
      if (!pid) return;
      const ok = room.triggerPlayerAction(pid);
      if (typeof ack === 'function') ack({ ok });
    });

    socket.on('player:torch', (payload = {}, ack) => {
      const room = rooms.get(socket.data.roomId);
      if (!room) return;
      const pid = resolveTargetPlayerId(room, payload.playerId);
      if (!pid) return;
      const res = room.togglePlayerTorch(pid);
      if (typeof ack === 'function') ack(res || { ok: false });
    });

    socket.on('player:eat', (payload = {}, ack) => {
      const room = rooms.get(socket.data.roomId);
      if (!room) return;
      const pid = resolveTargetPlayerId(room, payload.playerId);
      if (!pid) return;
      const res = room.playerEat(pid);
      if (typeof ack === 'function') ack(res || { ok: false });
    });

    socket.on('player:build', (payload = {}, ack) => {
      const room = rooms.get(socket.data.roomId);
      if (!room) return;
      const pid = resolveTargetPlayerId(room, payload.playerId);
      if (!pid) return;
      const res = room.playerBuild(pid, payload.type);
      if (typeof ack === 'function') ack(res || { ok: false });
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
      if (room.displays.size === 0 && room.players.size === 0) {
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
      if (room.displays.size === 0 && room.players.size === 0) continue;

      const snapshot = room.getTickSnapshot();
      io.to(`displays:${room.roomId}`).emit('world:state', snapshot);

      // Tailored lightweight telemetry per connected smartphone controller
      const downedAllies = snapshot.players
        .filter((p) => p.status === 'downed')
        .map((p) => ({ id: p.id, name: p.name, timer: p.downedTimer }));

      for (const p of room.players.values()) {
        if (!p.socketId) continue;
        const playerSnap = snapshot.players.find((sp) => sp.id === p.id);
        if (!playerSnap) continue;
        const relevantEvents = snapshot.events.filter(
          (ev) =>
            ev.playerId === p.id ||
            ev.targetId === p.id ||
            ev.healerId === p.id ||
            ev.type === 'phase_change' ||
            ev.type === 'player_downed' ||
            ev.type === 'revive_complete' ||
            ev.type === 'enemy_howl'
        );
        io.to(p.socketId).emit('controller:telemetry', {
          roomId: room.roomId,
          dayTime: snapshot.dayTime,
          dayNumber: snapshot.dayNumber,
          phase: snapshot.phase,
          player: playerSnap,
          enemyCount: snapshot.enemies.length,
          playerCount: snapshot.players.length,
          downedAllies,
          events: relevantEvents,
        });
      }
    }
  }, Math.round(1000 / BROADCAST_HZ));

  const close = async () => {
    clearInterval(tickInterval);
    clearInterval(broadcastInterval);
    await new Promise((resolve) => io.close(() => resolve()));
    await new Promise((resolve) => {
      if (httpServer.listening) {
        httpServer.close(() => resolve());
      } else {
        resolve();
      }
    });
  };

  return { app, httpServer, io, rooms, close };
}

// Direct CLI execution
const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainModule) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '0.0.0.0';
  const server = createNightfallServer();

  server.httpServer.listen(port, host, () => {
    const lanIp = getLanIpAddress();
    console.log('');
    console.log('==============================================================');
    console.log('  NIGHTFALL — Multi-iPad 3D Survival Server');
    console.log('==============================================================');
    console.log(`  Local:    http://localhost:${port}`);
    console.log(`  LAN WiFi: http://${lanIp}:${port}`);
    if (process.env.PUBLIC_URL) {
      console.log(`  Public:   ${process.env.PUBLIC_URL}`);
    }
    console.log(`  Health:   http://localhost:${port}/api/health`);
    console.log('==============================================================');
    console.log('');
  });

  const handleShutdown = async () => {
    console.log('\nShutting down Nightfall server...');
    await server.close();
    process.exit(0);
  };
  process.on('SIGINT', handleShutdown);
  process.on('SIGTERM', handleShutdown);
}
