import test from 'node:test';
import assert from 'node:assert/strict';
import { analyticsWindow, buildTrend, istDayKey, parseAnalyticsDays } from '../analyticsTrends.js';

// 24 Dec 2026, 20:00 UTC is already 25 Dec in India.
const NOW = Date.parse('2026-12-24T20:00:00.000Z');

test('only the offered ranges are accepted', () => {
  assert.equal(parseAnalyticsDays('7'), 7);
  assert.equal(parseAnalyticsDays('90'), 90);
  for (const bad of [undefined, '', 'abc', '365', '-7']) assert.equal(parseAnalyticsDays(bad), 30);
});

test('days are IST days', () => {
  assert.equal(istDayKey(NOW), '2026-12-25');
  const { from, previousFrom } = analyticsWindow(7, NOW);
  assert.equal(new Date(from).toISOString(), '2026-12-18T18:30:00.000Z');
  assert.equal(new Date(previousFrom).toISOString(), '2026-12-11T18:30:00.000Z');
});

test('fills empty days with 0 and totals the window before', () => {
  const trend = buildTrend(
    [
      { _id: '2026-12-25', value: 3 },
      { _id: '2026-12-19', value: 2 },
      { _id: '2026-12-18', value: 4 },
      { _id: '2026-12-11', value: 9 },
    ],
    7,
    NOW,
  );
  assert.equal(trend.series.length, 7);
  assert.deepEqual(trend.series[0], { date: '2026-12-19', value: 2 });
  assert.deepEqual(trend.series[1], { date: '2026-12-20', value: 0 });
  assert.deepEqual(trend.series[6], { date: '2026-12-25', value: 3 });
  assert.equal(trend.total, 5);
  assert.equal(trend.previous, 4);
});
