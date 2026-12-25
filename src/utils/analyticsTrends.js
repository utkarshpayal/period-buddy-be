/** Day-by-day totals for the admin Analytics page (GET /api/admin/analytics?days=). */

const DAY_MS = 24 * 60 * 60 * 1000;
/** Staff read the numbers in India, so a "day" is an IST day. */
export const ANALYTICS_TIMEZONE = '+05:30';
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
export const ANALYTICS_RANGES = [7, 30, 90];

export const parseAnalyticsDays = (value) => {
  const days = Number(value);
  return ANALYTICS_RANGES.includes(days) ? days : 30;
};

/** YYYY-MM-DD of an instant, in IST. */
export const istDayKey = (ms) => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);

/** The last `days` IST days including today, and the same number before them. */
export const analyticsWindow = (days, now = Date.now()) => {
  const today = Date.parse(`${istDayKey(now)}T00:00:00.000Z`) - IST_OFFSET_MS;
  const from = today - (days - 1) * DAY_MS;
  return { from, previousFrom: from - days * DAY_MS };
};

/**
 * `rows` are `{ _id: 'YYYY-MM-DD', value }` covering both windows. Days with
 * nothing recorded come back as 0, so a chart never skips them.
 */
export const buildTrend = (rows, days, now = Date.now()) => {
  const { from, previousFrom } = analyticsWindow(days, now);
  const byDay = new Map(rows.map((r) => [r._id, r.value || 0]));
  const read = (start) =>
    Array.from({ length: days }, (_, i) => {
      const date = istDayKey(start + i * DAY_MS);
      return { date, value: byDay.get(date) ?? 0 };
    });
  const sum = (series) => series.reduce((total, d) => total + d.value, 0);
  const series = read(from);
  return { total: sum(series), previous: sum(read(previousFrom)), series };
};

/** Aggregation stages that total `value` per IST day of `createdAt`. */
export const dailyPipeline = (match, since, value = 1) => [
  { $match: { ...match, createdAt: { $gte: new Date(since) } } },
  {
    $group: {
      _id: {
        $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: ANALYTICS_TIMEZONE },
      },
      value: { $sum: value },
    },
  },
];
