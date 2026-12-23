import { issueGuestToken, verifyGuestToken } from '../together/guestAuth.js';
import { getTogether } from '../together/socket.js';
import { leaderboard, guestProfile } from '../together/stats.js';
import { dailyChallenge, GAMES } from '../together/games/index.js';
import { normalizeRoomCode } from '../together/util.js';
import { sendResponse, sendError } from '../utils/sendResponse.js';
import { HTTP_STATUS } from '../constants/httpStatus.js';

/** POST /api/together/guest — a guest token; an existing valid one keeps its id. */
export const createGuest = (req, res) => {
  const existing = verifyGuestToken(req.body?.token);
  const { token, playerId } = issueGuestToken(existing || undefined);
  return sendResponse(res, HTTP_STATUS.OK, 'Guest session ready', { token, playerId });
};

/** GET /api/together/rooms/:code — whether a room exists and can be joined. */
export const getRoomPreview = (req, res) => {
  const code = normalizeRoomCode(req.params.code);
  const room = code && getTogether()?.manager.rooms.get(code);
  if (!room) return sendError(res, HTTP_STATUS.NOT_FOUND, 'Room not found');
  const teams = room.teams.map((t) => ({
    id: t.id,
    name: t.name,
    color: t.color,
    players: t.slots.filter(Boolean).length,
  }));
  return sendResponse(res, HTTP_STATUS.OK, 'Room found', {
    code: room.code,
    status: room.status,
    format: room.format,
    gameTitle: room.gameId ? GAMES[room.gameId].meta.title : null,
    maxCouples: room.maxCouples,
    teams,
    joinable: room.status === 'lobby',
  });
};

/** GET /api/together/daily — today's daily challenge game. */
export const getDailyChallenge = (req, res) => {
  const { dayKey, gameId, title } = dailyChallenge();
  return sendResponse(res, HTTP_STATUS.OK, 'Daily challenge', { dayKey, gameId, title });
};

/** GET /api/together/leaderboard?period=daily|weekly|all&board=tournament|daily-challenge */
export const getLeaderboard = async (req, res, next) => {
  try {
    const period = ['daily', 'weekly', 'all'].includes(req.query.period)
      ? req.query.period
      : 'weekly';
    const board = req.query.board === 'daily-challenge' ? 'daily-challenge' : 'tournament';
    const data = await leaderboard({ period, board });
    return sendResponse(res, HTTP_STATUS.OK, 'Leaderboard', data);
  } catch (err) {
    return next(err);
  }
};

/** GET /api/together/me — the couples this guest has played in. */
export const getMyProfile = async (req, res, next) => {
  try {
    const data = await guestProfile(req.guestId);
    return sendResponse(res, HTTP_STATUS.OK, 'Profile', data);
  } catch (err) {
    return next(err);
  }
};
