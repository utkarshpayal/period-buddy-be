/**
 * One tournament: countdown → for each round (intro → play → results) →
 * final standings. Runs the current game's simulation on a fixed tick and
 * sends each player only their own view. Every point comes from the game
 * engines; nothing a browser sends is taken as a score.
 */
import { GAMES } from './games/index.js';
import { randomSeed } from './util.js';

export const TICK_MS = 50;
export const DEFAULT_TIMING = {
  countdownS: 3,
  introS: 5,
  resultsS: 7,
  // Per-round play time overrides (tests shorten these).
  durations: {},
};
const FREEZE_S = 3;
const FREEZE_IMMUNITY_S = 10;
const SCORE_PUSH_MS = 500;

export class Match {
  /**
   * @param {object} opts
   * @param {Array<{id,name,color,players:string[]}>} opts.teams complete couples, 2 players each
   * @param {string[]} opts.rounds game ids in order
   * @param {number} [opts.seed] fixed seed (daily challenge); random otherwise
   * @param {(playerId: string, type: string, data: object) => void} opts.send
   * @param {(result: object) => void} opts.onComplete
   * @param {object} [opts.timing]
   */
  constructor({ teams, rounds, seed, send, onComplete, timing = {}, now = () => Date.now() }) {
    this.teams = teams;
    this.rounds = rounds;
    this.baseSeed = seed ?? randomSeed();
    this.send = send;
    this.onComplete = onComplete;
    this.timing = { ...DEFAULT_TIMING, ...timing };
    this.now = now;
    this.phase = 'idle';
    this.roundIndex = -1;
    this.game = null;
    this.totals = Object.fromEntries(teams.map((t) => [t.id, 0]));
    this.roundResults = [];
    this.freezeUsed = new Set();
    this.immuneUntil = {};
    this.timer = null;
    this.lastScorePush = 0;
    this.playerIds = teams.flatMap((t) => t.players);
  }

  broadcast(type, data) {
    for (const pid of this.playerIds) this.send(pid, type, data);
  }

  start() {
    const startsAt = this.now() + this.timing.countdownS * 1000;
    this.phase = 'countdown';
    this.phaseEndsAt = startsAt;
    this.broadcast('match_countdown', { seconds: this.timing.countdownS, startsAt });
    this.broadcast('match_started', {
      rounds: this.rounds.map((id) => ({ id, title: GAMES[id].meta.title })),
      teams: this.teams.map(({ id, name, color }) => ({ id, name, color })),
    });
    this.lastTick = this.now();
    this.timer = setInterval(() => this.loop(), TICK_MS);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  loop() {
    const now = this.now();
    const dt = Math.min(0.2, (now - this.lastTick) / 1000);
    this.lastTick = now;
    try {
      if (this.phase === 'countdown' && now >= this.phaseEndsAt) this.beginRound(0);
      else if (this.phase === 'intro' && now >= this.phaseEndsAt) this.beginPlay();
      else if (this.phase === 'playing') {
        this.game.tick(dt);
        this.pushViews();
        if (now >= this.phaseEndsAt || this.game.allDone()) this.endRound();
      } else if (this.phase === 'results' && now >= this.phaseEndsAt) {
        if (this.roundIndex + 1 < this.rounds.length) this.beginRound(this.roundIndex + 1);
        else this.finish();
      }
    } catch (err) {
      // A game bug must not take the process down; end the match cleanly.
      this.stop();
      this.phase = 'error';
      this.broadcast('match_error', { code: 'match_failed', message: 'This match hit a problem.' });
      this.onComplete?.({ error: err });
    }
  }

  beginRound(index) {
    this.roundIndex = index;
    const gameId = this.rounds[index];
    const def = GAMES[gameId];
    const durationS = this.timing.durations[gameId] ?? def.meta.durationS;
    this.game = def.create({
      teams: this.teams,
      seed: (this.baseSeed + index * 7919) >>> 0,
      durationS,
    });
    this.durationS = durationS;
    this.phase = 'intro';
    const introEndsAt = this.now() + this.timing.introS * 1000;
    this.phaseEndsAt = introEndsAt;
    this.playEndsAt = introEndsAt + durationS * 1000;
    for (const pid of this.playerIds) {
      this.send(pid, 'round_started', {
        round: index,
        roundCount: this.rounds.length,
        game: { id: gameId, title: def.meta.title, durationS },
        introEndsAt,
        endsAt: this.playEndsAt,
        setup: this.game.setup(pid),
        totals: this.totals,
      });
    }
  }

  beginPlay() {
    this.phase = 'playing';
    this.phaseEndsAt = this.playEndsAt;
    this.game.dirty = true;
    this.pushViews();
  }

  pushViews() {
    const now = this.now();
    if (this.game.dirty) {
      this.game.dirty = false;
      for (const pid of this.playerIds) {
        this.send(pid, 'game_state_updated', {
          round: this.roundIndex,
          view: this.game.viewFor(pid),
        });
      }
    }
    if (now - this.lastScorePush >= SCORE_PUSH_MS) {
      this.lastScorePush = now;
      this.broadcast('score_updated', {
        round: this.roundIndex,
        live: this.game.liveScores(),
        totals: this.totals,
      });
    }
  }

  endRound() {
    const results = this.game.results();
    const rows = this.teams.map((team) => {
      const r = results[team.id] || { score: 0, stats: {}, highlight: '' };
      this.totals[team.id] += r.score;
      return { teamId: team.id, score: r.score, stats: r.stats, highlight: r.highlight };
    });
    rows.sort((a, b) => b.score - a.score);
    rows.forEach((row, i) => {
      row.rank = i > 0 && row.score === rows[i - 1].score ? rows[i - 1].rank : i + 1;
      row.total = this.totals[row.teamId];
    });
    this.roundResults.push({ gameId: this.rounds[this.roundIndex], rows });
    this.phase = 'results';
    const last = this.roundIndex + 1 >= this.rounds.length;
    this.phaseEndsAt =
      this.now() + (last ? Math.min(3, this.timing.resultsS) : this.timing.resultsS) * 1000;
    this.broadcast('round_completed', {
      round: this.roundIndex,
      gameId: this.rounds[this.roundIndex],
      rows,
      nextAt: this.phaseEndsAt,
      last,
    });
    this.broadcast('leaderboard_updated', { standings: this.standings() });
  }

  standings() {
    const rows = this.teams.map((t) => ({
      teamId: t.id,
      name: t.name,
      color: t.color,
      total: this.totals[t.id],
    }));
    rows.sort((a, b) => b.total - a.total);
    rows.forEach((row, i) => {
      row.rank = i > 0 && row.total === rows[i - 1].total ? rows[i - 1].rank : i + 1;
    });
    return rows;
  }

  finish() {
    this.stop();
    this.phase = 'finished';
    const standings = this.standings();
    // A tie at the top has no single winner.
    const top = standings.filter((r) => r.rank === 1);
    const winnerTeamId = top.length === 1 ? top[0].teamId : null;
    const result = { standings, winnerTeamId, rounds: this.roundResults };
    this.result = result;
    this.onComplete?.(result);
  }

  /** Inputs while a round is live; everything else is refused. */
  input(playerId, msg) {
    if (this.phase !== 'playing') return { ok: false, error: 'not_playing' };
    return this.game.input(playerId, msg);
  }

  /**
   * Freeze: once per match, a couple can freeze the couple directly above
   * them in the overall standings for a few seconds. The leader has nobody
   * to freeze, and a frozen couple can't be frozen again for a while.
   */
  usePowerup(playerId, kind) {
    if (kind !== 'freeze') return { ok: false, error: 'unknown_powerup' };
    if (this.phase !== 'playing') return { ok: false, error: 'not_playing' };
    const team = this.teams.find((t) => t.players.includes(playerId));
    if (!team) return { ok: false, error: 'not_playing' };
    if (this.freezeUsed.has(team.id)) return { ok: false, error: 'already_used' };
    const live = this.game.liveScores();
    const ranked = this.teams
      .map((t) => ({ id: t.id, name: t.name, score: this.totals[t.id] + (live[t.id] || 0) }))
      .sort((a, b) => b.score - a.score);
    const myIndex = ranked.findIndex((r) => r.id === team.id);
    const target = ranked
      .slice(0, myIndex)
      .reverse()
      .find((r) => r.score > ranked[myIndex].score);
    if (!target) return { ok: false, error: 'no_target' };
    const nowS = this.now() / 1000;
    if ((this.immuneUntil[target.id] || 0) > nowS) return { ok: false, error: 'target_immune' };
    this.freezeUsed.add(team.id);
    this.immuneUntil[target.id] = nowS + FREEZE_S + FREEZE_IMMUNITY_S;
    this.game.freeze(target.id, FREEZE_S);
    this.broadcast('powerup_used', {
      kind,
      byTeamId: team.id,
      targetTeamId: target.id,
      seconds: FREEZE_S,
    });
    return { ok: true, targetTeamId: target.id };
  }

  /** Everything a (re)connecting player needs to rebuild their screen. */
  snapshotFor(playerId) {
    const team = this.teams.find((t) => t.players.includes(playerId));
    return {
      phase: this.phase,
      round: this.roundIndex,
      rounds: this.rounds.map((id) => ({ id, title: GAMES[id].meta.title })),
      phaseEndsAt: this.phaseEndsAt,
      endsAt: this.playEndsAt,
      game:
        this.game && this.roundIndex >= 0
          ? {
              id: this.rounds[this.roundIndex],
              title: GAMES[this.rounds[this.roundIndex]].meta.title,
              durationS: this.durationS,
            }
          : null,
      setup: this.game ? this.game.setup(playerId) : null,
      view: this.game && this.phase === 'playing' ? this.game.viewFor(playerId) : null,
      totals: this.totals,
      roundResults: this.roundResults,
      standings: this.standings(),
      freezeAvailable: team ? !this.freezeUsed.has(team.id) : false,
      result: this.result || null,
    };
  }
}
