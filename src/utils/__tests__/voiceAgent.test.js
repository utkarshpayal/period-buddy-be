import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUndo,
  claimsAction,
  describeHistory,
  dropUnsaidFlow,
  describeDayLog,
  findHabit,
  isBlankLog,
  mergeVoiceLog,
  normalizeVoiceLog,
  onlyChanges,
  planUndo,
  sanitizeScreens,
  voiceActionsPrompt,
} from '../voiceAgent.js';

const TODAY = '2026-12-25';

test('normalizeVoiceLog keeps known fields and maps symptoms to the app chips', () => {
  const log = normalizeVoiceLog(
    {
      flow: 'Medium',
      mood: 'happy',
      symptoms: ['Tender breasts', 'migraine', 'cramps', 'none'],
      waterIntake: '500',
      stressLevel: 40,
      hacked: true,
    },
    TODAY,
  );
  assert.deepEqual(log.fields, {
    flow: 'medium',
    waterIntake: 500,
    symptoms: ['tender-breasts', 'headache', 'cramps'],
    moods: ['happy'],
  });
  assert.equal(log.dateKey, TODAY);
  assert.equal(log.empty, false);
});

test('normalizeVoiceLog flags future days, bad dates and empty payloads', () => {
  assert.equal(normalizeVoiceLog({ dateKey: '2026-12-26', flow: 'light' }, TODAY).future, true);
  assert.equal(
    normalizeVoiceLog({ dateKey: '2026-12-24', flow: 'light' }, TODAY).dateKey,
    '2026-12-24',
  );
  assert.equal(normalizeVoiceLog({ dateKey: 'yesterday' }, TODAY).dateKey, TODAY);
  for (const bad of [null, [], 'x', { flow: 'lots' }, { sleepHours: null }]) {
    assert.equal(normalizeVoiceLog(bad, TODAY).empty, true);
  }
});

test('a flow-only voice log keeps the symptoms already logged', () => {
  const merged = mergeVoiceLog({ flow: 'medium' }, { symptoms: ['cramps'], flow: 'none' });
  assert.deepEqual(merged, { flow: 'medium', symptoms: ['cramps'] });
});

test('mergeVoiceLog adds, removes and drops "everything is fine" beside a symptom', () => {
  const day = {
    symptoms: ['everything-is-fine', 'acne'],
    moods: ['calm'],
    exercise: ['yoga'],
    note: 'a',
  };
  const merged = mergeVoiceLog(
    {
      symptoms: ['cramps'],
      removeSymptoms: ['acne'],
      moods: ['sad'],
      exercise: ['gym'],
      note: 'b',
    },
    day,
  );
  assert.deepEqual(merged.symptoms, ['cramps']);
  assert.deepEqual(merged.moods, ['calm', 'sad']);
  assert.equal(merged.mood, 'calm');
  assert.deepEqual(merged.exercise, ['yoga', 'gym']);
  assert.equal(merged.note, 'a\nb');
  assert.equal('removeSymptoms' in merged, false);
});

test('undo puts back what was there and clears what was not', () => {
  const undo = buildUndo(
    TODAY,
    { flow: 'heavy', symptoms: ['cramps', 'acne'] },
    { symptoms: ['acne'] },
  );
  assert.deepEqual(undo, {
    dateKey: TODAY,
    created: false,
    before: { flow: null, symptoms: ['acne'] },
  });
  assert.deepEqual(planUndo(undo), {
    dateKey: TODAY,
    created: false,
    $set: { symptoms: ['acne'] },
    $unset: { flow: 1 },
  });
});

test('planUndo refuses unknown fields, objects and junk', () => {
  for (const bad of [null, {}, { dateKey: TODAY }, { dateKey: 'x', before: { flow: null } }]) {
    assert.equal(planUndo(bad), null);
  }
  assert.equal(planUndo({ dateKey: TODAY, before: { userId: 'x', flow: { $gt: '' } } }), null);
});

test('isBlankLog and describeDayLog', () => {
  assert.equal(isBlankLog({ flow: 'none', symptoms: [], note: '', isIntimate: false }), true);
  assert.equal(isBlankLog({ flow: 'light' }), false);
  assert.equal(describeDayLog(null), 'nothing yet');
  assert.equal(
    describeDayLog({ flow: 'light', symptoms: ['cramps'] }),
    'flow: light; symptoms: cramps',
  );
});

test('findHabit matches exact, then a single near match', () => {
  const habits = [{ title: 'Morning yoga' }, { title: 'Drink water' }, { title: 'Water plants' }];
  assert.equal(findHabit(habits, 'morning yoga').title, 'Morning yoga');
  assert.equal(findHabit(habits, 'yoga').title, 'Morning yoga');
  assert.equal(findHabit(habits, 'water'), null);
  assert.equal(findHabit(habits, ''), null);
});

test('sanitizeScreens: null for older apps, else known keys once', () => {
  assert.equal(sanitizeScreens(undefined), null);
  assert.deepEqual(sanitizeScreens(['documents', 'documents', 'constructor', 4, 'home']), [
    'documents',
    'home',
  ]);
});

test('a partner viewer is never offered logging', () => {
  const prompt = voiceActionsPrompt({ screens: ['account'], canLog: false });
  assert.doesNotMatch(prompt, /"type":"log"/);
  assert.match(voiceActionsPrompt({ screens: ['home'], canLog: true }), /"type":"log"/);
});

test('claimsAction catches a false "done", in English and Hindi', () => {
  for (const text of [
    "Done, I've logged medium flow for today.",
    'I have added a note.',
    "Nice, I've ticked off yoga.",
    'Opening your documents.',
    'हो गया, मैंने हल्का फ्लो लिख दिया है।',
    'मैंने इसे लॉग कर लिया।',
  ]) {
    assert.equal(claimsAction(text), true, text);
  }
  for (const text of [
    'You logged light flow for today.',
    'Your next period is around 14 January.',
    'Would you like me to log your cramps?',
    'आपका अगला पीरियड 14 जनवरी के आसपास है।',
  ]) {
    assert.equal(claimsAction(text), false, text);
  }
});

test('flow "none" needs to have been said', () => {
  const payload = { flow: 'none', symptoms: ['cramps'] };
  assert.deepEqual(dropUnsaidFlow(payload, 'I have cramps'), { symptoms: ['cramps'] });
  assert.equal(dropUnsaidFlow(payload, 'my period ended').flow, 'none');
  assert.equal(dropUnsaidFlow(payload, 'पीरियड खत्म हो गया').flow, 'none');
  assert.equal(dropUnsaidFlow({ flow: 'light' }, 'halka').flow, 'light');
});

test('describeHistory is one block, empty when there is none', () => {
  assert.equal(describeHistory([]), '');
  assert.match(describeHistory([{ role: 'user', content: 'hi' }]), /They said: hi/);
});

test('onlyChanges drops what the day already has', () => {
  const day = { flow: 'light', symptoms: ['cramps'], moods: [], mood: 'sad', sleepHours: 6 };
  assert.deepEqual(
    onlyChanges(
      {
        flow: 'light',
        symptoms: ['cramps', 'fatigue'],
        moods: ['sad'],
        sleepHours: 7,
        removeSymptoms: ['acne'],
      },
      day,
    ),
    { symptoms: ['fatigue'], sleepHours: 7 },
  );
  assert.deepEqual(onlyChanges({ flow: 'light' }, null), { flow: 'light' });
});
