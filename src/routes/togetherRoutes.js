import express from 'express';
import * as togetherController from '../controllers/togetherController.js';
import { requireGuest } from '../together/guestAuth.js';
import { togetherGuestLimiter, rateLimitEnabled, noopLimiter } from '../middleware/rateLimiters.js';

/*
 * Nura Together (the couples party game on thenura.care/together). Play
 * itself runs over the /together WebSocket (src/together/socket.js); these
 * are the few plain requests around it. None of them touch Nura accounts or
 * health data: players are guests.
 */
const router = express.Router();

/**
 * @route   POST /api/together/guest
 * @desc    Issue (or renew) a Nura Together guest token
 * @access  Public
 */
router.post(
  '/guest',
  rateLimitEnabled ? togetherGuestLimiter : noopLimiter,
  togetherController.createGuest,
);

/**
 * @route   GET /api/together/rooms/:code
 * @desc    Whether a Nura Together room exists and can be joined
 * @access  Public
 */
router.get('/rooms/:code', togetherController.getRoomPreview);

/**
 * @route   GET /api/together/daily
 * @desc    Today's Nura Together daily challenge
 * @access  Public
 */
router.get('/daily', togetherController.getDailyChallenge);

/**
 * @route   GET /api/together/leaderboard
 * @desc    Nura Together leaderboard (daily, weekly, all-time, or today's challenge)
 * @access  Public
 */
router.get('/leaderboard', togetherController.getLeaderboard);

/**
 * @route   GET /api/together/me
 * @desc    The guest's couples: XP, level, wins and streaks
 * @access  Guest token
 */
router.get('/me', requireGuest, togetherController.getMyProfile);

export default router;
