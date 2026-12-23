/**
 * Partner Detective: split-information puzzle. Partner 1 (the Seeker) sees
 * the scene but not the clue; partner 2 (the Guide) sees the clue and hints
 * but not the scene. The Seeker marks an object, the Guide locks it in. All
 * couples get the same seeded scenes; the answers never leave the server.
 */
import { createRng, shuffle, pick } from '../util.js';
import { OBJECTS, TAGS, SCENES, LEVELS } from './detectiveData.js';

export const PARTNER_DETECTIVE = {
  id: 'partner-detective',
  title: 'Partner Detective',
  durationS: 75,
};

const CLUE_S = 20;
const AREA_HINT_S = 7;
const LETTER_HINT_S = 13;
const WRONG_LOCK_S = 1.5;
const BONUS_STAR_S = 6;
const POINTS = { base: 60, perSecondLeft: 3, perStreak: 10, wrong: -25, skip: -5 };

const ROLE = ['seeker', 'guide'];

/** Same scenes for every couple in the round. Exported for tests. */
export const buildScenes = (seed) => {
  const rng = createRng(seed);
  return LEVELS.map((lvl, i) => {
    const pool = shuffle(rng, OBJECTS);
    const targets = [];
    const usedTags = new Set();
    const chosenTags = new Set();
    for (const obj of pool) {
      if (targets.length >= lvl.clues) break;
      if (obj.tags.some((tg) => usedTags.has(tg))) continue;
      const options = obj.tags.filter((tg) => !chosenTags.has(tg));
      if (!options.length) continue;
      const tag = pick(rng, options);
      targets.push({ obj, tag });
      usedTags.add(tag);
      obj.tags.forEach((tg) => chosenTags.add(tg));
    }
    const picked = new Set(targets.map((tg) => tg.obj.id));
    const distractors = pool
      .filter((o) => !picked.has(o.id) && !o.tags.some((tg) => usedTags.has(tg)))
      .slice(0, lvl.objects - targets.length);

    // Jittered grid so objects never overlap.
    const cols = 6;
    const rows = 4;
    const cells = shuffle(
      rng,
      Array.from({ length: cols * rows }, (_, k) => k),
    );
    const placed = shuffle(rng, [...targets.map((tg) => tg.obj), ...distractors]);
    const objects = placed.map((o, k) => {
      const cell = cells[k];
      const cx = (cell % cols) + 0.5;
      const cy = Math.floor(cell / cols) + 0.5;
      return {
        id: o.id,
        e: o.e,
        name: o.name,
        x: Math.round(((cx + (rng() - 0.5) * 0.5) / cols) * 1000) / 10,
        y: Math.round(((cy + (rng() - 0.5) * 0.5) / rows) * 1000) / 10,
        r: Math.round((rng() - 0.5) * 40),
        s: lvl.size,
      };
    });
    // A bonus star (extra clue time) in the later scenes, in a free cell.
    let bonus = null;
    if (i > 0) {
      const cell = cells[placed.length];
      bonus = {
        x: Math.round((((cell % cols) + 0.5) / cols) * 1000) / 10,
        y: Math.round(((Math.floor(cell / cols) + 0.5) / rows) * 1000) / 10,
      };
    }
    return {
      ...SCENES[i],
      phrasing: lvl.phrasing,
      objects,
      bonus,
      clues: targets.map((tg) => ({ answer: tg.obj.id, tag: tg.tag })),
    };
  });
};

const areaOf = (o) => {
  const v = o.y < 40 ? 'top' : o.y > 60 ? 'bottom' : 'middle';
  const h = o.x < 36 ? 'left' : o.x > 64 ? 'right' : 'centre';
  if (v === 'middle' && h === 'centre') return 'right in the middle';
  if (v === 'middle') return `on the ${h}`;
  if (h === 'centre') return `${v}, in the centre`;
  return `${v} ${h}`;
};

// The round clock is the match engine's; clues have their own timers.
export const createPartnerDetective = ({ teams, seed }) => {
  let t = 0;
  let frozen = {};
  const scenes = buildScenes(seed);
  const state = new Map();
  const playerTeam = new Map();

  for (const team of teams) {
    state.set(team.id, {
      scene: 0,
      clue: 0,
      clueStart: 0,
      clueBonus: 0,
      bonusUsed: false,
      mark: null,
      found: new Set(),
      lockUntil: 0,
      streak: 0,
      bestStreak: 0,
      solved: 0,
      wrong: 0,
      skipped: 0,
      score: 0,
      doneT: null,
      lastEvent: null,
    });
    team.players.forEach((pid, i) => playerTeam.set(pid, { teamId: team.id, idx: i }));
  }

  const totalClues = scenes.reduce((s, sc) => s + sc.clues.length, 0);
  const event = (d, text, points = 0, kind = 'info') => {
    d.lastEvent = { id: (d.lastEvent?.id || 0) + 1, text, points, kind };
  };

  const nextClue = (d) => {
    d.mark = null;
    d.clue += 1;
    d.clueStart = t;
    d.clueBonus = 0;
    if (d.clue >= scenes[d.scene].clues.length) {
      d.scene += 1;
      d.clue = 0;
      d.found = new Set();
      d.bonusUsed = false;
      if (d.scene >= scenes.length) d.doneT = t;
    }
  };

  const clueLeft = (d) => CLUE_S + d.clueBonus - (t - d.clueStart);

  const act = (d, idx, msg) => {
    if (d.doneT != null) return { ok: false, error: 'finished' };
    const scene = scenes[d.scene];
    const clue = scene.clues[d.clue];
    const role = ROLE[idx];
    switch (msg.k) {
      case 'mark': {
        if (role !== 'seeker') return { ok: false, error: 'not_your_job' };
        if (msg.obj === 'bonus') {
          if (!scene.bonus || d.bonusUsed) return { ok: false, error: 'no_bonus' };
          d.bonusUsed = true;
          d.clueBonus += BONUS_STAR_S;
          event(d, `Bonus star: +${BONUS_STAR_S}s on this clue`, 0, 'bonus');
          return { ok: true };
        }
        if (!scene.objects.some((o) => o.id === msg.obj) || d.found.has(msg.obj)) {
          return { ok: false, error: 'bad_object' };
        }
        d.mark = msg.obj;
        return { ok: true };
      }
      case 'confirm': {
        if (role !== 'guide') return { ok: false, error: 'not_your_job' };
        if (!d.mark) return { ok: false, error: 'nothing_marked' };
        if (d.lockUntil > t) return { ok: false, error: 'locked' };
        if (d.mark === clue.answer) {
          const points =
            POINTS.base +
            Math.round(Math.max(0, clueLeft(d)) * POINTS.perSecondLeft) +
            d.streak * POINTS.perStreak;
          d.score += points;
          d.streak += 1;
          d.bestStreak = Math.max(d.bestStreak, d.streak);
          d.solved += 1;
          d.found.add(d.mark);
          event(
            d,
            `Found it! ${d.streak > 1 ? `${d.streak} in a row` : ''}`.trim(),
            points,
            'good',
          );
          nextClue(d);
          return { ok: true, result: 'correct', points };
        }
        d.score += POINTS.wrong;
        d.streak = 0;
        d.wrong += 1;
        d.lockUntil = t + WRONG_LOCK_S;
        d.mark = null;
        event(d, 'Not that one!', POINTS.wrong, 'bad');
        return { ok: true, result: 'wrong' };
      }
      case 'reject':
        if (role !== 'guide') return { ok: false, error: 'not_your_job' };
        d.mark = null;
        return { ok: true };
      case 'skip':
        if (role !== 'guide') return { ok: false, error: 'not_your_job' };
        d.score += POINTS.skip;
        d.streak = 0;
        d.skipped += 1;
        event(d, 'Clue skipped', POINTS.skip, 'info');
        nextClue(d);
        return { ok: true };
      default:
        return { ok: false, error: 'bad_input' };
    }
  };

  return {
    meta: PARTNER_DETECTIVE,
    dirty: true,

    setup(playerId) {
      const seat = playerTeam.get(playerId);
      return {
        role: seat ? ROLE[seat.idx] : null,
        slot: seat ? seat.idx : null,
        scenes: scenes.length,
        totalClues,
        clueSeconds: CLUE_S,
      };
    },

    input(playerId, msg) {
      const seat = playerTeam.get(playerId);
      if (!seat) return { ok: false, error: 'not_playing' };
      if ((frozen[seat.teamId] || 0) > t) return { ok: false, error: 'frozen' };
      const res = act(state.get(seat.teamId), seat.idx, msg || {});
      if (res.ok) this.dirty = true;
      return res;
    },

    tick(dt) {
      t += dt;
      for (const d of state.values()) {
        if (d.doneT != null) continue;
        if (clueLeft(d) <= 0) {
          d.streak = 0;
          event(d, 'Time’s up on that clue', 0, 'info');
          nextClue(d);
          this.dirty = true;
        }
      }
      this._acc = (this._acc || 0) + dt;
      if (this._acc >= 0.5) {
        this._acc = 0;
        this.dirty = true;
      }
    },

    freeze(teamId, seconds) {
      frozen = { ...frozen, [teamId]: t + seconds };
      this.dirty = true;
    },

    allDone() {
      for (const d of state.values()) if (d.doneT == null) return false;
      return true;
    },

    liveScores() {
      const out = {};
      for (const [teamId, d] of state) out[teamId] = d.score;
      return out;
    },

    viewFor(playerId) {
      const seat = playerTeam.get(playerId);
      const d = seat && state.get(seat.teamId);
      if (!d) return { me: null };
      const rivals = [...state.entries()]
        .filter(([id]) => id !== seat.teamId)
        .map(([id, r]) => ({ id, solved: r.solved, done: r.doneT != null }));
      const common = {
        score: d.score,
        streak: d.streak,
        solved: d.solved,
        totalClues,
        event: d.lastEvent,
        done: d.doneT != null,
        frozen: Math.max(0, Math.round(((frozen[seat.teamId] || 0) - t) * 1000)),
      };
      if (d.doneT != null) return { me: { ...common }, rivals };

      const scene = scenes[d.scene];
      const clue = scene.clues[d.clue];
      const elapsed = t - d.clueStart;
      const markedObj = d.mark && scene.objects.find((o) => o.id === d.mark);
      const base = {
        ...common,
        scene: { index: d.scene, title: scene.title, bg: scene.bg },
        clueNo: d.clue + 1,
        clueCount: scene.clues.length,
        clueLeftMs: Math.max(0, Math.round(clueLeft(d) * 1000)),
        lockedMs: Math.max(0, Math.round((d.lockUntil - t) * 1000)),
        mark: markedObj ? { id: markedObj.id, e: markedObj.e, name: markedObj.name } : null,
      };
      if (ROLE[seat.idx] === 'seeker') {
        return {
          me: {
            ...base,
            objects: scene.objects.map(({ id, e, x, y, r, s }) => ({
              id,
              e,
              x,
              y,
              r,
              s,
              found: d.found.has(id),
            })),
            bonus: scene.bonus && !d.bonusUsed ? scene.bonus : null,
          },
          rivals,
        };
      }
      const answer = scene.objects.find((o) => o.id === clue.answer);
      const hints = [];
      if (elapsed >= AREA_HINT_S) hints.push(`It’s ${areaOf(answer)}.`);
      if (elapsed >= LETTER_HINT_S) hints.push(`Its name starts with “${answer.name[0]}”.`);
      return {
        me: {
          ...base,
          clue: TAGS[clue.tag][scene.phrasing],
          hints,
          objectCount: scene.objects.length,
        },
        rivals,
      };
    },

    results() {
      const out = {};
      let best = null;
      for (const [teamId, d] of state) {
        out[teamId] = {
          score: Math.max(0, d.score),
          stats: {
            solved: d.solved,
            totalClues,
            wrong: d.wrong,
            skipped: d.skipped,
            bestStreak: d.bestStreak,
            finished: d.doneT != null,
          },
        };
        if (!best || d.solved > best.solved) best = { teamId, solved: d.solved };
      }
      for (const [teamId, r] of Object.entries(out)) {
        r.highlight =
          r.stats.bestStreak >= 3
            ? `${r.stats.bestStreak} clues in a row`
            : `${r.stats.solved} of ${totalClues} clues solved`;
        if (best?.teamId === teamId && r.stats.solved === totalClues)
          r.highlight = 'Solved every case';
      }
      return out;
    },

    _state: state,
    _scenes: scenes,
  };
};
