import mongoose from 'mongoose';

/**
 * Nura Together: one row per couple that has finished a match, for XP, win
 * streaks and the all-time leaderboard. A couple is the pair of guest ids
 * that played together (`coupleKey` = hash of both, see
 * together/roomManager.js#coupleKeyOf). Guest ids are random and unrelated
 * to Nura accounts; names are the display names the players chose. No
 * health data, no account ids.
 */
const togetherCoupleSchema = new mongoose.Schema(
  {
    coupleKey: { type: String, required: true, unique: true },
    memberIds: { type: [String], required: true },
    teamName: { type: String, required: true, maxlength: 24 },
    playerNames: { type: [String], default: [] },
    xp: { type: Number, default: 0 },
    matches: { type: Number, default: 0 },
    wins: { type: Number, default: 0 },
    currentWinStreak: { type: Number, default: 0 },
    bestWinStreak: { type: Number, default: 0 },
    lastPlayedAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

togetherCoupleSchema.index({ memberIds: 1 });
togetherCoupleSchema.index({ wins: -1, xp: -1 });

export default mongoose.model('TogetherCouple', togetherCoupleSchema);
