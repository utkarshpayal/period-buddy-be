/**
 * Nura Together persistence: finished-match results, couple XP and win
 * streaks, and the leaderboards. Everything here is written from the match
 * engine's own scores; no endpoint accepts a score from a client.
 */
import mongoose from 'mongoose';
import TogetherCouple from '../models/TogetherCouple.js';
import TogetherResult from '../models/TogetherResult.js';
import logger from '../utils/logger.js';
import { dailyChallenge } from './games/index.js';

const dbReady = () => mongoose.connection?.readyState === 1;

/** Level from XP: 300 XP for level 2, each level a little more. */
export const levelFor = (xp) => {
  let level = 1;
  let need = 300;
  let left = xp;
  while (left >= need) {
    left -= need;
    level += 1;
    need = Math.round(need * 1.2);
  }
  return { level, intoLevel: left, nextLevelAt: need };
};

const IST_MS = 5.5 * 3600 * 1000;

/** Start of the current IST day / week (Monday), or null for all time. */
export const periodStart = (period, now = new Date()) => {
  if (period !== 'daily' && period !== 'weekly') return null;
  const ist = new Date(now.getTime() + IST_MS);
  ist.setUTCHours(0, 0, 0, 0);
  if (period === 'weekly') ist.setUTCDate(ist.getUTCDate() - ((ist.getUTCDay() + 6) % 7));
  return new Date(ist.getTime() - IST_MS);
};

/**
 * Store one finished match. Returns `{ [coupleKey]: stats }` for the winner
 * screen, or null when the database isn't connected.
 */
export const persistMatch = async (summary) => {
  if (!dbReady()) return null;
  const teamCount = summary.teams.length;
  const out = {};
  await TogetherResult.insertMany(
    summary.teams.map((t) => ({
      matchId: summary.matchId,
      format: summary.format,
      gameId: summary.gameId,
      dayKey: summary.dayKey,
      coupleKey: t.coupleKey,
      teamName: t.name,
      playerNames: t.playerNames,
      score: t.total,
      rank: t.rank,
      teamCount,
      won: t.won,
      xp: t.xp,
    })),
  );
  for (const t of summary.teams) {
    const couple =
      (await TogetherCouple.findOne({ coupleKey: t.coupleKey })) ||
      new TogetherCouple({ coupleKey: t.coupleKey, memberIds: t.playerIds, teamName: t.name });
    couple.teamName = t.name;
    couple.playerNames = t.playerNames;
    couple.memberIds = t.playerIds;
    couple.xp += t.xp;
    couple.matches += 1;
    // Streaks count only real head-to-heads, not a couple playing alone.
    if (teamCount > 1) {
      if (t.won) {
        couple.wins += 1;
        couple.currentWinStreak += 1;
        couple.bestWinStreak = Math.max(couple.bestWinStreak, couple.currentWinStreak);
      } else couple.currentWinStreak = 0;
    }
    couple.lastPlayedAt = new Date();
    await couple.save();
    out[t.teamId] = {
      xpGained: t.xp,
      xp: couple.xp,
      ...levelFor(couple.xp),
      wins: couple.wins,
      matches: couple.matches,
      winStreak: couple.currentWinStreak,
      bestWinStreak: couple.bestWinStreak,
    };
  }
  return out;
};

/** Wrapper for the room manager: never throws, logs failures. */
export const persistSafely = async (summary) => {
  try {
    return await persistMatch(summary);
  } catch (err) {
    logger.error('together_persist_failed', { error: err.message });
    return null;
  }
};

/**
 * Leaderboards. `board`:
 *   tournament (default): couples by wins, then points, in the period
 *   daily-challenge: today's challenge, best score per couple
 */
export const leaderboard = async ({ period = 'weekly', board = 'tournament', limit = 20 }) => {
  if (!dbReady()) return { rows: [], unavailable: true };
  if (board === 'daily-challenge') {
    const { dayKey, gameId, title } = dailyChallenge();
    const rows = await TogetherResult.aggregate([
      { $match: { format: 'daily', dayKey } },
      { $sort: { score: -1 } },
      {
        $group: {
          _id: '$coupleKey',
          teamName: { $first: '$teamName' },
          playerNames: { $first: '$playerNames' },
          best: { $first: '$score' },
          plays: { $sum: 1 },
        },
      },
      { $sort: { best: -1 } },
      { $limit: limit },
    ]);
    return {
      challenge: { dayKey, gameId, title },
      rows: rows.map((r, i) => ({
        rank: i + 1,
        teamName: r.teamName,
        playerNames: r.playerNames,
        score: r.best,
        plays: r.plays,
      })),
    };
  }

  if (period === 'all') {
    const rows = await TogetherCouple.find({ matches: { $gt: 0 } })
      .sort({ wins: -1, xp: -1 })
      .limit(limit)
      .select('teamName playerNames wins matches xp bestWinStreak')
      .lean();
    return {
      period,
      rows: rows.map((r, i) => ({
        rank: i + 1,
        teamName: r.teamName,
        playerNames: r.playerNames,
        wins: r.wins,
        matches: r.matches,
        points: r.xp,
        pointsLabel: 'XP',
        bestWinStreak: r.bestWinStreak,
      })),
    };
  }

  const since = periodStart(period);
  const rows = await TogetherResult.aggregate([
    { $match: { format: 'tournament', teamCount: { $gt: 1 }, createdAt: { $gte: since } } },
    { $sort: { createdAt: -1 } },
    {
      $group: {
        _id: '$coupleKey',
        teamName: { $first: '$teamName' },
        playerNames: { $first: '$playerNames' },
        wins: { $sum: { $cond: ['$won', 1, 0] } },
        matches: { $sum: 1 },
        points: { $sum: '$score' },
      },
    },
    { $sort: { wins: -1, points: -1 } },
    { $limit: limit },
  ]);
  return {
    period,
    rows: rows.map((r, i) => ({
      rank: i + 1,
      teamName: r.teamName,
      playerNames: r.playerNames,
      wins: r.wins,
      matches: r.matches,
      points: r.points,
      pointsLabel: 'pts',
    })),
  };
};

/** The couples a guest has played in, for "Your couple profile". */
export const guestProfile = async (guestId) => {
  if (!dbReady()) return { couples: [], unavailable: true };
  const couples = await TogetherCouple.find({ memberIds: guestId })
    .sort({ lastPlayedAt: -1 })
    .limit(10)
    .lean();
  const recent = couples.length
    ? await TogetherResult.find({ coupleKey: { $in: couples.map((c) => c.coupleKey) } })
        .sort({ createdAt: -1 })
        .limit(10)
        .select('teamName format gameId score rank teamCount won xp createdAt -_id')
        .lean()
    : [];
  return {
    couples: couples.map((c) => ({
      teamName: c.teamName,
      playerNames: c.playerNames,
      xp: c.xp,
      ...levelFor(c.xp),
      wins: c.wins,
      matches: c.matches,
      winStreak: c.currentWinStreak,
      bestWinStreak: c.bestWinStreak,
      lastPlayedAt: c.lastPlayedAt,
    })),
    recent,
  };
};
