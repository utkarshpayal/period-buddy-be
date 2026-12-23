/**
 * Duo Dash: a co-op platformer race. Each couple runs its own copy of the
 * course; gates open only while a partner stands on a plate and bridges rise
 * only while a partner keeps pulling a lever, so neither partner can finish
 * alone. The server runs all physics; browsers send held keys and presses.
 */
import { buildLevel, BRIDGE_S } from './duoDashLevel.js';
import {
  TILE,
  PLAYER_W,
  PLAYER_H,
  BOOST_MULT,
  JUMP_BUFFER_S,
  stepPlayer,
  cellsUnder,
} from './duoDashPhysics.js';

const SUBSTEPS = 3;
const BOOST_S = 3;
const SHIELD_S = 6;
const INVULN_S = 1;

const POINTS = {
  star: 10,
  heart: 30,
  assist: 20,
  death: -10,
  finisher: 150,
  bothFinished: 200,
  perSecondLeft: 4,
  progressMax: 250,
};

export const DUO_DASH = {
  id: 'duo-dash',
  title: 'Duo Dash',
  durationS: 75,
};

const LEVEL = buildLevel();

const newPlayer = (id, spawn) => ({
  id,
  x: spawn.x,
  y: spawn.y,
  vx: 0,
  vy: 0,
  onGround: false,
  coyote: 0,
  jumpBuffer: 0,
  platform: null,
  facing: 1,
  input: { l: false, r: false },
  checkpoint: { ...spawn },
  deaths: 0,
  finished: false,
  finishT: null,
  boostUntil: 0,
  shieldUntil: 0,
  invulnUntil: 0,
  bestX: spawn.x,
});

export const createDuoDash = ({ teams, durationS = DUO_DASH.durationS }) => {
  const level = LEVEL;
  let t = 0;
  let frozen = {};

  const state = new Map();
  const playerTeam = new Map();
  for (const team of teams) {
    state.set(team.id, {
      players: team.players.map((pid, i) => newPlayer(pid, level.spawn[i])),
      gates: { A: false, B: false },
      bridges: { x: false, y: false },
      bridgeUntil: { x: 0, y: 0 },
      bridgeBy: { x: null, y: null },
      collected: new Set(),
      stars: 0,
      hearts: 0,
      assists: 0,
      assistKeys: new Set(),
      doneT: null,
    });
    team.players.forEach((pid, i) => playerTeam.set(pid, { teamId: team.id, idx: i }));
  }

  const cellAt = (c, r) => (r >= 0 && r < level.height ? level.grid[r][c] : '.');

  const die = (p) => {
    p.x = p.checkpoint.x;
    p.y = p.checkpoint.y;
    p.vx = 0;
    p.vy = 0;
    p.platform = null;
    p.deaths += 1;
    p.invulnUntil = t + INVULN_S;
  };

  const onPlate = (p, letter) =>
    !p.finished && cellsUnder(p, 2).some(([c, r]) => cellAt(c, r) === letter);

  const updateMechanisms = (team) => {
    for (const gate of ['A', 'B']) {
      const plate = gate.toLowerCase();
      team.gates[gate] = team.players.some((p) => onPlate(p, plate));
    }
    for (const b of ['x', 'y']) team.bridges[b] = team.bridgeUntil[b] > t;
  };

  const awardAssist = (team, key) => {
    if (team.assistKeys.has(key)) return;
    team.assistKeys.add(key);
    team.assists += 1;
  };

  const stepTeam = (teamId, team, dt) => {
    updateMechanisms(team);
    team.players.forEach((p, idx) => {
      if (p.finished) return;
      const partner = team.players[1 - idx];
      const isFrozen = (frozen[teamId] || 0) > t;
      const input = isFrozen ? { l: false, r: false } : p.input;
      const prevCenter = p.x + PLAYER_W / 2;
      stepPlayer(level, team, p, input, dt, t, p.boostUntil > t ? BOOST_MULT : 1);
      const center = p.x + PLAYER_W / 2;

      // Walked through a gate their partner is holding open.
      for (const gate of ['A', 'B']) {
        if (!team.gates[gate]) continue;
        const col = level.grid[8].indexOf(gate);
        const gx = col * TILE + TILE / 2;
        if (prevCenter < gx && center >= gx && onPlate(partner, gate.toLowerCase())) {
          awardAssist(team, `gate:${gate}:${idx}`);
        }
      }

      // Fell off the world, or touched spikes without a shield.
      if (p.y > level.height * TILE) {
        die(p);
        return;
      }
      const cells = cellsUnder(p, 4);
      const spiked = cells.some(([c, r]) => cellAt(c, r) === '^');
      if (spiked && p.shieldUntil <= t && p.invulnUntil <= t) {
        die(p);
        return;
      }

      // Crossing a bridge a partner raised.
      if (p.onGround) {
        const below = cellAt(Math.floor(center / TILE), Math.floor((p.y + PLAYER_H + 1) / TILE));
        if ((below === 'x' || below === 'y') && team.bridgeBy[below] === 1 - idx) {
          awardAssist(team, `bridge:${below}:${idx}`);
        }
      }

      for (const [c, r] of cellsUnder(p, 2)) {
        const ch = cellAt(c, r);
        const key = `${c},${r}`;
        if ('*h>s'.includes(ch) && !team.collected.has(key)) {
          team.collected.add(key);
          if (ch === '*') team.stars += 1;
          else if (ch === 'h') team.hearts += 1;
          else if (ch === '>') p.boostUntil = t + BOOST_S;
          else if (ch === 's') p.shieldUntil = t + SHIELD_S;
        } else if (ch === 'C') {
          p.checkpoint = { x: c * TILE + 6, y: 11 * TILE + 4 };
        } else if (ch === 'F' && !p.finished) {
          p.finished = true;
          p.finishT = t;
          p.vx = 0;
          p.vy = 0;
        }
      }
      p.bestX = Math.max(p.bestX, p.x);
    });
    if (team.doneT == null && team.players.every((p) => p.finished)) team.doneT = t;
  };

  const progressOf = (team) => {
    const total = team.players.reduce(
      (sum, p) => sum + Math.min(1, (p.finished ? level.finishX : p.bestX) / level.finishX),
      0,
    );
    return total / team.players.length;
  };

  const scoreOf = (team, final = false) => {
    let score =
      team.stars * POINTS.star +
      team.hearts * POINTS.heart +
      team.assists * POINTS.assist +
      team.players.reduce((s, p) => s + p.deaths * POINTS.death, 0);
    score += team.players.filter((p) => p.finished).length * POINTS.finisher;
    if (team.doneT != null) {
      score += POINTS.bothFinished + Math.round((durationS - team.doneT) * POINTS.perSecondLeft);
    } else if (final) {
      score += Math.round(progressOf(team) * POINTS.progressMax);
    }
    return Math.max(0, score);
  };

  return {
    meta: DUO_DASH,
    dirty: true,

    setup(playerId) {
      const seat = playerTeam.get(playerId);
      return {
        level: {
          width: level.width,
          height: level.height,
          grid: level.grid,
          platforms: level.platforms,
          tile: TILE,
          finishX: level.finishX,
        },
        slot: seat ? seat.idx : null,
        bridgeSeconds: BRIDGE_S,
      };
    },

    input(playerId, msg) {
      const seat = playerTeam.get(playerId);
      if (!seat) return { ok: false, error: 'not_playing' };
      const team = state.get(seat.teamId);
      const p = team.players[seat.idx];
      if (p.finished) return { ok: true };
      if ((frozen[seat.teamId] || 0) > t) return { ok: false, error: 'frozen' };
      switch (msg?.k) {
        case 'move':
          p.input = { l: msg.l === true, r: msg.r === true };
          return { ok: true };
        case 'jump':
          p.jumpBuffer = JUMP_BUFFER_S;
          return { ok: true };
        case 'act': {
          // Within reach: the player's box grown by 8px on every side.
          const lever = cellsUnder(p, -8)
            .map(([c, r]) => cellAt(c, r))
            .find((ch) => ch === '1' || ch === '2');
          if (!lever) return { ok: false, error: 'nothing_here' };
          const bridge = level.leverBridge[lever];
          team.bridgeUntil[bridge] = t + BRIDGE_S;
          team.bridgeBy[bridge] = seat.idx;
          return { ok: true };
        }
        default:
          return { ok: false, error: 'bad_input' };
      }
    },

    tick(dt) {
      const sub = dt / SUBSTEPS;
      for (let i = 0; i < SUBSTEPS; i += 1) {
        t += sub;
        for (const [teamId, team] of state) stepTeam(teamId, team, sub);
      }
      this.dirty = true;
    },

    freeze(teamId, seconds) {
      frozen = { ...frozen, [teamId]: t + seconds };
      const team = state.get(teamId);
      if (team) for (const p of team.players) p.input = { l: false, r: false };
    },

    allDone() {
      for (const team of state.values()) if (team.doneT == null) return false;
      return true;
    },

    liveScores() {
      const out = {};
      for (const [teamId, team] of state) out[teamId] = scoreOf(team);
      return out;
    },

    /** One compact view per team; both partners get the same one. */
    viewFor(playerId) {
      const seat = playerTeam.get(playerId);
      const round = (v) => Math.round(v);
      const rivals = [];
      let mine = null;
      for (const [teamId, team] of state) {
        if (seat && teamId === seat.teamId) {
          mine = {
            t: Math.round(t * 1000),
            p: team.players.map((p) => [
              round(p.x),
              round(p.y),
              p.facing,
              (p.onGround ? 1 : 0) |
                (p.finished ? 2 : 0) |
                (p.boostUntil > t ? 4 : 0) |
                (p.shieldUntil > t ? 8 : 0) |
                (p.invulnUntil > t ? 16 : 0),
              round(p.vx),
              round(p.vy),
            ]),
            g: Object.keys(team.gates).filter((k) => team.gates[k]),
            b: Object.fromEntries(
              Object.entries(team.bridgeUntil).map(([k, until]) => [
                k,
                Math.max(0, Math.round((until - t) * 1000)),
              ]),
            ),
            c: [...team.collected],
            stars: team.stars,
            hearts: team.hearts,
            assists: team.assists,
            deaths: team.players.reduce((s, p) => s + p.deaths, 0),
            frozen: Math.max(0, Math.round(((frozen[teamId] || 0) - t) * 1000)),
            progress: Math.round(progressOf(team) * 100),
          };
        } else {
          rivals.push({
            id: teamId,
            p: team.players.map((p) => [round(p.x), round(p.y)]),
            progress: Math.round(progressOf(team) * 100),
            done: team.doneT != null,
          });
        }
      }
      return { me: mine, rivals };
    },

    results() {
      const out = {};
      let fastest = null;
      for (const [teamId, team] of state) {
        out[teamId] = {
          score: scoreOf(team, true),
          stats: {
            finished: team.doneT != null,
            time: team.doneT != null ? Math.round(team.doneT * 10) / 10 : null,
            stars: team.stars,
            hearts: team.hearts,
            assists: team.assists,
            deaths: team.players.reduce((s, p) => s + p.deaths, 0),
            progress: Math.round(progressOf(team) * 100),
          },
        };
        if (team.doneT != null && (fastest == null || team.doneT < fastest.time)) {
          fastest = { teamId, time: team.doneT };
        }
      }
      for (const [teamId, r] of Object.entries(out)) {
        const s = r.stats;
        r.highlight =
          fastest?.teamId === teamId
            ? `Fastest finish: ${s.time}s`
            : s.finished
              ? `Finished together in ${s.time}s`
              : `${s.progress}% of the course`;
      }
      return out;
    },

    /** Test hooks: a team's simulation state and the game clock. */
    _state: state,
    _t: () => t,
  };
};
