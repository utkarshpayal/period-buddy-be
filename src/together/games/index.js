/**
 * Every Nura Together mini-game, by id. A game is a factory
 * `({ teams, seed, durationS }) => game` returning an object with:
 *
 *   meta                { id, title, durationS }
 *   dirty               true when viewFor() would return something new
 *   setup(playerId)     static data for that player (level, role…)
 *   input(playerId, m)  validate and apply one input → { ok, error? }
 *   tick(dt)            advance the simulation by dt seconds
 *   freeze(teamId, s)   ignore that team's inputs for s seconds
 *   allDone()           every team finished early
 *   liveScores()        { teamId: points so far }
 *   viewFor(playerId)   what that player's screen needs now
 *   results()           { teamId: { score, stats, highlight } }
 *
 * The match engine knows nothing else about a game, so adding one is a new
 * file plus a line here.
 */
import { createDuoDash, DUO_DASH } from './duoDash.js';
import { createKitchenChaos, KITCHEN_CHAOS } from './kitchenChaos.js';
import { createPartnerDetective, PARTNER_DETECTIVE } from './partnerDetective.js';

export const GAMES = {
  [DUO_DASH.id]: { meta: DUO_DASH, create: createDuoDash },
  [KITCHEN_CHAOS.id]: { meta: KITCHEN_CHAOS, create: createKitchenChaos },
  [PARTNER_DETECTIVE.id]: { meta: PARTNER_DETECTIVE, create: createPartnerDetective },
};

export const TOURNAMENT_ORDER = [DUO_DASH.id, KITCHEN_CHAOS.id, PARTNER_DETECTIVE.id];

/** The day's challenge game, the same for everyone on an IST calendar day. */
export const dailyChallenge = (date = new Date()) => {
  const ist = new Date(date.getTime() + 5.5 * 3600 * 1000);
  const dayKey = ist.toISOString().slice(0, 10);
  const dayNumber = Math.floor(ist.getTime() / 86400000);
  const gameId = TOURNAMENT_ORDER[dayNumber % TOURNAMENT_ORDER.length];
  // Same seed all day, so every couple faces the same orders or scenes.
  let seed = 0;
  for (const ch of dayKey) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  return { dayKey, gameId, seed: seed || 1, title: GAMES[gameId].meta.title };
};
