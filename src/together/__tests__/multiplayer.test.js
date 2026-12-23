/**
 * End to end over real sockets: 8 guests (4 couples) in one room, a full
 * three-round tournament with shortened timers, duplicate starts,
 * a mid-match disconnect and reconnect, and a rematch.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocket } from 'ws';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-that-is-long-enough-for-jwt-checks';

const { attachTogether } = await import('../socket.js');
const { issueGuestToken } = await import('../guestAuth.js');

const TIMING = {
  countdownS: 0.2,
  introS: 0.2,
  resultsS: 0.3,
  durations: { 'duo-dash': 1.2, 'kitchen-chaos': 0.8, 'partner-detective': 0.8 },
};

const startServer = async () => {
  const server = http.createServer();
  const together = attachTogether(server, { persist: null, timing: TIMING, enforceOrigin: false });
  await new Promise((r) => server.listen(0, r));
  return { server, together, port: server.address().port };
};

/** A test client: every message kept, with helpers to wait and to request. */
const connect = (port, token) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/together?token=${token}`);
    const client = { ws, log: [], waiters: [], seq: 0 };
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw);
      client.log.push(msg);
      client.waiters = client.waiters.filter((w) => {
        if (w.match(msg)) {
          w.resolve(msg);
          return false;
        }
        return true;
      });
    });
    client.waitFor = (t, pred = () => true, timeoutMs = 4000) => {
      const found = client.log.find((m) => m.t === t && pred(m.d));
      if (found) return Promise.resolve(found);
      return new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error(`timeout waiting for ${t}`)), timeoutMs);
        client.waiters.push({
          match: (m) => m.t === t && pred(m.d),
          resolve: (m) => {
            clearTimeout(timer);
            res(m);
          },
        });
      });
    };
    client.request = (t, d = {}) => {
      const id = (client.seq += 1);
      ws.send(JSON.stringify({ t, d, id }));
      return client.waitFor('ack', (a) => a.id === id).then((m) => m.d);
    };
    client.send = (t, d = {}) => ws.send(JSON.stringify({ t, d }));
    client.clear = () => {
      client.log = [];
    };
    ws.on('open', () => resolve(client));
    ws.on('error', reject);
  });

test('the socket refuses a missing or forged token', async () => {
  const { server, together, port } = await startServer();
  try {
    for (const token of ['', 'abc', issueGuestToken().token.slice(0, -2) + 'xx']) {
      await assert.rejects(connect(port, token));
    }
    // A token for the other socket path never works here either.
    await assert.rejects(connect(port, 'eyJhbGciOiJIUzI1NiJ9.e30.x'));
  } finally {
    together.close();
    server.close();
  }
});

test('four couples play a full tournament in real time', async () => {
  const { server, together, port } = await startServer();
  const tokens = Array.from({ length: 9 }, () => issueGuestToken());
  const clients = [];
  try {
    for (const tk of tokens.slice(0, 8)) clients.push(await connect(port, tk.token));
    const [h1, h2, c3, c4, c5, c6, c7, c8] = clients;

    // Couple 1: host creates, partner joins by team.
    const created = await h1.request('create_room', {
      name: 'Utkarsh',
      avatar: '🦊',
      teamName: 'Team Nura',
      maxCouples: 4,
      format: 'tournament',
    });
    assert.equal(created.ok, true);
    const { code, teamId } = created;
    assert.match(code, /^NURA-[A-Z2-9]{4}$/);
    assert.equal(
      (await h2.request('join_room', { code: code.toLowerCase(), name: 'Partner', teamId })).ok,
      true,
    );
    // Couples 2–4: one creates a couple in the room, the other joins it.
    const names = ['Lovebirds', 'Forever Us', 'Power Couple'];
    const pairs = [
      [c3, c4],
      [c5, c6],
      [c7, c8],
    ];
    for (let i = 0; i < pairs.length; i += 1) {
      const [x, y] = pairs[i];
      const j = await x.request('join_room', {
        code,
        name: `P${i}a`,
        teamName: names[i],
        newTeam: true,
      });
      assert.equal(j.ok, true, j.message);
      const k = await y.request('join_room', { code, name: `P${i}b`, teamId: j.teamId });
      assert.equal(k.ok, true, k.message);
    }

    // A ninth player can't squeeze in, and nobody joins a full couple.
    const extra = await connect(port, tokens[8].token);
    const refused = await extra.request('join_room', { code, name: 'Extra', newTeam: true });
    assert.equal(refused.error, 'room_full');
    assert.equal(
      (await extra.request('join_room', { code, name: 'Extra', teamId })).error,
      'team_full',
    );
    extra.ws.close();

    const lobby = await h1.waitFor(
      'room_updated',
      (r) => r && r.teams.length === 4 && r.teams.every((t) => t.players.every(Boolean)),
    );
    assert.equal(lobby.d.teams.flatMap((t) => t.players).length, 8);
    assert.equal(lobby.d.canStart.ok, false, 'not everyone is ready');

    // Only the host starts, and only once everyone is ready.
    assert.equal((await c3.request('start_match')).error, 'not_host');
    assert.equal((await h1.request('start_match')).error, 'cannot_start');
    for (const c of clients.slice(1)) assert.equal((await c.request('player_ready')).ok, true);

    // Double tap: two start requests at once create exactly one match.
    const [s1, s2] = await Promise.all([h1.request('start_match'), h1.request('start_match')]);
    assert.equal([s1, s2].filter((s) => s.ok).length, 1);
    assert.equal([s1, s2].filter((s) => !s.ok)[0].error, 'cannot_start');

    // Round 1: Duo Dash. Everybody gets the course and their own view.
    for (const c of clients) {
      const r = await c.waitFor('round_started', (d) => d.round === 0);
      assert.equal(r.d.game.id, 'duo-dash');
      assert.equal(r.d.setup.level.grid.length, 14);
    }
    await h1.waitFor('game_state_updated', (d) => d.round === 0);
    // Both partners of every couple move at the same time.
    for (const c of clients) c.send('game_input', { k: 'move', r: true });
    await new Promise((r) => setTimeout(r, 400));
    const lastView = (c) =>
      c.log.filter((m) => m.t === 'game_state_updated' && m.d.round === 0).at(-1).d.view;
    for (const c of clients) {
      const v = lastView(c);
      assert.ok(v.me.p[0][0] > 80 && v.me.p[1][0] > 120, 'both partners moved');
      assert.equal(v.rivals.length, 3, 'sees the three rival couples');
    }

    // A browser can't hand itself points.
    assert.equal((await h1.request('game_input', { k: 'score', points: 9999 })).error, 'bad_input');

    // c5 drops mid-round and comes back with the same token.
    c5.ws.close();
    await h1.waitFor('player_disconnected', (d) => d.playerId === tokens[4].playerId);
    const back = await connect(port, tokens[4].token);
    clients[4] = back;
    await back.waitFor('hello');
    const snap = await back.waitFor('match_snapshot');
    assert.equal(snap.d.phase, 'playing');
    assert.ok(snap.d.setup.level);
    await h1.waitFor('player_reconnected', (d) => d.playerId === tokens[4].playerId);

    // Rounds 2 and 3 follow on their own.
    for (const round of [0, 1, 2]) {
      await h1.waitFor('round_completed', (d) => d.round === round, 6000);
    }
    const rounds = h1.log.filter((m) => m.t === 'round_started').map((m) => m.d.game.id);
    assert.deepEqual(rounds, ['duo-dash', 'kitchen-chaos', 'partner-detective']);

    // Everyone sees the same final standings.
    const finals = await Promise.all(
      clients.map((c) => c.waitFor('match_completed', () => true, 6000)),
    );
    const first = JSON.stringify(finals[0].d.standings);
    for (const f of finals) assert.equal(JSON.stringify(f.d.standings), first);
    const standings = finals[0].d.standings;
    assert.equal(standings.length, 4);
    for (let i = 1; i < standings.length; i += 1) {
      assert.ok(standings[i - 1].total >= standings[i].total, 'sorted by total');
    }
    // Totals are the sum of the three server-scored rounds.
    const completed = h1.log.filter((m) => m.t === 'round_completed').map((m) => m.d);
    for (const row of standings) {
      const sum = completed.reduce(
        (s, rc) => s + rc.rows.find((r) => r.teamId === row.teamId).score,
        0,
      );
      assert.equal(row.total, sum);
    }
    const duo = completed[0].rows;
    assert.ok(
      duo.every((r) => r.score > 0),
      'moving right earned course progress',
    );

    // Rematch: back to the lobby with the same couples.
    assert.equal((await c3.request('request_rematch')).ok, true);
    const again = await h1.waitFor(
      'room_updated',
      (r) => r?.status === 'lobby' && r.rematchVotes.length === 1,
    );
    assert.equal(again.d.teams.length, 4);
    assert.equal(again.d.matchCount, 1);
  } finally {
    for (const c of clients) c.ws.close();
    together.close();
    server.close();
  }
});

test('a couple can play a single game alone; a half couple cannot start', async () => {
  const { server, together, port } = await startServer();
  const [a, b] = [issueGuestToken(), issueGuestToken()];
  const ca = await connect(port, a.token);
  const cb = await connect(port, b.token);
  try {
    const { code, teamId } = await ca.request('create_room', {
      name: 'A',
      format: 'single',
      gameId: 'duo-dash',
    });
    const blocked = await ca.request('start_match');
    assert.equal(blocked.error, 'cannot_start');
    assert.match(blocked.message, /waiting for a partner/);
    await cb.request('join_room', { code, name: 'B', teamId });
    await cb.request('player_ready');
    assert.equal((await ca.request('start_match')).ok, true);
    const r = await cb.waitFor('round_started');
    assert.equal(r.d.roundCount, 1);
    await ca.waitFor('match_completed', () => true, 5000);

    // Reactions reach the room; unknown ones are refused.
    assert.equal((await ca.request('send_reaction', { emoji: '❤️' })).ok, true);
    await cb.waitFor('reaction', (d) => d.emoji === '❤️');
    assert.equal((await ca.request('send_reaction', { emoji: '<script>' })).error, 'bad_reaction');
  } finally {
    ca.ws.close();
    cb.ws.close();
    together.close();
    server.close();
  }
});
