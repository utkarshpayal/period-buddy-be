/**
 * The cycle half of the health report (POST /api/reports/health-report):
 * day logs in, the numbers a doctor reads out. Pure, unit-tested.
 *
 * Only real symptoms are reported. Sex, ovulation-test and pregnancy-test
 * tags live in the same `symptoms` list but are private and not symptoms, so
 * they never reach the PDF (same rule as the app's lib/symptomReport.ts).
 */
import {
  MAX_NORMAL_PERIOD_DAYS,
  MAX_PLAUSIBLE_CYCLE,
  MIN_PLAUSIBLE_CYCLE,
  computeCycleLengths,
  derivePeriodEpisodes,
  normalCycleRangeForAge,
} from './cycle.js';

const MOOD_LABELS = {
  moodSwings: 'Mood swings',
  lowEnergy: 'Low energy',
  selfCritical: 'Self-critical',
};
const FLOW_LABELS = { heavy: 'Heavy', medium: 'Medium', light: 'Light', spotting: 'Spotting' };
const SYMPTOM_LABELS = {
  bloated: 'Bloating',
  constipated: 'Constipation',
  diarrhea: 'Diarrhoea',
  insomnia: 'Trouble sleeping',
  'discharge-unusual': 'Unusual discharge',
  'discharge-clumpy-white': 'Clumpy white discharge',
  'discharge-gray': 'Grey discharge',
};
const NOT_A_SYMPTOM = /^(sex-|ovulation-|pregnancy-|discharge-spotting$|everything-is-fine$)/i;
const MAX_SYMPTOMS = 8;

const sentence = (tag) => {
  const words = String(tag).replace(/-/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};
const moodLabel = (mood) => MOOD_LABELS[mood] || sentence(mood);
const symptomLabel = (tag) => SYMPTOM_LABELS[tag] || sentence(tag);

const listOf = (many, one) => (many?.length ? [...many] : one ? [one] : []);

/** One day's symptoms as labels, each once. */
export const symptomsOfLog = (log) => {
  const tags = (log.symptoms || []).filter((t) => t && !NOT_A_SYMPTOM.test(t));
  const digestion = listOf(log.digestions, log.digestion).filter((d) => d !== 'normal');
  const skin = listOf(log.skins, log.skin).filter((s) => s === 'acne');
  return [...new Set([...tags, ...digestion, ...skin].map(symptomLabel))];
};

const tally = (values) => {
  const counts = new Map();
  for (const value of values) if (value) counts.set(value, (counts.get(value) || 0) + 1);
  return [...counts]
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
};

const mean = (values) => {
  const present = values.filter((v) => typeof v === 'number' && !Number.isNaN(v));
  if (!present.length) return null;
  return Math.round((present.reduce((sum, v) => sum + v, 0) / present.length) * 10) / 10;
};

const trend = (logs, field) =>
  logs
    .filter((log) => typeof log[field] === 'number')
    .map((log) => ({ dateKey: log.dateKey, value: log[field] }));

const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/**
 * Each period in the range with its length and the cycle that followed it
 * (start to next start). A gap that can't be one cycle (a month nobody
 * logged) is null, and so never counted. `endKey` marks a period still
 * running on the last day asked for, whose length isn't known yet.
 */
export const periodHistory = (logs, { startKey, endKey } = {}) => {
  const episodes = derivePeriodEpisodes(logs);
  const lengths = computeCycleLengths(episodes);
  const byKey = new Map(logs.map((log) => [log.dateKey, log]));
  return episodes.map((episode, i) => {
    const flows = [...byKey.values()].filter(
      (l) => l.dateKey >= episode.startKey && l.dateKey <= episode.endKey,
    );
    const cycleLength = lengths[i];
    return {
      startKey: episode.startKey,
      endKey: episode.endKey,
      days: daysBetween(episode.startKey, episode.endKey) + 1,
      heavyDays: flows.filter((l) => l.flow === 'heavy').length,
      // A period already running when the range starts has no known first day.
      cycleLength:
        episode.startKey !== startKey &&
        cycleLength >= MIN_PLAUSIBLE_CYCLE &&
        cycleLength <= MAX_PLAUSIBLE_CYCLE
          ? cycleLength
          : null,
      // Cut off by the range's edges: shown, but left out of the averages.
      partial: episode.startKey === startKey || episode.endKey === endKey,
    };
  });
};

/**
 * @param {object[]} logs  CycleLog rows in date order
 * @param {object} [options]
 * @param {number|null} [options.age]  picks the usual cycle range (under-18s differ)
 * @param {string} [options.startKey]  the range asked for
 * @param {string} [options.endKey]
 */
export const buildReportCycle = (logs, { age, startKey, endKey } = {}) => {
  const flowLogs = logs.filter((log) => log.flow && log.flow !== 'none');
  const symptomCounts = tally(logs.flatMap(symptomsOfLog)).slice(0, MAX_SYMPTOMS);
  const shown = new Set(symptomCounts.map((s) => s.label));
  const periods = periodHistory(logs, { startKey, endKey });
  const cycles = periods.map((p) => p.cycleLength).filter((n) => n !== null);
  const whole = periods.filter((p) => !p.partial);
  const usual = normalCycleRangeForAge(age);

  return {
    daysLogged: logs.length,
    periodDays: flowLogs.length,
    symptomCounts,
    moodCounts: tally(
      logs.flatMap((log) => [...new Set(listOf(log.moods, log.mood))].map(moodLabel)),
    ),
    flowCounts: tally(flowLogs.map((log) => FLOW_LABELS[log.flow] || log.flow)),
    medicationCounts: tally(
      logs.flatMap((log) => [...new Set((log.medication || []).map((m) => m.trim()))]),
    ).slice(0, MAX_SYMPTOMS),
    averages: {
      sleepHours: mean(logs.map((log) => log.sleepHours)),
      waterIntake: mean(logs.map((log) => log.waterIntake)),
      stressLevel: mean(logs.map((log) => log.stressLevel)),
    },
    trends: {
      sleepHours: trend(logs, 'sleepHours'),
      waterIntake: trend(logs, 'waterIntake'),
      stressLevel: trend(logs, 'stressLevel'),
      weight: trend(logs, 'weight'),
      temperature: trend(logs, 'temperature'),
    },
    history: {
      periods,
      averageCycleLength: cycles.length ? Math.round(mean(cycles)) : null,
      shortestCycle: cycles.length ? Math.min(...cycles) : null,
      longestCycle: cycles.length ? Math.max(...cycles) : null,
      averagePeriodDays: mean(whole.map((p) => p.days)),
      usualCycle: { min: usual.min, max: usual.max },
      usualPeriodMaxDays: MAX_NORMAL_PERIOD_DAYS,
    },
    // One row per logged day for the bleeding calendar and symptom timeline.
    calendar: logs.map((log) => ({
      dateKey: log.dateKey,
      flow: log.flow && log.flow !== 'none' ? log.flow : null,
      symptoms: symptomsOfLog(log).filter((s) => shown.has(s)),
    })),
  };
};
