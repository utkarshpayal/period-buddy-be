/**
 * Couple Kitchen Chaos: a co-op order rush. Partner 1 is the Prep cook
 * (pantry, chopping board), partner 2 the Chef (grill, oven, juicer,
 * plating, serving). The only way to pass food is the shared counter, so
 * every dish needs both. Orders arrive on the same seeded schedule for every
 * couple; the server checks every action and every served plate.
 */
import { createRng, pick } from '../util.js';

export const KITCHEN_CHAOS = {
  id: 'kitchen-chaos',
  title: 'Couple Kitchen Chaos',
  durationS: 70,
};

export const PANTRY = [
  'bun',
  'patty',
  'lettuce',
  'tomato',
  'cheese',
  'bread',
  'dough',
  'sauce',
  'orange',
  'apple',
];
const CHOPPABLE = { lettuce: 1, tomato: 1, orange: 1, apple: 1 };
const PIZZA_PARTS = ['dough', 'sauce', 'cheese'];
const JUICE_OF = { orange_chopped: 'orange_juice', apple_chopped: 'apple_juice' };

export const RECIPES = {
  burger: {
    label: 'Burger',
    items: ['bun', 'patty_cooked', 'lettuce_chopped', 'tomato_chopped'],
    points: 80,
    timeS: 48,
  },
  cheeseburger: {
    label: 'Cheeseburger',
    items: ['bun', 'patty_cooked', 'cheese'],
    points: 60,
    timeS: 40,
  },
  sandwich: {
    label: 'Sandwich',
    items: ['bread', 'cheese', 'lettuce_chopped', 'tomato_chopped'],
    points: 70,
    timeS: 44,
  },
  pizza: { label: 'Pizza', items: ['pizza'], points: 70, timeS: 42 },
  orange_juice: { label: 'Orange juice', items: ['orange_juice'], points: 40, timeS: 28 },
  apple_juice: { label: 'Apple juice', items: ['apple_juice'], points: 40, timeS: 28 },
};

const CHOP_TAPS = 4;
const PATTY_COOK_S = 3;
const PATTY_BURN_S = 10;
const PIZZA_BAKE_S = 4;
const PIZZA_BURN_S = 12;
const JUICE_S = 2;
const MAX_ACTIVE_ORDERS = 4;
const PLATE_MAX = 5;
const PENALTY_WRONG = -15;
const PENALTY_EXPIRED = -20;

const ROLE = ['prep', 'chef'];
const STATION_ROLES = {
  pantry: ['prep'],
  board: ['prep'],
  counter: ['prep', 'chef'],
  grill: ['chef'],
  oven: ['chef'],
  juicer: ['chef'],
  plate: ['chef'],
  trash: ['prep', 'chef'],
};

/** Arrival times and recipes for the round, shared by every couple. */
const buildSchedule = (seed, durationS) => {
  const rng = createRng(seed);
  const weights = [
    'burger',
    'burger',
    'cheeseburger',
    'cheeseburger',
    'sandwich',
    'pizza',
    'pizza',
    'orange_juice',
    'apple_juice',
  ];
  const out = [];
  let at = 1.5;
  let n = 0;
  // The first two are always quick ones, so couples learn the kitchen.
  const opening = ['orange_juice', 'cheeseburger'];
  while (at < durationS - 8) {
    n += 1;
    out.push({
      n,
      at,
      recipe: opening[n - 1] || pick(rng, weights),
      golden: n % 5 === 0,
    });
    const progress = at / durationS;
    at += 9 - 4 * progress + rng() * 2;
  }
  return out;
};

const sameItems = (a, b) => {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((v, i) => v === sb[i]);
};

export const createKitchenChaos = ({ teams, seed, durationS = KITCHEN_CHAOS.durationS }) => {
  let t = 0;
  let frozen = {};
  const schedule = buildSchedule(seed, durationS);
  const state = new Map();
  const playerTeam = new Map();

  for (const team of teams) {
    state.set(team.id, {
      hands: [null, null],
      board: null, // { item, chops }
      counter: [null, null, null], // { item, by }
      grill: [null, null], // { start }
      oven: { items: [], bakeStart: null },
      juicer: null, // { item, start }
      plate: [],
      orders: [],
      nextOrder: 0,
      score: 0,
      streak: 0,
      bestStreak: 0,
      served: 0,
      wrong: 0,
      expired: 0,
      handoffs: 0,
      golden: 0,
      lastEvent: null,
    });
    team.players.forEach((pid, i) => playerTeam.set(pid, { teamId: team.id, idx: i }));
  }

  const grillItem = (slot) => {
    const cooked = t - slot.start;
    if (cooked >= PATTY_BURN_S) return 'burnt';
    if (cooked >= PATTY_COOK_S) return 'patty_cooked';
    return 'patty';
  };
  const ovenItem = (oven) => {
    if (oven.bakeStart == null) return null;
    const baked = t - oven.bakeStart;
    if (baked >= PIZZA_BURN_S) return 'burnt';
    if (baked >= PIZZA_BAKE_S) return 'pizza';
    return 'baking';
  };
  const juicerItem = (j) => (t - j.start >= JUICE_S ? JUICE_OF[j.item] : 'juicing');

  const event = (k, text, points = 0) => {
    k.lastEvent = { id: (k.lastEvent?.id || 0) + 1, text, points };
  };

  const advanceOrders = (k) => {
    for (const order of k.orders) {
      if (!order.done && t >= order.expires) {
        order.done = 'expired';
        k.expired += 1;
        k.streak = 0;
        k.score += PENALTY_EXPIRED;
        event(k, `${RECIPES[order.recipe].label} order walked out`, PENALTY_EXPIRED);
      }
    }
    k.orders = k.orders.filter((o) => !o.done);
    while (
      k.nextOrder < schedule.length &&
      schedule[k.nextOrder].at <= t &&
      k.orders.length < MAX_ACTIVE_ORDERS
    ) {
      const s = schedule[k.nextOrder];
      k.orders.push({
        id: s.n,
        recipe: s.recipe,
        golden: s.golden,
        start: t,
        expires: t + RECIPES[s.recipe].timeS,
      });
      k.nextOrder += 1;
    }
  };

  const serve = (k, orderId, idx) => {
    const order = k.orders.find((o) => o.id === orderId && !o.done);
    if (!order) return { ok: false, error: 'no_such_order' };
    const hand = k.hands[idx];
    let dish;
    if (k.plate.length) dish = k.plate;
    else if (hand) dish = [hand];
    else return { ok: false, error: 'nothing_to_serve' };

    const recipe = RECIPES[order.recipe];
    if (k.plate.length) k.plate = [];
    else k.hands[idx] = null;

    if (!sameItems(dish, recipe.items)) {
      k.wrong += 1;
      k.streak = 0;
      k.score += PENALTY_WRONG;
      event(k, `Wrong dish for the ${recipe.label}!`, PENALTY_WRONG);
      return { ok: true, result: 'wrong' };
    }
    const left = Math.max(0, order.expires - t) / recipe.timeS;
    const combo = 1 + 0.25 * Math.min(k.streak, 4);
    let points = Math.round((recipe.points + left * 30) * combo);
    if (order.golden) {
      points *= 2;
      k.golden += 1;
    }
    order.done = 'served';
    k.orders = k.orders.filter((o) => !o.done);
    k.served += 1;
    k.streak += 1;
    k.bestStreak = Math.max(k.bestStreak, k.streak);
    k.score += points;
    event(
      k,
      `${recipe.label} served${order.golden ? ' · golden ×2' : ''}${combo > 1 ? ` · combo ×${combo}` : ''}`,
      points,
    );
    return { ok: true, result: 'served', points };
  };

  const act = (k, idx, msg) => {
    // "use" a station: put down if holding something, else pick up. The
    // server decides, so quick taps never act on a stale view of the hand.
    if (msg.k === 'use') {
      if (k.hands[idx]) return act(k, idx, { k: 'put', to: msg.station, slot: msg.slot });
      if (msg.station === 'trash') return { ok: false, error: 'hands_empty' };
      return act(k, idx, { k: 'take', from: msg.station, slot: msg.slot, item: msg.item });
    }
    const role = ROLE[idx];
    const station = msg.k === 'take' ? msg.from : msg.k === 'put' ? msg.to : null;
    if (station && !STATION_ROLES[station]?.includes(role)) {
      return { ok: false, error: 'not_your_station' };
    }
    const hand = k.hands[idx];
    const slot = Number.isInteger(msg.slot) ? msg.slot : 0;

    switch (msg.k) {
      case 'take': {
        if (hand) return { ok: false, error: 'hands_full' };
        let item;
        if (msg.from === 'pantry') {
          if (!PANTRY.includes(msg.item)) return { ok: false, error: 'bad_item' };
          item = msg.item;
        } else if (msg.from === 'board') {
          if (!k.board) return { ok: false, error: 'empty' };
          item = k.board.chops >= CHOP_TAPS ? `${k.board.item}_chopped` : k.board.item;
          k.board = null;
        } else if (msg.from === 'counter') {
          const c = k.counter[slot];
          if (slot < 0 || slot >= k.counter.length || !c) return { ok: false, error: 'empty' };
          item = c.item;
          if (c.by !== idx) k.handoffs += 1;
          k.counter[slot] = null;
        } else if (msg.from === 'grill') {
          const g = k.grill[slot];
          if (slot < 0 || slot >= k.grill.length || !g) return { ok: false, error: 'empty' };
          item = grillItem(g);
          k.grill[slot] = null;
        } else if (msg.from === 'oven') {
          const ready = ovenItem(k.oven);
          if (ready === 'baking') return { ok: false, error: 'not_ready' };
          if (ready) {
            item = ready;
            k.oven = { items: [], bakeStart: null };
          } else if (k.oven.items.length) {
            item = k.oven.items.pop();
          } else return { ok: false, error: 'empty' };
        } else if (msg.from === 'juicer') {
          if (!k.juicer) return { ok: false, error: 'empty' };
          const ready = juicerItem(k.juicer);
          if (ready === 'juicing') return { ok: false, error: 'not_ready' };
          item = ready;
          k.juicer = null;
        } else if (msg.from === 'plate') {
          if (!k.plate.length) return { ok: false, error: 'empty' };
          item = k.plate.pop();
        } else return { ok: false, error: 'bad_station' };
        k.hands[idx] = item;
        return { ok: true };
      }

      case 'put': {
        if (!hand) return { ok: false, error: 'hands_empty' };
        if (msg.to === 'board') {
          if (k.board) return { ok: false, error: 'occupied' };
          if (!CHOPPABLE[hand]) return { ok: false, error: 'cannot_chop' };
          k.board = { item: hand, chops: 0 };
        } else if (msg.to === 'counter') {
          if (slot < 0 || slot >= k.counter.length || k.counter[slot]) {
            return { ok: false, error: 'occupied' };
          }
          k.counter[slot] = { item: hand, by: idx };
        } else if (msg.to === 'grill') {
          if (slot < 0 || slot >= k.grill.length || k.grill[slot]) {
            return { ok: false, error: 'occupied' };
          }
          if (hand !== 'patty') return { ok: false, error: 'cannot_grill' };
          k.grill[slot] = { start: t };
        } else if (msg.to === 'oven') {
          if (k.oven.bakeStart != null) return { ok: false, error: 'occupied' };
          if (!PIZZA_PARTS.includes(hand) || k.oven.items.includes(hand)) {
            return { ok: false, error: 'cannot_bake' };
          }
          k.oven.items.push(hand);
          if (PIZZA_PARTS.every((p) => k.oven.items.includes(p))) k.oven.bakeStart = t;
        } else if (msg.to === 'juicer') {
          if (k.juicer) return { ok: false, error: 'occupied' };
          if (!JUICE_OF[hand]) return { ok: false, error: 'cannot_juice' };
          k.juicer = { item: hand, start: t };
        } else if (msg.to === 'plate') {
          if (k.plate.length >= PLATE_MAX) return { ok: false, error: 'plate_full' };
          k.plate.push(hand);
        } else if (msg.to === 'trash') {
          // Binned.
        } else return { ok: false, error: 'bad_station' };
        k.hands[idx] = null;
        return { ok: true };
      }

      case 'chop':
        if (role !== 'prep') return { ok: false, error: 'not_your_station' };
        if (!k.board || k.board.chops >= CHOP_TAPS) return { ok: false, error: 'nothing_to_chop' };
        k.board.chops += 1;
        return { ok: true };

      case 'clear_plate':
        if (role !== 'chef') return { ok: false, error: 'not_your_station' };
        k.plate = [];
        return { ok: true };

      case 'serve':
        if (role !== 'chef') return { ok: false, error: 'not_your_station' };
        if (!Number.isInteger(msg.orderId)) return { ok: false, error: 'bad_input' };
        return serve(k, msg.orderId, idx);

      default:
        return { ok: false, error: 'bad_input' };
    }
  };

  const ms = (s) => Math.max(0, Math.round(s * 1000));

  return {
    meta: KITCHEN_CHAOS,
    dirty: true,

    setup(playerId) {
      const seat = playerTeam.get(playerId);
      return {
        role: seat ? ROLE[seat.idx] : null,
        slot: seat ? seat.idx : null,
        pantry: PANTRY,
        recipes: RECIPES,
        chopTaps: CHOP_TAPS,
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
      for (const k of state.values()) {
        const before = k.orders.length + k.nextOrder;
        advanceOrders(k);
        if (k.orders.length + k.nextOrder !== before) this.dirty = true;
      }
      // Timers on stations change every tick; a few updates a second is
      // plenty for progress bars the browser animates between.
      this._acc = (this._acc || 0) + dt;
      if (this._acc >= 0.25) {
        this._acc = 0;
        this.dirty = true;
      }
    },

    freeze(teamId, seconds) {
      frozen = { ...frozen, [teamId]: t + seconds };
      this.dirty = true;
    },

    allDone: () => false,

    liveScores() {
      const out = {};
      for (const [teamId, k] of state) out[teamId] = k.score;
      return out;
    },

    viewFor(playerId) {
      const seat = playerTeam.get(playerId);
      const k = seat && state.get(seat.teamId);
      if (!k) return { me: null };
      return {
        me: {
          t: ms(t),
          hands: k.hands,
          board: k.board,
          counter: k.counter.map((c) => (c ? c.item : null)),
          grill: k.grill.map((g) => (g ? { item: grillItem(g), cookedMs: ms(t - g.start) } : null)),
          oven: {
            items: k.oven.items,
            state: ovenItem(k.oven),
            bakedMs: k.oven.bakeStart == null ? 0 : ms(t - k.oven.bakeStart),
          },
          juicer: k.juicer ? { item: juicerItem(k.juicer), doneMs: ms(t - k.juicer.start) } : null,
          plate: k.plate,
          orders: k.orders.map((o) => ({
            id: o.id,
            recipe: o.recipe,
            golden: o.golden,
            leftMs: ms(o.expires - t),
            totalMs: ms(RECIPES[o.recipe].timeS),
          })),
          score: k.score,
          streak: k.streak,
          served: k.served,
          event: k.lastEvent,
          frozen: ms((frozen[seat.teamId] || 0) - t),
        },
        timings: {
          pattyCookMs: PATTY_COOK_S * 1000,
          pattyBurnMs: PATTY_BURN_S * 1000,
          pizzaBakeMs: PIZZA_BAKE_S * 1000,
          pizzaBurnMs: PIZZA_BURN_S * 1000,
          juiceMs: JUICE_S * 1000,
        },
      };
    },

    results() {
      const out = {};
      for (const [teamId, k] of state) {
        out[teamId] = {
          score: Math.max(0, k.score),
          stats: {
            served: k.served,
            wrong: k.wrong,
            expired: k.expired,
            bestCombo: k.bestStreak,
            handoffs: k.handoffs,
            golden: k.golden,
          },
          highlight:
            k.bestStreak >= 3
              ? `${k.bestStreak} orders in a row`
              : `${k.served} order${k.served === 1 ? '' : 's'} served`,
        };
      }
      return out;
    },

    _state: state,
  };
};
