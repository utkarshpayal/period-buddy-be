/**
 * Made-up but realistic day logs for demo accounts, shared by
 * scripts/localDemo.js and scripts/createDemoUser.js. Nothing in the running
 * API uses it.
 */
const DAY = 86_400_000;
/** `daysAgo` days back, at `hour` local time. */
export const at = (daysAgo, hour = 11) => {
  const d = new Date(Date.now() - daysAgo * DAY);
  d.setHours(hour, 0, 0, 0);
  return d;
};
export const dateKey = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// The same "random" numbers every run, so screenshots stay comparable.
const SEED = 20261225;
let state = SEED;
const random = () => {
  state = (state * 1103515245 + 12345) % 2147483648;
  return state / 2147483648;
};
const chance = (p) => random() < p;
const between = (min, max, step = 0.1) => Math.round((min + random() * (max - min)) / step) * step;
const round1 = (n) => Math.round(n * 10) / 10;

/** Cycles, oldest first: [length, period days]. The last one is still running, on day 12. */
const CYCLES = [
  [29, 5],
  [31, 5],
  [28, 4],
  [34, 6],
  [41, 7],
  [30, 5],
  [36, 5],
  [12, 5],
];

export const CURRENT_CYCLE_DAY = CYCLES.at(-1)[0];

/** Eight months of CycleLog rows for one demo account, up to today. */
export const demoDayLogs = (userId) => {
  state = SEED;
  const total = CYCLES.reduce((sum, [length]) => sum + length, 0);
  const logs = [];
  let ago = total - 1;
  let weight = 61.8;
  CYCLES.forEach(([length, period], c) => {
    const full = c === CYCLES.length - 1 ? 30 : length;
    for (let day = 1; day <= length; day += 1, ago -= 1) {
      const bleeding = day <= period;
      if (!bleeding && chance(0.16)) continue; // nobody logs every day
      const premenstrual = day > full - 6;
      const symptoms = [
        bleeding && day <= 3 && chance(0.85) && 'cramps',
        bleeding && day <= 2 && chance(0.6) && 'backache',
        (bleeding || premenstrual) && chance(0.5) && 'fatigue',
        premenstrual && chance(0.55) && 'tender-breasts',
        premenstrual && chance(0.4) && 'cravings',
        chance(0.08) && 'headache',
      ].filter(Boolean);
      const mood = premenstrual
        ? ['irritable', 'moodSwings', 'anxious'][Math.floor(random() * 3)]
        : bleeding
          ? ['lowEnergy', 'sad', 'calm'][Math.floor(random() * 3)]
          : ['happy', 'calm', 'energetic'][Math.floor(random() * 3)];
      weight += (random() - 0.53) * 0.12;
      const date = at(ago, 9);
      const luteal = day > full - 14;
      logs.push({
        userId,
        date,
        dateKey: dateKey(date),
        flow: !bleeding
          ? 'none'
          : day === period
            ? 'spotting'
            : day <= 2
              ? 'heavy'
              : day <= 4
                ? 'medium'
                : 'light',
        mood,
        moods: [mood],
        symptoms,
        digestions: premenstrual && chance(0.45) ? ['bloated'] : [],
        medication: [
          bleeding && day <= 2 && chance(0.7) && 'Mefenamic acid 500 mg',
          ago < 45 && chance(0.8) && 'Iron + folic acid',
        ].filter(Boolean),
        sleepHours: round1(between(premenstrual ? 5.4 : 6.4, premenstrual ? 7 : 8.2)),
        waterIntake: between(1400, 2700, 250),
        stressLevel: between(premenstrual ? 5 : 2, premenstrual ? 8 : 6, 1),
        ...(day % 7 === 1 && { weight: round1(weight) }),
        temperature: Math.round((luteal ? 36.72 : 36.38) * 100 + (random() - 0.5) * 16) / 100,
      });
    }
  });
  return logs;
};
