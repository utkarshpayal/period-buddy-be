/**
 * Small helpers shared by the Nura Together modules: seeded randomness (so
 * every couple in a round gets the same course, orders and scenes), room
 * codes and display-name sanitising.
 */
import crypto from 'crypto';

/** Deterministic PRNG (mulberry32): same seed, same sequence. Returns [0, 1). */
export const createRng = (seed) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export const randomSeed = () => crypto.randomInt(1, 2 ** 31 - 1);

export const pick = (rng, list) => list[Math.floor(rng() * list.length)];

export const shuffle = (rng, list) => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// No 0/O/1/I/L: codes get read out loud and typed on phones.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** "NURA-82K9". */
export const generateRoomCode = () => {
  let body = '';
  for (let i = 0; i < 4; i += 1) body += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return `NURA-${body}`;
};

/** Accepts "nura-82k9", "82K9", " NURA 82K9 " → "NURA-82K9", else null. */
export const normalizeRoomCode = (raw) => {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/^NURA/, '');
  if (cleaned.length !== 4) return null;
  for (const ch of cleaned) if (!CODE_ALPHABET.includes(ch)) return null;
  return `NURA-${cleaned}`;
};

// Deliberately short: names are shown to strangers in public rooms, so the
// obvious slurs and swears are masked. Not a moderation system.
const BLOCKED = [
  'fuck',
  'shit',
  'bitch',
  'cunt',
  'dick',
  'pussy',
  'slut',
  'whore',
  'nigg',
  'fag',
  'rape',
  'chutiya',
  'madarchod',
  'bhenchod',
  'behenchod',
  'randi',
  'gandu',
  'bsdk',
];

// Control characters, zero-width and bidi-override characters.
const isInvisible = (cp) =>
  cp <= 0x1f ||
  (cp >= 0x7f && cp <= 0x9f) ||
  (cp >= 0x200b && cp <= 0x200f) ||
  (cp >= 0x2028 && cp <= 0x202e) ||
  (cp >= 0x2060 && cp <= 0x206f);
const stripInvisible = (s) =>
  Array.from(s)
    .filter((ch) => !isInvisible(ch.codePointAt(0)))
    .join('');

/**
 * A display or team name safe to show other players: printable characters
 * only, no markup characters, single spaces, at most `max` characters, and
 * the blocked words masked. Returns '' when nothing usable is left.
 */
export const sanitizeName = (raw, max = 20) => {
  if (typeof raw !== 'string') return '';
  let s = stripInvisible(raw)
    .normalize('NFKC')
    .replace(/[<>&"'`\\{}[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  s = Array.from(s).slice(0, max).join('').trim();
  const lower = s.toLowerCase();
  for (const word of BLOCKED) {
    let idx = lower.indexOf(word);
    while (idx !== -1) {
      s = s.slice(0, idx) + '*'.repeat(word.length) + s.slice(idx + word.length);
      idx = lower.indexOf(word, idx + word.length);
    }
  }
  return s;
};

export const AVATARS = ['🦊', '🐼', '🐨', '🦁', '🐯', '🐰', '🐸', '🐵', '🦄', '🐙', '🐧', '🦉'];
export const TEAM_COLORS = ['#C2416F', '#6A5BC9', '#0F7A64', '#D9822B'];
export const DEFAULT_TEAM_NAMES = [
  'Team Lovebirds',
  'Team Forever',
  'Team Together',
  'Power Couple',
];
