/**
 * Nura Together's real-time transport: WebSocket upgrades on /together, on
 * the same HTTP server as the API and its other socket (config/websocket.js,
 * which leaves this path alone). Each socket is one guest (token in the
 * query string); each message is JSON `{ t, d, id? }`. A message with an
 * `id` gets an `ack` with the same id. Server events are
 * `{ t, d, now }` where `now` is server time, for the countdown clocks.
 *
 * Client → server: create_room, join_room, quick_match, leave_room,
 *   player_ready, player_unready, switch_team, rename_team, update_settings,
 *   start_match, game_input (alias player_action), use_powerup,
 *   send_reaction, team_ping, request_rematch, resume, ping
 * Server → client: hello, ack, room_created, room_updated, player_joined,
 *   player_left, player_disconnected, player_reconnected, match_countdown,
 *   match_started, round_started, game_state_updated, score_updated,
 *   round_completed, leaderboard_updated, match_completed, match_snapshot,
 *   powerup_used, reaction, team_ping, match_error, pong
 * Full contract: docs/API_DOCUMENTATION.md § Nura Together.
 */
import url from 'url';
import { WebSocketServer } from 'ws';
import { RoomManager } from './roomManager.js';
import { verifyGuestToken } from './guestAuth.js';
import { persistSafely } from './stats.js';
import { isOriginAllowed, parseAllowedOrigins } from '../utils/allowedOrigins.js';
import logger from '../utils/logger.js';

export const TOGETHER_PATH = '/together';
const MAX_PAYLOAD = 4 * 1024;
const BUCKET_SIZE = 60;
const BUCKET_REFILL_PER_S = 30;
const MAX_BUFFERED = 512 * 1024;
const HEARTBEAT_MS = 25 * 1000;

const HANDLERS = {
  create_room: (m, pid, d) => m.createRoom(pid, d),
  join_room: (m, pid, d) => m.joinRoom(pid, d),
  quick_match: (m, pid, d) => m.quickMatch(pid, d),
  leave_room: (m, pid) => m.leaveRoom(pid),
  player_ready: (m, pid) => m.setReady(pid, true),
  player_unready: (m, pid) => m.setReady(pid, false),
  switch_team: (m, pid, d) => m.switchTeam(pid, d),
  rename_team: (m, pid, d) => m.renameTeam(pid, d?.name),
  update_settings: (m, pid, d) => m.updateSettings(pid, d),
  start_match: (m, pid) => m.startMatch(pid),
  game_input: (m, pid, d) => m.gameInput(pid, d),
  player_action: (m, pid, d) => m.gameInput(pid, d),
  use_powerup: (m, pid, d) => m.usePowerup(pid, d?.kind),
  send_reaction: (m, pid, d) => m.reaction(pid, d?.emoji),
  team_ping: (m, pid, d) => m.teamPing(pid, d?.ping),
  request_rematch: (m, pid) => m.requestRematch(pid),
  resume: (m, pid) => ({ ok: m.reconnect(pid) }),
};

/**
 * Attach Nura Together to an HTTP server. Returns `{ manager, close }`.
 * `options.persist` / `options.timing` exist for tests.
 */
export const attachTogether = (server, options = {}) => {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD });
  const sockets = new Map();
  const allowed = parseAllowedOrigins();
  const enforceOrigin = options.enforceOrigin ?? process.env.NODE_ENV === 'production';

  const send = (playerId, type, data) => {
    const ws = sockets.get(playerId);
    if (!ws || ws.readyState !== 1) return;
    // A slow phone mustn't build an endless queue of positions it will never draw.
    if (type === 'game_state_updated' && ws.bufferedAmount > MAX_BUFFERED) return;
    ws.send(JSON.stringify({ t: type, d: data, now: Date.now() }));
  };

  const manager = new RoomManager({
    send,
    persist: options.persist === undefined ? persistSafely : options.persist,
    timing: options.timing,
  });

  const onUpgrade = (request, socket, head) => {
    const parsed = url.parse(request.url, true);
    if (parsed.pathname !== TOGETHER_PATH) return;
    const origin = request.headers.origin;
    if (enforceOrigin && origin && !isOriginAllowed(origin, allowed)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    const playerId = verifyGuestToken(parsed.query.token);
    if (!playerId) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, playerId));
  };
  server.on('upgrade', onUpgrade);

  wss.on('connection', (ws, playerId) => {
    // One live socket per guest: a second tab takes over from the first.
    const previous = sockets.get(playerId);
    if (previous && previous !== ws) {
      previous.replaced = true;
      previous.send(
        JSON.stringify({
          t: 'match_error',
          d: { code: 'replaced', message: 'You opened Nura Together somewhere else.' },
          now: Date.now(),
        }),
      );
      previous.close(4001, 'replaced');
    }
    sockets.set(playerId, ws);
    ws.isAlive = true;
    ws.tokens = BUCKET_SIZE;
    ws.lastRefill = Date.now();
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.send(JSON.stringify({ t: 'hello', d: { playerId }, now: Date.now() }));
    manager.reconnect(playerId);

    ws.on('message', (raw) => {
      const nowMs = Date.now();
      ws.tokens = Math.min(
        BUCKET_SIZE,
        ws.tokens + ((nowMs - ws.lastRefill) / 1000) * BUCKET_REFILL_PER_S,
      );
      ws.lastRefill = nowMs;
      if (ws.tokens < 1) return;
      ws.tokens -= 1;

      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (!msg || typeof msg.t !== 'string') return;
      const reply = (body) => {
        if (msg.id != null && ws.readyState === 1) {
          ws.send(JSON.stringify({ t: 'ack', d: { id: msg.id, ...body }, now: Date.now() }));
        }
      };
      if (msg.t === 'ping') {
        ws.send(JSON.stringify({ t: 'pong', d: { id: msg.id ?? null }, now: Date.now() }));
        return;
      }
      const handler = HANDLERS[msg.t];
      if (!handler) {
        reply({ ok: false, error: 'unknown_event' });
        return;
      }
      const data = msg.d && typeof msg.d === 'object' && !Array.isArray(msg.d) ? msg.d : {};
      try {
        const result = handler(manager, playerId, data) || { ok: true };
        reply(result);
        if (!result.ok && msg.id == null && msg.t !== 'game_input' && msg.t !== 'player_action') {
          send(playerId, 'match_error', { code: result.error, message: result.message });
        }
      } catch (err) {
        logger.error('together_handler_failed', { event: msg.t, error: err.message });
        reply({ ok: false, error: 'server_error', message: 'Something went wrong.' });
      }
    });

    ws.on('close', () => {
      if (sockets.get(playerId) === ws) {
        sockets.delete(playerId);
        manager.disconnect(playerId);
      }
    });
    ws.on('error', () => {});
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, HEARTBEAT_MS);
  if (heartbeat.unref) heartbeat.unref();

  return {
    manager,
    wss,
    close() {
      clearInterval(heartbeat);
      server.off('upgrade', onUpgrade);
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      manager.close();
    },
  };
};

let instance = null;

/** Called once from index.js. */
export const initTogether = (server) => {
  instance = attachTogether(server);
  logger.info('together_ready', { path: TOGETHER_PATH });
  return instance;
};

export const getTogether = () => instance;
