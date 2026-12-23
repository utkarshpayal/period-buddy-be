import mongoose from 'mongoose';

/**
 * Nura Together: one row per couple per finished match, for the daily and
 * weekly leaderboards and the daily challenge board. Scores are written only
 * by the server's match engine. Rows expire after about 13 months; all-time
 * totals live on TogetherCouple.
 */
const togetherResultSchema = new mongoose.Schema(
  {
    matchId: { type: String, required: true },
    format: { type: String, enum: ['tournament', 'single', 'daily'], required: true },
    gameId: { type: String, default: null },
    dayKey: { type: String, default: null },
    coupleKey: { type: String, required: true },
    teamName: { type: String, required: true, maxlength: 24 },
    playerNames: { type: [String], default: [] },
    score: { type: Number, required: true },
    rank: { type: Number, required: true },
    teamCount: { type: Number, required: true },
    won: { type: Boolean, default: false },
    xp: { type: Number, default: 0 },
    createdAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 400 },
  },
  { versionKey: false },
);

togetherResultSchema.index({ format: 1, createdAt: -1 });
togetherResultSchema.index({ format: 1, dayKey: 1, score: -1 });
togetherResultSchema.index({ coupleKey: 1, createdAt: -1 });

export default mongoose.model('TogetherResult', togetherResultSchema);
