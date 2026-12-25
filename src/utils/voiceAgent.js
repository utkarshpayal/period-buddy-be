/**
 * What Nura's voice mode can do, and the rules for turning a model reply into
 * a safe write. Pure (no database, no AI): voiceAgentController.js runs it.
 *
 * The model only ever *proposes*. Everything it returns goes through
 * `normalizeVoiceLog` (known fields, known values, sane ranges, no future
 * days) and `mergeVoiceLog` (adds to the day, never wipes it) before a save.
 */
import { validateDateKey } from './apiHelpers.js';

/** Screens the app can open by voice: key → what's there, for the model. The app sends the keys it can open. */
export const VOICE_SCREENS = {
  home: 'Home dashboard',
  tracker: 'Cycle tracker and calendar',
  logToday: "today's full day log form",
  care: 'Care hub',
  profile: 'Profile, account and settings',
  chats: 'typed chats with Nura AI, the assistant, and their history',
  predictions: 'next period, ovulation and cycle forecast',
  insights: 'daily hormone, mood, food and exercise insights',
  symptomTrends: 'symptom trends and body map',
  symptomChecker: 'symptom checker for PCOS, endometriosis, fibroids, thyroid',
  graphsReports: 'graphs and reports of cycle, weight, sleep, water',
  documents: 'medical documents, lab reports and prescriptions',
  consultation: 'talk to or book a gynaecologist / doctor, past consultations',
  healthConcerns: 'health conditions library',
  hygiene: 'hygiene, pads, cups and tampons guide',
  sexualWellbeing: 'sexual wellbeing guides and couple games',
  schemes: 'government health schemes',
  checkinCall: 'check-in phone calls from Nura',
  forest: 'Wellness Forest, the tree game',
  blogs: 'articles',
  videos: 'short videos and reels',
  partnerSync: 'partner sharing and partner chat',
  habits: 'habits list',
  buddyNomination: 'Period Buddy, peer support',
  community: 'community posts and questions',
  wrapped: 'Cycle Wrapped story',
  cycleEra: 'Your Era card',
  badges: 'streaks and badges',
  circles: 'Bestie Circles with friends',
  notifications: 'notifications list',
  notificationSettings: 'notification and reminder settings',
  privacy: 'privacy, data download and security',
  appLock: 'app lock PIN and fingerprint',
  editProfile: 'edit name, phone, birthday, photo',
  subscription: 'Premium plans, subscription and payments',
  support: 'help, support tickets and feedback',
  customizeHome: 'customize the Home screen',
  importData: 'import from Clue or Flo',
  partnerOverview: "partner's cycle overview",
  partnerChat: 'messages with their partner ("our chat", "my chat", "message her")',
  account: 'account and settings',
};

/** The keys an app build says it can open, limited to ones we know. Null = an older app that sent none. */
export const sanitizeScreens = (screens) =>
  Array.isArray(screens)
    ? [
        ...new Set(
          screens.filter((key) => typeof key === 'string' && Object.hasOwn(VOICE_SCREENS, key)),
        ),
      ]
    : null;

const FLOWS = ['none', 'spotting', 'light', 'medium', 'heavy'];
const MOODS = [
  'happy',
  'calm',
  'emotional',
  'tired',
  'sad',
  'anxious',
  'irritable',
  'neutral',
  'energetic',
  'frisky',
  'moodSwings',
  'depressed',
  'guilty',
  'obsessive',
  'lowEnergy',
  'apathetic',
  'confused',
  'selfCritical',
];
const ENERGIES = ['low', 'medium', 'steady', 'high'];
const DIGESTIONS = ['normal', 'constipated', 'diarrhea', 'bloated'];
const SKINS = ['clear', 'oily', 'dry', 'acne'];
const DISCHARGES = ['none', 'sticky', 'creamy', 'watery', 'egg-white'];

/** The app's own symptom chips (period-buddy components/logOptions.ts), so a voice log lights up the same chip. */
export const SYMPTOM_TAGS = [
  'everything-is-fine',
  'cramps',
  'tender-breasts',
  'headache',
  'acne',
  'backache',
  'fatigue',
  'cravings',
  'insomnia',
  'abdominal-pain',
  'vaginal-itching',
  'vaginal-dryness',
  'nausea',
  'blood-clots',
];
const EXERCISE_TAGS = [
  'didnt-exercise',
  'yoga',
  'gym',
  'aerobics-dancing',
  'swimming',
  'team-sports',
  'running',
  'cycling',
];

const slug = (value) =>
  String(value)
    .trim()
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[\s_]+/g, '-');

const TAG_ALIASES = {
  cramp: 'cramps',
  'period-pain': 'cramps',
  'period-cramps': 'cramps',
  'breast-tenderness': 'tender-breasts',
  'sore-breasts': 'tender-breasts',
  headaches: 'headache',
  migraine: 'headache',
  pimples: 'acne',
  'back-pain': 'backache',
  tired: 'fatigue',
  tiredness: 'fatigue',
  'stomach-pain': 'abdominal-pain',
  'stomach-ache': 'abdominal-pain',
  itching: 'vaginal-itching',
  dryness: 'vaginal-dryness',
  clots: 'blood-clots',
  dancing: 'aerobics-dancing',
  aerobics: 'aerobics-dancing',
  run: 'running',
  swim: 'swimming',
};

const list = (value) => (Array.isArray(value) ? value : value ? [value] : []);

const tags = (value, known) => {
  const seen = new Set();
  for (const item of list(value)) {
    if (typeof item !== 'string' || !item.trim()) continue;
    const key = slug(item);
    const tag = known.includes(key) ? key : TAG_ALIASES[key] || item.trim().slice(0, 60);
    if (['none', 'nothing', 'no', 'unknown'].includes(slug(tag))) continue;
    seen.add(tag);
  }
  return [...seen].slice(0, 12);
};

const oneOf = (allowed) => (value) => {
  if (typeof value !== 'string') return undefined;
  return allowed.find((option) => option.toLowerCase() === value.trim().toLowerCase());
};

const inRange = (min, max) => (value) => {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean')
    return undefined;
  const number = Number(value);
  return Number.isFinite(number) && number >= min && number <= max ? number : undefined;
};

const text = (max) => (value) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;

const some = (values) => (values.length ? values : undefined);

const FIELD_RULES = {
  flow: oneOf(FLOWS),
  energy: oneOf(ENERGIES),
  digestion: oneOf(DIGESTIONS),
  skin: oneOf(SKINS),
  discharge: oneOf(DISCHARGES),
  sleepHours: inRange(0, 24),
  waterIntake: inRange(0, 10000),
  weight: inRange(20, 300),
  temperature: inRange(34, 43),
  stressLevel: inRange(1, 10),
  note: text(500),
  isIntimate: (value) => (typeof value === 'boolean' ? value : undefined),
  symptoms: (value) => some(tags(value, SYMPTOM_TAGS)),
  removeSymptoms: (value) => some(tags(value, SYMPTOM_TAGS)),
  exercise: (value) => some(tags(value, EXERCISE_TAGS)),
  medication: (value) => some(tags(value, [])),
  moods: (value) => some([...new Set(list(value).map(oneOf(MOODS)).filter(Boolean))]),
};

/**
 * The model's payload with only known fields and values. `dateKey` falls back
 * to today; a future day is dropped as `future: true` so the caller can say so.
 */
export const normalizeVoiceLog = (payload, todayKey) => {
  const raw = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const fields = {};
  for (const [field, rule] of Object.entries(FIELD_RULES)) {
    const source = field === 'moods' ? [...list(raw.moods), ...list(raw.mood)] : raw[field];
    const value = rule(source);
    if (value !== undefined) fields[field] = value;
  }
  const named =
    typeof raw.dateKey === 'string' && validateDateKey(raw.dateKey) ? raw.dateKey : null;
  return {
    dateKey: named || todayKey,
    fields,
    future: Boolean(named && named > todayKey),
    empty: Object.keys(fields).length === 0,
  };
};

const union = (a, b) => [...new Set([...(a || []), ...(b || [])])];

/**
 * What to hand upsertCycleLog so the spoken fields are *added* to the day.
 * Symptoms and intimacy are always sent: that upsert writes an empty list /
 * keeps nothing when `symptoms` is left out, so "medium flow" alone would
 * otherwise erase the cramps logged this morning.
 */
export const mergeVoiceLog = (fields, existing) => {
  const { removeSymptoms = [], moods, digestion, skin, note, ...rest } = fields;
  const added = fields.symptoms || [];
  const isRealSymptom = (tag) => tag !== 'everything-is-fine';
  const symptoms = union(existing?.symptoms, added).filter(
    (tag) =>
      !removeSymptoms.includes(tag) &&
      // "Everything is fine" and a symptom can't both be true.
      !(tag === 'everything-is-fine' && added.some(isRealSymptom)),
  );
  const merged = { ...rest, symptoms };
  for (const field of ['exercise', 'medication']) {
    if (rest[field]) merged[field] = union(existing?.[field], rest[field]);
  }
  if (moods) {
    merged.moods = union(existing?.moods?.length ? existing.moods : list(existing?.mood), moods);
    merged.mood = merged.moods[0];
  }
  if (digestion) {
    merged.digestion = digestion;
    merged.digestions = [digestion];
  }
  if (skin) {
    merged.skin = skin;
    merged.skins = [skin];
  }
  if (note) merged.note = existing?.note ? `${existing.note}\n${note}`.slice(0, 1000) : note;
  return merged;
};

const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Drops fields that match what the day already has: the model likes to repeat them. */
export const onlyChanges = (fields, existing) => {
  if (!existing) return fields;
  const have = {
    symptoms: existing.symptoms || [],
    exercise: existing.exercise || [],
    medication: existing.medication || [],
    moods: existing.moods?.length ? existing.moods : list(existing.mood),
  };
  const changes = {};
  for (const [field, value] of Object.entries(fields)) {
    if (field === 'removeSymptoms') {
      const gone = value.filter((tag) => have.symptoms.includes(tag));
      if (gone.length) changes[field] = gone;
    } else if (have[field]) {
      const fresh = value.filter((item) => !have[field].includes(item));
      if (fresh.length) changes[field] = fresh;
    } else if (!sameValue(value, existing[field])) {
      changes[field] = value;
    }
  }
  return changes;
};

/** Fields an undo may put back. */
export const UNDO_FIELDS = [
  'flow',
  'mood',
  'moods',
  'energy',
  'symptoms',
  'note',
  'isIntimate',
  'sleepHours',
  'waterIntake',
  'weight',
  'temperature',
  'stressLevel',
  'medication',
  'digestion',
  'digestions',
  'skin',
  'skins',
  'discharge',
  'exercise',
];

/** How to take a voice save back: the touched fields as they were (null = wasn't set). */
export const buildUndo = (dateKey, saved, existing) => ({
  dateKey,
  created: !existing,
  before: Object.fromEntries(
    Object.keys(saved)
      .filter((field) => UNDO_FIELDS.includes(field))
      .map((field) => [field, existing?.[field] ?? null]),
  ),
});

const isEmptyValue = (value) =>
  value === undefined ||
  value === null ||
  value === '' ||
  value === false ||
  (Array.isArray(value) && value.length === 0);

/**
 * The Mongo update for an undo sent back by the app, or null when it isn't a
 * usable one. Only known fields pass; values are checked by the schema.
 */
export const planUndo = (undo) => {
  if (!undo || typeof undo !== 'object' || !validateDateKey(undo.dateKey)) return null;
  const before = undo.before && typeof undo.before === 'object' ? undo.before : {};
  const $set = {};
  const $unset = {};
  for (const field of UNDO_FIELDS) {
    if (!Object.hasOwn(before, field)) continue;
    const value = before[field];
    const plain = ['string', 'number', 'boolean'].includes(typeof value);
    const strings = Array.isArray(value) && value.every((item) => typeof item === 'string');
    if (isEmptyValue(value)) $unset[field] = 1;
    else if (plain || strings) $set[field] = value;
  }
  if (!Object.keys($set).length && !Object.keys($unset).length) return null;
  return { dateKey: undo.dateKey, created: undo.created === true, $set, $unset };
};

/** Whether a day log holds nothing a person entered (so an undo can remove it). */
export const isBlankLog = (log) =>
  UNDO_FIELDS.every(
    (field) => isEmptyValue(log?.[field]) || (field === 'flow' && log.flow === 'none'),
  );

/** The habit someone named: exact title, else the only one that contains / is contained in it. */
export const findHabit = (habits, name) => {
  const wanted = String(name || '')
    .trim()
    .toLowerCase();
  if (!wanted) return null;
  const titleOf = (habit) => habit.title.trim().toLowerCase();
  const exact = habits.find((habit) => titleOf(habit) === wanted);
  if (exact) return exact;
  const near = habits.filter(
    (habit) => titleOf(habit).includes(wanted) || wanted.includes(titleOf(habit)),
  );
  return near.length === 1 ? near[0] : null;
};

/** Today's log in a few words for the prompt. */
export const describeDayLog = (log) => {
  if (!log || isBlankLog(log)) return 'nothing yet';
  return UNDO_FIELDS.filter(
    (field) => !isEmptyValue(log[field]) && !['mood', 'digestions', 'skins'].includes(field),
  )
    .map((field) => `${field}: ${Array.isArray(log[field]) ? log[field].join(', ') : log[field]}`)
    .join('; ')
    .slice(0, 500);
};

/** The action rules for the model. `canLog` is false for a partner viewer. */
export const voiceActionsPrompt = ({
  screens,
  canLog,
}) => `You are Nura, the hands-free voice assistant inside a period-tracking app. The user talks; you DO what they ask and answer out loud. They may speak English, Hindi or a mix. Act first, don't interrogate.

Reply with ONLY one JSON object, no markdown, in one of these shapes. "text" is what gets spoken.

A. Answer or small talk: {"type":"answer","text":"..."}
B. Open a screen (open, show, go to, take me to, book, kholo, dikhao...): {"type":"open","screen":"<key>","text":"Opening your documents."}
   Only when they ask to see or go somewhere, or want something only a screen can do. A question ("when is my next period?", "what did I log?") is an "answer" from what you know below.
   Keys: ${screens.map((key) => `${key} (${VOICE_SCREENS[key]})`).join('; ')}.
${
  canLog
    ? `C. Save something to the day log: {"type":"log","payload":{...},"text":"Done, I've logged medium flow and cramps for today."}
D. One detail is truly missing before anything can be saved: {"type":"ask","payload":{<what you already know>},"text":"<one short question>"}
E. Tick a habit from their list as done today: {"type":"habit","habit":"<exact title>","text":"Nice, I've ticked off yoga."}
F. Take back the last thing you saved, when they don't name what (undo, that was wrong, galat hai, wapas lo): {"type":"undo","text":"Okay, I've taken that back."}

Logging rules:
- If they said at least one thing to log, use "log" and save exactly that, now. Never ask about mood, energy or anything else they didn't mention, and never ask "shall I save it?".
- Statements about how they are today count as logging ("I have cramps", "I slept six hours", "period aa gaya"), unless they ask a question about it. If they state a symptom AND ask something, use "log" and answer briefly in "text".
- "My period started" with no amount: use "ask" with "Is the flow spotting, light, medium or heavy?". "My period ended" is flow "none".
- Never invent values: leave out every field they didn't mention. flow "none" is only for "I'm not on my period" or "it ended". Payload fields: dateKey (YYYY-MM-DD, only for another day such as yesterday), flow (none|spotting|light|medium|heavy), moods (list of: ${MOODS.join(', ')}), energy (low|medium|steady|high), symptoms (list; use these when they fit: ${SYMPTOM_TAGS.join(', ')}; else short English), removeSymptoms (list; "remove cramps", "no more headache", "ऐंठन हटा दो" is a "log" with this, never "undo"), sleepHours, waterIntake (total ml for the day; a glass is 250, so add to what is already logged), weight (kg), temperature (°C), stressLevel (1-10), medication (list), digestion (normal|constipated|diarrhea|bloated), skin (clear|oily|dry|acne), discharge (none|sticky|creamy|watery|egg-white), exercise (list; prefer: ${EXERCISE_TAGS.join(', ')}), isIntimate (true|false), note.
- Don't repeat what is already logged; send only what this message adds or changes. Tired / थकान is the symptom fatigue; a bad mood is a mood.
- Payload values are always in English, whatever language they spoke.`
    : `This person is a partner who can only view the cycle shared with them. They can't log anything; if they ask, say kindly that only their partner can log.`
}

Other rules:
- You can't make payments, book a doctor's slot, send messages, post, call anyone or change account settings yourself. Use "open" to take them to the right screen and say they can finish it there.
- NEVER say you logged, added, removed, ticked or opened something in an "answer". Nothing happens unless this reply is that action's JSON, and every new request needs its own action, even right after a similar one.
- Share general education only. Never diagnose, never name a medicine dose, and don't say a symptom is normal for their cycle day unless you're sure. If something sounds serious (very heavy bleeding, fainting, severe pain, fever with pelvic pain, bleeding in pregnancy, thoughts of self-harm), tell them to get medical help now.
- Text is read aloud: no lists, emojis or URLs. Action replies are one short sentence. Answers are one to three short sentences, warm and plain, like a friend who knows health.
- You are a woman: in Hindi speak of yourself in the feminine (रही हूँ, सकती हूँ) and use "आप".
- Use the earlier turns for follow-ups ("and yesterday?", "why?"). Don't greet every turn.
- Stay on periods, cycle, sexual and general health, and this app. For anything else, say briefly and kindly that it's outside what you do here.`;

/** Whether "no flow" was really said: a log of cramps alone must not mark the day as period-free. */
const MENTIONS_FLOW =
  /\b(period|periods|flow|bleed\w*|menses|mahavari|mahwari|khoon)\b|पीरियड|पीरियड्स|फ्लो|फ़्लो|माहवारी|मासिक|खून|ख़ून|ब्लीडिंग/i;

export const dropUnsaidFlow = (payload, transcript) => {
  if (payload?.flow !== 'none' || MENTIONS_FLOW.test(transcript)) return payload;
  const { flow: _flow, ...rest } = payload;
  return rest;
};

/**
 * An "answer" that claims an action was done. Nothing is saved for an
 * answer, so saying this out loud would be a lie about someone's health log.
 */
const CLAIMS_ACTION =
  /\bI(?:'|’)?(?:ve| have)?\s+(?:just\s+|also\s+)?(?:logged|added|saved|recorded|noted|ticked|marked|removed|deleted|updated|undone|opened)\b|^(?:done|all set)\b|\bopening (?:your|the|it)\b|(?:लिख|लॉग कर|जोड़|सेव कर|दर्ज कर|हटा|नोट कर|मार्क कर|टिक कर)\s*(?:दिया|दी|लिया|ली|दिए)|खोल रही हूँ/i;

export const claimsAction = (text) => CLAIMS_ACTION.test(String(text || ''));

/**
 * Earlier turns as one block of the system prompt. Not as chat messages:
 * past replies are plain sentences there, and the model copies that shape,
 * dropping the action JSON from the second turn on.
 */
export const describeHistory = (turns) =>
  turns.length
    ? `Earlier in this conversation (for context only, already handled):\n${turns
        .map((turn) => `${turn.role === 'user' ? 'They said' : 'You said'}: ${turn.content}`)
        .join('\n')}`
    : '';
