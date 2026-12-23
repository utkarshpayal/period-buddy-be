/**
 * Rooms, couples and seats for Nura Together, held in memory (the API runs
 * as a single instance; see docs/INFRASTRUCTURE.md). Only finished-match
 * results are stored, by stats.js.
 *
 * The manager never touches a socket: it is given `send(playerId, type,
 * data)` and is driven by method calls, which keeps it testable.
 */
import crypto from 'crypto';
import { Match } from './matchEngine.js';
import { GAMES, TOURNAMENT_ORDER, dailyChallenge } from './games/index.js';
import {
  generateRoomCode,
  normalizeRoomCode,
  sanitizeName,
  AVATARS,
  TEAM_COLORS,
  DEFAULT_TEAM_NAMES,
} from './util.js';

export const LIMITS = {
  maxRooms: Number.parseInt(process.env.TOGETHER_MAX_ROOMS, 10) || 200,
  lobbyGraceMs: 30 * 1000,
  hostGraceMs: 15 * 1000,
  emptyRoomMs: 2 * 60 * 1000,
  lobbyIdleMs: 30 * 60 * 1000,
  finishedIdleMs: 10 * 60 * 1000,
  createPerWindow: 6,
  createWindowMs: 10 * 60 * 1000,
  reactionGapMs: 600,
};

export const REACTIONS = ['❤️', '😂', '🔥', '👏', '😎', 'GG'];
export const TEAM_PINGS = ['here', 'wait', 'go', 'help', 'nice', 'left', 'right'];
const FORMATS = ['tournament', 'single', 'daily'];

const err = (code, message) => ({ ok: false, error: code, message });

export const coupleKeyOf = (playerIds) =>
  crypto
    .createHash('sha256')
    .update([...playerIds].sort().join('|'))
    .digest('hex')
    .slice(0, 24);

/** XP for one couple's finished match. */
export const xpFor = ({ rank, total, teamCount }) => {
  const placeBonus = teamCount > 1 ? [0, 120, 70, 40, 20][rank] || 0 : 0;
  return 50 + placeBonus + Math.round(total / 10);
};

export class RoomManager {
  constructor({ send, persist, timing, now = () => Date.now() } = {}) {
    this.send = send || (() => {});
    this.persist = persist || null;
    this.timing = timing;
    this.now = now;
    this.rooms = new Map();
    this.playerRoom = new Map();
    this.createLog = new Map();
    this.lastReaction = new Map();
    this.sweeper = setInterval(() => this.sweep(), 10 * 1000);
    if (this.sweeper.unref) this.sweeper.unref();
  }

  close() {
    clearInterval(this.sweeper);
    for (const room of this.rooms.values()) room.match?.stop();
    this.rooms.clear();
    this.playerRoom.clear();
  }

  /* ─── helpers ─────────────────────────────────────────── */

  roomOf(playerId) {
    const code = this.playerRoom.get(playerId);
    return code ? this.rooms.get(code) : null;
  }

  profile(input = {}) {
    const name = sanitizeName(input.name, 20);
    if (!name) return null;
    const avatar = AVATARS.includes(input.avatar) ? input.avatar : AVATARS[0];
    return { name, avatar };
  }

  uniqueTeamName(room, raw, fallbackIndex) {
    let name =
      sanitizeName(raw, 24) || DEFAULT_TEAM_NAMES[fallbackIndex % DEFAULT_TEAM_NAMES.length];
    const taken = new Set(room.teams.map((t) => t.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let i = 2; i < 10; i += 1) {
      const candidate = `${name.slice(0, 21)} ${i}`;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
    name = `Team ${room.teams.length + 1}`;
    return name;
  }

  addTeam(room, rawName) {
    const used = new Set(room.teams.map((t) => t.color));
    const team = {
      id: `t${++room.teamSeq}`,
      name: this.uniqueTeamName(room, rawName, room.teams.length),
      color: TEAM_COLORS.find((c) => !used.has(c)) || TEAM_COLORS[0],
      slots: [null, null],
    };
    room.teams.push(team);
    return team;
  }

  seat(room, playerId, team, profile) {
    const slot = team.slots.indexOf(null);
    team.slots[slot] = playerId;
    room.players.set(playerId, {
      id: playerId,
      ...profile,
      teamId: team.id,
      slot,
      ready: false,
      connected: true,
      disconnectedAt: null,
      left: false,
    });
    this.playerRoom.set(playerId, room.code);
  }

  unseat(room, playerId) {
    const p = room.players.get(playerId);
    if (!p) return;
    const team = room.teams.find((t) => t.id === p.teamId);
    if (team) team.slots[p.slot] = null;
    room.players.delete(playerId);
    if (this.playerRoom.get(playerId) === room.code) this.playerRoom.delete(playerId);
    // Empty couples disappear from the lobby.
    room.teams = room.teams.filter((t) => t.slots.some(Boolean));
    if (room.hostId === playerId) this.reassignHost(room);
  }

  reassignHost(room) {
    const next =
      [...room.players.values()].find((p) => p.connected && !p.left) ||
      [...room.players.values()].find((p) => !p.left);
    room.hostId = next ? next.id : null;
  }

  minCouples(room) {
    return room.format === 'tournament' ? 2 : 1;
  }

  /** Whether the host could start now, and if not, why (shown in the lobby). */
  canStart(room) {
    if (room.status !== 'lobby') return { ok: false, reason: 'A match is already running.' };
    const teams = room.teams.filter((t) => t.slots.some(Boolean));
    const incomplete = teams.filter((t) => t.slots.some((s) => !s));
    if (incomplete.length) {
      return { ok: false, reason: `${incomplete[0].name} is waiting for a partner.` };
    }
    const min = this.minCouples(room);
    if (teams.length < min) {
      return { ok: false, reason: `Needs at least ${min} couples. Invite another couple!` };
    }
    const notReady = [...room.players.values()].filter((p) => !p.ready && p.id !== room.hostId);
    if (notReady.length)
      return { ok: false, reason: `Waiting for ${notReady[0].name} to be ready.` };
    const offline = [...room.players.values()].filter((p) => !p.connected);
    if (offline.length) return { ok: false, reason: `${offline[0].name} is offline.` };
    return { ok: true };
  }

  publicRoom(room) {
    return {
      code: room.code,
      hostId: room.hostId,
      status: room.status,
      format: room.format,
      gameId: room.gameId,
      gameTitle: room.gameId ? GAMES[room.gameId].meta.title : null,
      daily: room.daily ? { dayKey: room.daily.dayKey } : null,
      maxCouples: room.maxCouples,
      isPublic: room.isPublic,
      matchCount: room.matchCount,
      teams: room.teams.map((t) => ({
        id: t.id,
        name: t.name,
        color: t.color,
        players: t.slots.map((pid) => {
          if (!pid) return null;
          const p = room.players.get(pid);
          return {
            id: p.id,
            name: p.name,
            avatar: p.avatar,
            ready: p.ready,
            connected: p.connected,
            slot: p.slot,
          };
        }),
      })),
      canStart: this.canStart(room),
      canAddCouple: room.status === 'lobby' && room.teams.length < room.maxCouples,
      rematchVotes: [...room.rematchVotes],
      lastResult: room.lastResult || null,
    };
  }

  broadcastRoom(room) {
    room.lastActivity = this.now();
    const snapshot = this.publicRoom(room);
    for (const pid of room.players.keys()) this.send(pid, 'room_updated', snapshot);
  }

  toRoom(room, type, data, exceptId = null) {
    for (const pid of room.players.keys()) if (pid !== exceptId) this.send(pid, type, data);
  }

  rateLimitedCreate(playerId) {
    const now = this.now();
    const log = (this.createLog.get(playerId) || []).filter(
      (at) => now - at < LIMITS.createWindowMs,
    );
    if (log.length >= LIMITS.createPerWindow) return true;
    log.push(now);
    this.createLog.set(playerId, log);
    return false;
  }

  /* ─── lobby actions ───────────────────────────────────── */

  createRoom(playerId, input = {}) {
    const profile = this.profile(input);
    if (!profile) return err('bad_name', 'Pick a display name first.');
    if (this.rateLimitedCreate(playerId)) {
      return err('rate_limited', 'You’ve made a lot of rooms. Try again in a few minutes.');
    }
    if (this.rooms.size >= LIMITS.maxRooms) {
      return err('server_full', 'Nura Together is busy right now. Try again in a minute.');
    }
    const format = FORMATS.includes(input.format) ? input.format : 'tournament';
    let gameId = null;
    let daily = null;
    if (format === 'single') {
      if (!GAMES[input.gameId]) return err('bad_game', 'Pick a game.');
      gameId = input.gameId;
    } else if (format === 'daily') {
      daily = dailyChallenge(new Date(this.now()));
      gameId = daily.gameId;
    }
    const maxCouples = Math.max(1, Math.min(4, Number.parseInt(input.maxCouples, 10) || 4));

    this.leaveRoom(playerId);
    let code;
    do code = generateRoomCode();
    while (this.rooms.has(code));

    const room = {
      code,
      hostId: playerId,
      status: 'lobby',
      format,
      gameId,
      daily,
      maxCouples,
      isPublic: input.isPublic === true,
      teams: [],
      teamSeq: 0,
      players: new Map(),
      match: null,
      matchCount: 0,
      rematchVotes: new Set(),
      createdAt: this.now(),
      lastActivity: this.now(),
      emptySince: null,
    };
    this.rooms.set(code, room);
    const team = this.addTeam(room, input.teamName);
    this.seat(room, playerId, team, profile);
    this.send(playerId, 'room_created', { code, teamId: team.id });
    this.broadcastRoom(room);
    return { ok: true, code, teamId: team.id };
  }

  joinRoom(playerId, input = {}) {
    const code = normalizeRoomCode(input.code);
    const room = code && this.rooms.get(code);
    if (!room) return err('room_not_found', 'That room code doesn’t exist or has expired.');

    // Coming back to a room we're already seated in: a reconnect.
    if (room.players.has(playerId)) {
      const current = this.roomOf(playerId);
      if (current && current !== room) this.leaveRoom(playerId);
      this.playerRoom.set(playerId, room.code);
      room.players.get(playerId).left = false;
      this.reconnect(playerId);
      return { ok: true, code, rejoined: true };
    }
    if (room.status !== 'lobby') {
      return err('match_in_progress', 'This room is mid-match. Ask them for a rematch invite!');
    }
    const profile = this.profile(input);
    if (!profile) return err('bad_name', 'Pick a display name first.');

    let team = null;
    if (input.teamId) {
      team = room.teams.find((t) => t.id === input.teamId);
      if (!team) return err('team_not_found', 'That couple has left the room.');
      if (!team.slots.includes(null))
        return err('team_full', `${team.name} already has two players.`);
    } else if (input.newTeam || !room.teams.some((t) => t.slots.includes(null))) {
      if (room.teams.length >= room.maxCouples) {
        return err('room_full', 'This room already has the most couples it allows.');
      }
    } else {
      // No team named: partner up with the first couple waiting for one.
      team = room.teams.find((t) => t.slots.includes(null));
    }

    this.leaveRoom(playerId);
    if (!team) team = this.addTeam(room, input.teamName);
    this.seat(room, playerId, team, profile);
    this.toRoom(
      room,
      'player_joined',
      { playerId, name: profile.name, teamId: team.id, teamName: team.name },
      playerId,
    );
    this.broadcastRoom(room);
    return { ok: true, code, teamId: team.id };
  }

  /** Random matchmaking: an open public lobby with space for one more couple, or a new one. */
  quickMatch(playerId, input = {}) {
    const profile = this.profile(input);
    if (!profile) return err('bad_name', 'Pick a display name first.');
    const open = [...this.rooms.values()]
      .filter(
        (r) =>
          r.isPublic &&
          r.status === 'lobby' &&
          r.format === 'tournament' &&
          r.teams.length < r.maxCouples &&
          !r.players.has(playerId),
      )
      .sort((a, b) => b.teams.length - a.teams.length);
    if (open.length) {
      return this.joinRoom(playerId, { ...input, code: open[0].code, newTeam: true });
    }
    return this.createRoom(playerId, { ...input, format: 'tournament', isPublic: true });
  }

  leaveRoom(playerId) {
    const room = this.roomOf(playerId);
    if (!room) return { ok: true };
    const p = room.players.get(playerId);
    if (room.status === 'playing') {
      // Keep the seat until the match ends so the couple's slot stays theirs.
      p.left = true;
      p.connected = false;
      p.disconnectedAt = this.now();
      this.playerRoom.delete(playerId);
      this.toRoom(room, 'player_left', { playerId, name: p.name }, playerId);
      if (room.hostId === playerId) this.reassignHost(room);
      this.broadcastRoom(room);
      return { ok: true };
    }
    this.unseat(room, playerId);
    room.rematchVotes.delete(playerId);
    if (!room.players.size) {
      this.destroy(room);
      return { ok: true };
    }
    this.toRoom(room, 'player_left', { playerId, name: p.name });
    this.broadcastRoom(room);
    return { ok: true };
  }

  setReady(playerId, ready) {
    const room = this.roomOf(playerId);
    if (!room) return err('not_in_room', 'You’re not in a room.');
    if (room.status !== 'lobby') return err('not_in_lobby', 'The match has already started.');
    room.players.get(playerId).ready = ready === true;
    this.broadcastRoom(room);
    return { ok: true };
  }

  switchTeam(playerId, input = {}) {
    const room = this.roomOf(playerId);
    if (!room) return err('not_in_room', 'You’re not in a room.');
    if (room.status !== 'lobby') return err('not_in_lobby', 'The match has already started.');
    const p = room.players.get(playerId);
    const profile = { name: p.name, avatar: p.avatar };
    let team = null;
    if (input.teamId) {
      team = room.teams.find((t) => t.id === input.teamId);
      if (!team || team.id === p.teamId) return err('team_not_found', 'Pick another couple.');
      if (!team.slots.includes(null))
        return err('team_full', `${team.name} already has two players.`);
    } else if (room.teams.length >= room.maxCouples) {
      return err('room_full', 'This room already has the most couples it allows.');
    }
    const host = room.hostId;
    this.unseat(room, playerId);
    if (!team) team = this.addTeam(room, input.teamName);
    this.seat(room, playerId, team, profile);
    room.hostId = host;
    this.broadcastRoom(room);
    return { ok: true, teamId: team.id };
  }

  renameTeam(playerId, rawName) {
    const room = this.roomOf(playerId);
    if (!room || room.status !== 'lobby') return err('not_in_lobby', 'Names are set in the lobby.');
    const team = room.teams.find((t) => t.id === room.players.get(playerId).teamId);
    const others = { ...room, teams: room.teams.filter((t) => t !== team) };
    if (!sanitizeName(rawName, 24)) return err('bad_name', 'Pick a team name.');
    team.name = this.uniqueTeamName(others, rawName, 0);
    this.broadcastRoom(room);
    return { ok: true };
  }

  updateSettings(playerId, input = {}) {
    const room = this.roomOf(playerId);
    if (!room) return err('not_in_room', 'You’re not in a room.');
    if (room.hostId !== playerId) return err('not_host', 'Only the host can change this.');
    if (room.status !== 'lobby') return err('not_in_lobby', 'The match has already started.');
    if (typeof input.isPublic === 'boolean') room.isPublic = input.isPublic;
    if (input.maxCouples != null) {
      const n = Number.parseInt(input.maxCouples, 10);
      if (n >= Math.max(1, room.teams.length) && n <= 4) room.maxCouples = n;
    }
    this.broadcastRoom(room);
    return { ok: true };
  }

  /* ─── match ───────────────────────────────────────────── */

  startMatch(playerId) {
    const room = this.roomOf(playerId);
    if (!room) return err('not_in_room', 'You’re not in a room.');
    if (room.hostId !== playerId) return err('not_host', 'Only the host can start the match.');
    // The status check is synchronous with the switch below, so two start
    // requests (double tap, two tabs) can never create two matches.
    const check = this.canStart(room);
    if (!check.ok) return err('cannot_start', check.reason);

    room.status = 'playing';
    room.rematchVotes.clear();
    room.matchCount += 1;
    const teams = room.teams.map((t) => ({
      id: t.id,
      name: t.name,
      color: t.color,
      players: [...t.slots],
    }));
    const rounds = room.format === 'tournament' ? TOURNAMENT_ORDER : [room.gameId];
    const matchNo = room.matchCount;
    room.match = new Match({
      teams,
      rounds,
      seed: room.daily ? room.daily.seed : undefined,
      timing: this.timing,
      now: this.now,
      send: (pid, type, data) => this.send(pid, type, data),
      onComplete: (result) => this.completeMatch(room, matchNo, teams, result),
    });
    this.broadcastRoom(room);
    room.match.start();
    return { ok: true };
  }

  completeMatch(room, matchNo, teams, result) {
    if (this.rooms.get(room.code) !== room || room.matchCount !== matchNo) return;
    room.status = 'finished';
    const nameOf = new Map([...room.players.values()].map((p) => [p.id, p.name]));
    // Players who left mid-match give their seat up now.
    for (const p of [...room.players.values()]) if (p.left) this.unseat(room, p.id);
    for (const p of room.players.values()) p.ready = false;
    if (result.error) {
      room.status = 'lobby';
      room.match = null;
      this.broadcastRoom(room);
      return;
    }
    const teamCount = teams.length;
    const summary = {
      ...result,
      format: room.format,
      gameId: room.gameId,
      dayKey: room.daily?.dayKey || null,
      matchId: `${room.code}-${matchNo}-${this.now()}`,
      teams: result.standings.map((row) => {
        const team = teams.find((t) => t.id === row.teamId);
        return {
          ...row,
          playerIds: team.players,
          playerNames: team.players.map((pid) => nameOf.get(pid) || 'Player'),
          coupleKey: coupleKeyOf(team.players),
          xp: xpFor({ rank: row.rank, total: row.total, teamCount }),
          won: row.teamId === result.winnerTeamId && teamCount > 1,
        };
      }),
    };
    room.lastResult = {
      winnerTeamId: summary.winnerTeamId,
      standings: summary.teams.map(({ teamId, name, color, total, rank, xp, won }) => ({
        teamId,
        name,
        color,
        total,
        rank,
        xp,
        won,
      })),
      rounds: result.rounds,
    };

    const announce = (stats) => {
      if (room.announcedMatch === matchNo) return;
      room.announcedMatch = matchNo;
      this.toRoom(room, 'match_completed', { ...room.lastResult, stats: stats || null });
      this.broadcastRoom(room);
    };
    if (!this.persist) {
      announce(null);
      return;
    }
    // Don't keep players waiting on the database.
    const fallback = setTimeout(() => announce(null), 2500);
    Promise.resolve()
      .then(() => this.persist(summary))
      .then((stats) => announce(stats))
      .catch(() => announce(null))
      .finally(() => clearTimeout(fallback));
  }

  requestRematch(playerId) {
    const room = this.roomOf(playerId);
    if (!room) return err('not_in_room', 'You’re not in a room.');
    if (room.status !== 'finished') return err('not_finished', 'The match isn’t over yet.');
    room.status = 'lobby';
    room.match = null;
    room.rematchVotes = new Set([playerId]);
    room.players.get(playerId).ready = true;
    this.broadcastRoom(room);
    return { ok: true };
  }

  gameInput(playerId, input) {
    const room = this.roomOf(playerId);
    if (!room?.match || room.status !== 'playing') return err('not_playing', 'No round is live.');
    return room.match.input(playerId, input);
  }

  usePowerup(playerId, kind) {
    const room = this.roomOf(playerId);
    if (!room?.match || room.status !== 'playing') return err('not_playing', 'No round is live.');
    return room.match.usePowerup(playerId, kind);
  }

  reaction(playerId, emoji) {
    const room = this.roomOf(playerId);
    if (!room) return err('not_in_room', 'You’re not in a room.');
    if (!REACTIONS.includes(emoji)) return err('bad_reaction', 'Unknown reaction.');
    const last = this.lastReaction.get(playerId) || 0;
    if (this.now() - last < LIMITS.reactionGapMs) return err('slow_down', 'Easy there!');
    this.lastReaction.set(playerId, this.now());
    const p = room.players.get(playerId);
    this.toRoom(room, 'reaction', { playerId, name: p.name, teamId: p.teamId, emoji });
    return { ok: true };
  }

  /** Quick callouts only the partner sees. */
  teamPing(playerId, ping) {
    const room = this.roomOf(playerId);
    if (!room) return err('not_in_room', 'You’re not in a room.');
    if (!TEAM_PINGS.includes(ping)) return err('bad_ping', 'Unknown ping.');
    const last = this.lastReaction.get(`ping:${playerId}`) || 0;
    if (this.now() - last < 300) return err('slow_down', 'Easy there!');
    this.lastReaction.set(`ping:${playerId}`, this.now());
    const p = room.players.get(playerId);
    const team = room.teams.find((t) => t.id === p.teamId);
    for (const pid of team.slots) {
      if (pid) this.send(pid, 'team_ping', { playerId, name: p.name, ping });
    }
    return { ok: true };
  }

  /* ─── connections ─────────────────────────────────────── */

  disconnect(playerId) {
    const room = this.roomOf(playerId);
    if (!room) return;
    const p = room.players.get(playerId);
    if (!p || !p.connected) return;
    p.connected = false;
    p.disconnectedAt = this.now();
    this.toRoom(room, 'player_disconnected', { playerId, name: p.name }, playerId);
    this.broadcastRoom(room);
  }

  /** A player's socket came back: resend everything they need. */
  reconnect(playerId) {
    const room = this.roomOf(playerId);
    if (!room) {
      this.send(playerId, 'room_updated', null);
      return false;
    }
    const p = room.players.get(playerId);
    const wasOffline = !p.connected;
    p.connected = true;
    p.disconnectedAt = null;
    if (room.hostId == null) room.hostId = playerId;
    if (wasOffline) this.toRoom(room, 'player_reconnected', { playerId, name: p.name }, playerId);
    this.broadcastRoom(room);
    if (room.match && room.status === 'playing') {
      this.send(playerId, 'match_snapshot', room.match.snapshotFor(playerId));
    }
    return true;
  }

  destroy(room) {
    room.match?.stop();
    for (const pid of room.players.keys()) {
      if (this.playerRoom.get(pid) === room.code) this.playerRoom.delete(pid);
    }
    this.rooms.delete(room.code);
  }

  /** Periodic cleanup: offline lobby players, absent hosts, abandoned rooms. */
  sweep() {
    const now = this.now();
    for (const room of [...this.rooms.values()]) {
      const players = [...room.players.values()];
      const anyoneOnline = players.some((p) => p.connected);

      if (!anyoneOnline) {
        room.emptySince = room.emptySince || now;
        if (now - room.emptySince > LIMITS.emptyRoomMs) {
          this.toRoom(room, 'match_error', { code: 'room_expired', message: 'This room expired.' });
          this.destroy(room);
          continue;
        }
      } else room.emptySince = null;

      let changed = false;
      if (room.status === 'lobby') {
        for (const p of players) {
          if (!p.connected && now - p.disconnectedAt > LIMITS.lobbyGraceMs) {
            this.unseat(room, p.id);
            this.toRoom(room, 'player_left', { playerId: p.id, name: p.name });
            changed = true;
          }
        }
        if (!room.players.size) {
          this.destroy(room);
          continue;
        }
      }
      const host = room.players.get(room.hostId);
      if (!host || (!host.connected && now - (host.disconnectedAt || now) > LIMITS.hostGraceMs)) {
        const before = room.hostId;
        this.reassignHost(room);
        if (room.hostId !== before) changed = true;
      }
      const idle = now - room.lastActivity;
      if (
        (room.status === 'lobby' && idle > LIMITS.lobbyIdleMs) ||
        (room.status === 'finished' && idle > LIMITS.finishedIdleMs)
      ) {
        this.toRoom(room, 'match_error', { code: 'room_expired', message: 'This room expired.' });
        this.destroy(room);
        continue;
      }
      if (changed) this.broadcastRoom(room);
    }
  }

  stats() {
    let playing = 0;
    for (const r of this.rooms.values()) if (r.status === 'playing') playing += 1;
    return { rooms: this.rooms.size, playing, players: this.playerRoom.size };
  }
}
