import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReportCycle, symptomsOfLog } from '../reportStats.js';

const bleed = (month, from, to, flow = 'medium') =>
  Array.from({ length: to - from + 1 }, (_, i) => ({
    dateKey: `2026-${month}-${String(from + i).padStart(2, '0')}`,
    flow,
  }));

test('private tags and "everything is fine" are never reported as symptoms', () => {
  const log = {
    symptoms: [
      'cramps',
      'sex-protected',
      'sex-drive-high',
      'ovulation-test-positive',
      'pregnancy-negative',
      'everything-is-fine',
      'tender-breasts',
    ],
    digestions: ['bloated', 'normal'],
    skins: ['acne', 'oily'],
  };
  assert.deepEqual(symptomsOfLog(log), ['Cramps', 'Tender breasts', 'Bloating', 'Acne']);
  assert.doesNotMatch(
    JSON.stringify(buildReportCycle([{ dateKey: '2026-05-01', ...log }])),
    /sex|pregnan|ovulation/i,
  );
});

test('periods carry their length, heavy days and the cycle that followed', () => {
  const logs = [
    ...bleed('01', 5, 8),
    { dateKey: '2026-01-09', flow: 'heavy' },
    ...bleed('02', 2, 6),
    ...bleed('03', 14, 18),
  ];
  const { history } = buildReportCycle(logs, { age: 28 });
  assert.deepEqual(
    history.periods.map((p) => [p.startKey, p.days, p.heavyDays, p.cycleLength]),
    [
      ['2026-01-05', 5, 1, 28],
      ['2026-02-02', 5, 0, 40],
      ['2026-03-14', 5, 0, null],
    ],
  );
  assert.equal(history.averageCycleLength, 34);
  assert.equal(history.shortestCycle, 28);
  assert.equal(history.longestCycle, 40);
  assert.deepEqual(history.usualCycle, { min: 24, max: 38 });
});

test('a gap nobody logged is not a cycle, and a cut-off period is not averaged', () => {
  const logs = [...bleed('01', 1, 2), ...bleed('06', 10, 14)];
  const { history } = buildReportCycle(logs, { startKey: '2026-01-01', endKey: '2026-06-30' });
  assert.equal(history.periods[0].cycleLength, null);
  assert.equal(history.averageCycleLength, null);
  assert.equal(history.periods[0].partial, true);
  assert.equal(history.averagePeriodDays, 5);
});

test('under 18 the usual cycle range is wider', () => {
  assert.deepEqual(buildReportCycle([], { age: 15 }).history.usualCycle, { min: 21, max: 45 });
});

test('every mood of a day counts, once', () => {
  const { moodCounts } = buildReportCycle([
    { dateKey: '2026-01-01', mood: 'moodSwings', moods: ['moodSwings', 'sad'] },
    { dateKey: '2026-01-02', mood: 'sad' },
  ]);
  assert.deepEqual(moodCounts, [
    { label: 'Sad', value: 2 },
    { label: 'Mood swings', value: 1 },
  ]);
});
