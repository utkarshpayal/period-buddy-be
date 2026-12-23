import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeName, normalizeRoomCode, generateRoomCode } from '../util.js';
import { buildLevel } from '../games/duoDashLevel.js';
import { createDuoDash } from '../games/duoDash.js';
import { TILE, JUMP_SPEED, GRAVITY, MOVE_SPEED } from '../games/duoDashPhysics.js';
import { createKitchenChaos } from '../games/kitchenChaos.js';
import { createPartnerDetective, buildScenes } from '../games/partnerDetective.js';
import { TAGS } from '../games/detectiveData.js';

const TEAMS = [
  { id: 't1', name: 'Team Nura', players: ['a1', 'a2'] },
  { id: 't2', name: 'Lovebirds', players: ['b1', 'b2'] },
];
const run = (game, seconds) => {
  for (let i = 0; i < Math.round(seconds / 0.05); i += 1) game.tick(0.05);
};

/* ─── util ─────────────────────────────────────────────── */

test('names are cleaned, capped and masked', () => {
  assert.equal(sanitizeName('  <b>Utkarsh</b>  '), 'bUtkarsh/b');
  assert.equal(sanitizeName('a\u0000b​c'), 'abc');
  assert.equal(sanitizeName('x'.repeat(40)).length, 20);
  assert.equal(sanitizeName('Team Fuck'), 'Team ****');
  assert.equal(sanitizeName(42), '');
  assert.equal(sanitizeName('   '), '');
});

test('room codes normalise from what people type', () => {
  assert.match(generateRoomCode(), /^NURA-[A-Z2-9]{4}$/);
  assert.equal(normalizeRoomCode('nura-82k9'), 'NURA-82K9');
  assert.equal(normalizeRoomCode(' 82K9 '), 'NURA-82K9');
  assert.equal(normalizeRoomCode('NURA 82K9'), 'NURA-82K9');
  assert.equal(normalizeRoomCode('NURA-82K'), null);
  assert.equal(normalizeRoomCode('NURA-O0I1'), null);
  assert.equal(normalizeRoomCode(null), null);
});

/* ─── Duo Dash ─────────────────────────────────────────── */

test('the course grid is rectangular and its gaps fit the jump', () => {
  const level = buildLevel();
  assert.equal(level.grid.length, level.height);
  for (const row of level.grid) assert.equal(row.length, level.width);
  // Plain pits must be jumpable; the bridge pit must not be.
  const reach = ((2 * JUMP_SPEED) / GRAVITY) * MOVE_SPEED;
  assert.ok(reach > 2 * TILE + 20, 'two-tile pits are jumpable');
  assert.ok(reach < 6 * TILE, 'the six-tile bridge pit is not');
  assert.ok(level.grid[8].includes('A') && level.grid[8].includes('B'));
});

test('duo dash: walking, a closed gate, a held plate and a teammate assist', () => {
  const game = createDuoDash({ teams: TEAMS });
  const team = game._state.get('t1');
  const [p1, p2] = team.players;
  run(game, 0.3);
  assert.ok(p1.onGround, 'spawns on the ground');

  // Put p1 just before gate A and walk right: the closed gate stops them.
  p1.x = 25 * TILE;
  game.input('a1', { k: 'move', r: true });
  run(game, 1);
  assert.ok(p1.x < 27 * TILE, 'gate blocks');

  // p2 stands on plate a (col 22): the gate opens and p1 walks through.
  p2.x = 22 * TILE + 6;
  run(game, 1.2);
  assert.ok(team.gates.A, 'plate opens gate');
  assert.ok(p1.x > 28 * TILE, 'walked through');
  assert.equal(team.assists, 1, 'assist counted');

  // Another couple's state is untouched.
  assert.equal(game._state.get('t2').gates.A, false);
});

test('duo dash: spikes respawn at the checkpoint, stars count once', () => {
  const game = createDuoDash({ teams: TEAMS });
  const team = game._state.get('t1');
  const p1 = team.players[0];
  run(game, 0.2);
  // Star at (9, 9) above the ledge at row 10.
  p1.x = 9 * TILE + 6;
  p1.y = 9 * TILE + 2;
  run(game, 0.1);
  assert.equal(team.stars, 1);
  run(game, 0.5);
  assert.equal(team.stars, 1);

  // Drop into the pit at col 17: spikes in row 13.
  const before = p1.deaths;
  p1.x = 17 * TILE + 6;
  p1.y = 11 * TILE;
  run(game, 1);
  assert.equal(p1.deaths, before + 1);
  assert.ok(p1.x < 10 * TILE, 'back at the spawn checkpoint');
});

test('duo dash: a lever raises the bridge only for a while', () => {
  const game = createDuoDash({ teams: TEAMS });
  const team = game._state.get('t1');
  const p1 = team.players[0];
  run(game, 0.2);
  p1.x = 47 * TILE + 6;
  p1.y = 11 * TILE + 4;
  run(game, 0.2);
  assert.equal(game.input('a1', { k: 'act' }).ok, true);
  run(game, 0.1);
  assert.ok(team.bridges.x);
  run(game, 3);
  assert.ok(!team.bridges.x, 'drops after the timer');
  // Far from any lever: refused.
  p1.x = 30 * TILE;
  assert.equal(game.input('a1', { k: 'act' }).ok, false);
});

test('duo dash: finishing together scores time bonus and ends early', () => {
  const game = createDuoDash({ teams: [TEAMS[0]], durationS: 75 });
  const team = game._state.get('t1');
  run(game, 0.2);
  for (const p of team.players) {
    p.x = 104 * TILE;
    p.y = 11 * TILE + 4;
  }
  game.input('a1', { k: 'move', r: true });
  game.input('a2', { k: 'move', r: true });
  run(game, 0.5);
  assert.ok(game.allDone());
  const r = game.results().t1;
  assert.ok(r.stats.finished);
  assert.ok(r.score >= 150 * 2 + 200, `score ${r.score}`);
});

test('duo dash: frozen couples cannot move', () => {
  const game = createDuoDash({ teams: TEAMS });
  run(game, 0.2);
  game.freeze('t1', 3);
  assert.equal(game.input('a1', { k: 'move', r: true }).ok, false);
  const x = game._state.get('t1').players[0].x;
  run(game, 1);
  assert.equal(game._state.get('t1').players[0].x, x);
});

/* ─── Kitchen Chaos ────────────────────────────────────── */

test('kitchen: a cheeseburger needs both partners and the counter', () => {
  const game = createKitchenChaos({ teams: TEAMS, seed: 7 });
  run(game, 13); // first orders: juice (1.5s) then cheeseburger (~11s)
  const k = game._state.get('t1');
  assert.ok(k.orders.length >= 1);

  // The chef can't reach the pantry; the prep cook can't grill.
  assert.equal(
    game.input('a2', { k: 'take', from: 'pantry', item: 'bun' }).error,
    'not_your_station',
  );
  game.input('a1', { k: 'take', from: 'pantry', item: 'patty' });
  assert.equal(game.input('a1', { k: 'put', to: 'grill', slot: 0 }).error, 'not_your_station');

  const pass = (item, slot) => {
    if (item) assert.equal(game.input('a1', { k: 'take', from: 'pantry', item }).ok, true);
    assert.equal(game.input('a1', { k: 'put', to: 'counter', slot }).ok, true);
    assert.equal(game.input('a2', { k: 'take', from: 'counter', slot }).ok, true);
  };
  pass(null, 0); // patty already in hand
  game.input('a2', { k: 'put', to: 'grill', slot: 0 });
  run(game, 3.2);
  game.input('a2', { k: 'take', from: 'grill', slot: 0 });
  assert.equal(k.hands[1], 'patty_cooked');
  game.input('a2', { k: 'put', to: 'plate' });
  pass('bun', 1);
  game.input('a2', { k: 'put', to: 'plate' });
  pass('cheese', 2);
  game.input('a2', { k: 'put', to: 'plate' });

  const order = k.orders.find((o) => o.recipe === 'cheeseburger');
  assert.ok(order, 'a cheeseburger order is waiting');
  const res = game.input('a2', { k: 'serve', orderId: order.id });
  assert.equal(res.result, 'served');
  assert.ok(res.points > 60);
  assert.equal(k.handoffs, 3);
  assert.equal(k.served, 1);
});

test('kitchen: "use" picks up or puts down from the server’s own view of the hand', () => {
  const game = createKitchenChaos({ teams: TEAMS, seed: 7 });
  run(game, 0.1);
  const k = game._state.get('t1');
  game.input('a1', { k: 'take', from: 'pantry', item: 'cheese' });
  assert.equal(game.input('a1', { k: 'use', station: 'counter', slot: 2 }).ok, true);
  assert.equal(k.counter[2].item, 'cheese');
  assert.equal(game.input('a2', { k: 'use', station: 'counter', slot: 2 }).ok, true);
  assert.equal(k.hands[1], 'cheese');
  assert.equal(game.input('a2', { k: 'use', station: 'trash' }).ok, true);
  assert.equal(k.hands[1], null);
  assert.equal(game.input('a2', { k: 'use', station: 'trash' }).error, 'hands_empty');
});

test('kitchen: chopping, juicing, a wrong dish and an expired order', () => {
  const game = createKitchenChaos({ teams: TEAMS, seed: 7 });
  run(game, 2);
  const k = game._state.get('t1');
  const juiceOrder = k.orders.find((o) => o.recipe === 'orange_juice');
  assert.ok(juiceOrder);

  game.input('a1', { k: 'take', from: 'pantry', item: 'orange' });
  game.input('a1', { k: 'put', to: 'board' });
  for (let i = 0; i < 3; i += 1) game.input('a1', { k: 'chop' });
  game.input('a1', { k: 'take', from: 'board' });
  assert.equal(k.hands[0], 'orange', 'three chops is not enough');
  game.input('a1', { k: 'put', to: 'board' });
  for (let i = 0; i < 4; i += 1) game.input('a1', { k: 'chop' });
  game.input('a1', { k: 'take', from: 'board' });
  assert.equal(k.hands[0], 'orange_chopped');
  game.input('a1', { k: 'put', to: 'counter', slot: 0 });
  game.input('a2', { k: 'take', from: 'counter', slot: 0 });
  game.input('a2', { k: 'put', to: 'juicer' });
  assert.equal(game.input('a2', { k: 'take', from: 'juicer' }).error, 'not_ready');
  run(game, 2.1);
  game.input('a2', { k: 'take', from: 'juicer' });
  assert.equal(k.hands[1], 'orange_juice');

  // Serve the juice to the wrong order type if one exists, else the right one.
  const res = game.input('a2', { k: 'serve', orderId: juiceOrder.id });
  assert.equal(res.result, 'served');

  // Wrong dish: a bare bun as a cheeseburger.
  run(game, 10);
  const burger = k.orders.find((o) => o.recipe === 'cheeseburger');
  game.input('a1', { k: 'take', from: 'pantry', item: 'bun' });
  game.input('a1', { k: 'put', to: 'counter', slot: 1 });
  game.input('a2', { k: 'take', from: 'counter', slot: 1 });
  game.input('a2', { k: 'put', to: 'plate' });
  const before = k.score;
  assert.equal(game.input('a2', { k: 'serve', orderId: burger.id }).result, 'wrong');
  assert.equal(k.score, before - 15);
  assert.equal(k.streak, 0);

  // Let everything else expire.
  run(game, 60);
  assert.ok(k.expired >= 1);
  assert.ok(game.results().t1.score >= 0, 'final score never negative');
});

/* ─── Partner Detective ────────────────────────────────── */

test('detective: every clue has exactly one matching object, for many seeds', () => {
  for (let seed = 1; seed < 300; seed += 1) {
    for (const scene of buildScenes(seed)) {
      const ids = new Set(scene.objects.map((o) => o.id));
      assert.equal(ids.size, scene.objects.length, 'no duplicates');
      for (const clue of scene.clues) {
        assert.ok(TAGS[clue.tag], `known tag ${clue.tag}`);
        assert.ok(ids.has(clue.answer));
      }
      const tags = scene.clues.map((c) => c.tag);
      assert.equal(new Set(tags).size, tags.length);
      for (const tag of tags) {
        // Objects in the scene that share this clue's tag: exactly one.
        const holders = scene.objects.filter((o) => buildScenesTagLookup(o.id).includes(tag));
        assert.equal(holders.length, 1, `seed ${seed} tag ${tag}`);
      }
    }
  }
});

// Library lookup kept local so the test checks the data, not the builder.
import { OBJECTS } from '../games/detectiveData.js';
const buildScenesTagLookup = (id) => OBJECTS.find((o) => o.id === id).tags;

test('detective: the seeker never sees the clue, the guide never sees the scene', () => {
  const game = createPartnerDetective({ teams: TEAMS, seed: 3 });
  game.tick(0.05);
  const seeker = game.viewFor('a1').me;
  const guide = game.viewFor('a2').me;
  assert.ok(Array.isArray(seeker.objects) && seeker.objects.length === 10);
  assert.equal(seeker.clue, undefined);
  assert.equal(typeof guide.clue, 'string');
  assert.equal(guide.objects, undefined);
  assert.equal(JSON.stringify(seeker).includes('answer'), false);
  assert.equal(JSON.stringify(guide).includes('answer'), false);
});

test('detective: mark, confirm, wrong answers lock and cost points', () => {
  const game = createPartnerDetective({ teams: TEAMS, seed: 3 });
  game.tick(0.05);
  const d = game._state.get('t1');
  const scene = game._scenes[0];
  const answer = scene.clues[0].answer;
  const wrongObj = scene.objects.find((o) => o.id !== answer).id;

  assert.equal(game.input('a2', { k: 'mark', obj: answer }).error, 'not_your_job');
  assert.equal(game.input('a1', { k: 'confirm' }).error, 'not_your_job');
  assert.equal(game.input('a2', { k: 'confirm' }).error, 'nothing_marked');

  game.input('a1', { k: 'mark', obj: wrongObj });
  assert.equal(game.input('a2', { k: 'confirm' }).result, 'wrong');
  assert.equal(d.score, -25);
  game.input('a1', { k: 'mark', obj: answer });
  assert.equal(game.input('a2', { k: 'confirm' }).error, 'locked');
  run(game, 1.6);
  const res = game.input('a2', { k: 'confirm' });
  assert.equal(res.result, 'correct');
  assert.equal(d.solved, 1);
  assert.equal(d.clue, 1);

  // Hints unlock with time.
  assert.equal(game.viewFor('a2').me.hints.length, 0);
  run(game, 7.1);
  assert.equal(game.viewFor('a2').me.hints.length, 1);
  run(game, 6);
  assert.equal(game.viewFor('a2').me.hints.length, 2);
});

test('detective: solving every clue finishes the couple early', () => {
  const game = createPartnerDetective({ teams: [TEAMS[0]], seed: 11 });
  game.tick(0.05);
  for (const scene of game._scenes) {
    for (const clue of scene.clues) {
      game.input('a1', { k: 'mark', obj: clue.answer });
      assert.equal(game.input('a2', { k: 'confirm' }).result, 'correct');
    }
  }
  assert.ok(game.allDone());
  const r = game.results().t1;
  assert.equal(r.stats.solved, r.stats.totalClues);
  assert.equal(r.highlight, 'Solved every case');
});
