/**
 * Two scripted partners play the whole Duo Dash course using only the
 * inputs a browser can send (move / jump / act). Proves the course can be
 * finished, and only by cooperating: a lone runner can't pass a gate or the
 * timed bridge.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDuoDash } from '../games/duoDash.js';
import { buildLevel } from '../games/duoDashLevel.js';
import { TILE, PLAYER_W, PLAYER_H, isSolidCell, platformOffset } from '../games/duoDashPhysics.js';

const level = buildLevel();
const plat = level.platforms[0];
const col = (p) => (p.x + PLAYER_W / 2) / TILE;

/** A bot that walks toward `goalCol`, hopping walls, pits and spikes. */
const makeBot = (game, id, team, idx) => {
  let last = null;
  const send = (msg) => game.input(id, msg);
  return {
    p: () => team.players[idx],
    walk(goalCol) {
      const p = team.players[idx];
      const c = col(p);
      const dir = Math.abs(c - goalCol) < 0.15 ? 0 : c < goalCol ? 1 : -1;
      const key = `${dir}`;
      if (key !== last) {
        send({ k: 'move', l: dir < 0, r: dir > 0 });
        last = key;
      }
      if (dir === 0 || !p.onGround) return dir === 0;
      const aheadX = dir > 0 ? p.x + PLAYER_W + 10 : p.x - 10;
      const ac = Math.floor(aheadX / TILE);
      const feetRow = Math.floor((p.y + PLAYER_H - 1) / TILE);
      const wall = isSolidCell(level, team, ac, feetRow);
      const pit = !isSolidCell(level, team, ac, feetRow + 1);
      const spikes = level.grid[feetRow]?.[ac] === '^' || level.grid[feetRow]?.[ac + dir] === '^';
      if (wall || pit || spikes) send({ k: 'jump' });
      return false;
    },
    stop() {
      if (last !== '0') send({ k: 'move', l: false, r: false });
      last = '0';
    },
    jump: () => send({ k: 'jump' }),
    act: () => send({ k: 'act' }),
  };
};

test('two cooperating players can finish the course', () => {
  const game = createDuoDash({ teams: [{ id: 't', players: ['p1', 'p2'] }], durationS: 300 });
  const team = game._state.get('t');
  const a = makeBot(game, 'p1', team, 0);
  const b = makeBot(game, 'p2', team, 1);
  let t = 0;
  const step = () => {
    game.tick(0.05);
    t += 0.05;
  };
  const until = (cond, label, limit = 40) => {
    const end = t + limit;
    while (!cond()) {
      assert.ok(
        t < end,
        `stuck: ${label} (a at col ${col(a.p()).toFixed(1)}, b at ${col(b.p()).toFixed(1)})`,
      );
      step();
    }
  };

  // Gate A: B holds the near plate, A walks through and holds the far one.
  until(() => b.walk(22.5) & a.walk(26), 'reach gate A');
  assert.ok(team.gates.A);
  until(() => a.walk(31.5), 'A through gate A');
  b.stop();
  until(() => b.walk(30) && a.walk(31.5), 'B through gate A');
  assert.ok(team.assists >= 2, 'both gate passes were assists');

  // Timed bridge: A pulls the near lever repeatedly while B crosses, then B
  // pulls the far lever for A.
  until(() => a.walk(47.4) & b.walk(55), 'reach the near lever');
  let pull = 0;
  until(() => {
    if ((pull += 1) % 10 === 0) a.act();
    return b.walk(68.4);
  }, 'B over the bridge');
  pull = 0;
  until(() => {
    if ((pull += 1) % 10 === 0) b.act();
    return a.walk(69.5);
  }, 'A over the bridge');

  // Moving platform, one at a time: board when it's home, leave at the far end.
  for (const bot of [a, b]) {
    until(() => bot.walk(73.4), 'wait at the platform');
    until(() => platformOffset(plat, game._t()) < 4, 'platform home');
    bot.walk(75.5);
    bot.jump();
    until(() => bot.p().platform === 0, 'land on the platform', 3);
    bot.stop();
    until(() => platformOffset(plat, game._t()) > 5.7 * TILE, 'ride to the far end', 5);
    bot.walk(87);
    bot.jump();
    until(() => bot.walk(87), 'step off onto the far side', 5);
    bot.stop();
  }

  // Gate B, then the finish.
  until(() => a.walk(88.5) & b.walk(92), 'reach gate B');
  until(() => b.walk(97.5), 'B through gate B');
  a.stop();
  until(() => a.walk(96) && b.walk(97.5), 'A through gate B');
  until(() => (a.walk(107), b.walk(107), game.allDone()), 'both finish');

  const r = game.results().t;
  assert.ok(r.stats.finished);
  assert.equal(
    team.players.reduce((s, p) => s + p.deaths, 0),
    0,
    'no deaths on the clean run',
  );
  assert.ok(r.score > 500, `score ${r.score}`);
});

test('a lone player cannot get past gate A', () => {
  const game = createDuoDash({ teams: [{ id: 't', players: ['p1', 'p2'] }], durationS: 300 });
  const team = game._state.get('t');
  const a = makeBot(game, 'p1', team, 0);
  for (let i = 0; i < 400; i += 1) {
    a.walk(40);
    game.tick(0.05);
  }
  assert.ok(col(team.players[0]) < 27, 'stopped at the gate');
});

test('a lone player cannot beat the timed bridge', () => {
  const game = createDuoDash({ teams: [{ id: 't', players: ['p1', 'p2'] }], durationS: 300 });
  const team = game._state.get('t');
  const p = team.players[0];
  p.x = 47 * TILE + 6;
  p.y = 11 * TILE + 4;
  p.checkpoint = { x: p.x, y: p.y };
  const a = makeBot(game, 'p1', team, 0);
  game.tick(0.05);
  a.act();
  for (let i = 0; i < 100; i += 1) {
    a.walk(68);
    game.tick(0.05);
  }
  assert.ok(p.deaths >= 1 || col(p) < 61, 'fell or never made it');
});
