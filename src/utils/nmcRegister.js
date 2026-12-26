import { createMemoCache } from './memoCache.js';

/**
 * Looks a doctor up on the National Medical Commission's public Indian Medical
 * Register, the same search its own page uses. It is not a published API: it
 * can change or go down, so every caller needs the manual path too
 * (utils/doctorVerification.js). One admin-triggered lookup at a time, never
 * in bulk.
 *
 * The register also returns date of birth, father's name and home address.
 * `toRecord` drops them here, so they are never stored, logged or sent on.
 */
export const REGISTER_URL = 'https://nmc.org.in/information-desk/indian-medical-register';
const SEARCH_URL = 'https://nmc.org.in/indian-medical-register/search';
const TIMEOUT_MS = 12_000;
const PAGE_SIZE = 500;
const MAX_QUALIFICATIONS = 4;

export class RegisterUnavailableError extends Error {
  constructor(cause) {
    super("The NMC register isn't responding. Try again in a minute, or verify by hand.");
    this.cause = cause;
  }
}

const clean = (value, max = 120) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

/** Every digit of a registration number, without leading zeros: "DMC/R/012345" → "12345". */
export const registrationDigits = (value) =>
  String(value ?? '')
    .replace(/\D/g, '')
    .replace(/^0+/, '');

/**
 * What to type into the register's search, best first. Doctors write "KMC
 * 12345" where the register holds "12345" (and Delhi holds "DMC/R/12345").
 */
export const searchTerms = (registrationNumber) => {
  const raw = clean(registrationNumber, 40);
  const withoutPrefix = raw.replace(/^[^\d]+/, '');
  // "12345-A". With several groups ("2014/05/1234") one alone matches far too much.
  const groups = raw.match(/\d+/g) || [];
  const onlyNumber = groups.length === 1 ? groups[0] : '';
  return [...new Set([raw, withoutPrefix, onlyNumber].filter(Boolean))];
};

/** null, "" and 0 mean on the register; anything else is treated as removed. */
const isRemoved = (value) => !['', '0', 'false', 'null'].includes(clean(value).toLowerCase());

const yearOf = (row) => {
  const year = Number(/(\d{4})/.exec(clean(row.registration_date))?.[1] ?? row.year_of_info);
  return year >= 1900 && year <= new Date().getFullYear() ? year : null;
};

export const toRecord = (row) => {
  const extra = Array.isArray(row.additional_qualifications) ? row.additional_qualifications : [];
  const qualifications = [row.qualification, ...extra.map((q) => q?.qualification)]
    .map((q) => clean(q, 80))
    .filter((q) => q && q !== '-');
  return {
    recordId: String(row.id),
    name: clean(row.name),
    registrationNumber: clean(row.registration_no, 40),
    councilCode: clean(row.state_code, 8),
    registrationYear: yearOf(row),
    qualifications: [...new Set(qualifications)].slice(0, MAX_QUALIFICATIONS),
    removed: isRemoved(row.removed_status),
  };
};

/**
 * Only the rows with this exact number in this council: the register's own
 * search is a substring match, so "12345" also returns "112345". The register
 * holds some doctors twice; identical rows are shown once (a removed copy wins).
 */
export const exactRecords = (rows, { registrationNumber, councilCode }) => {
  const digits = registrationDigits(registrationNumber);
  if (!digits) return [];
  const unique = new Map();
  for (const row of rows) {
    const record = toRecord(row);
    if (record.councilCode !== councilCode) continue;
    if (registrationDigits(record.registrationNumber) !== digits) continue;
    const key = `${record.name}|${record.registrationNumber}|${record.registrationYear}`;
    const seen = unique.get(key);
    if (!seen || (record.removed && !seen.removed)) unique.set(key, record);
  }
  return [...unique.values()];
};

const search = async (term, councilCode, fetchImpl) => {
  const query = new URLSearchParams({
    search_type: 'advance',
    reg_no: term,
    state: councilCode,
    page: '1',
    per_page: String(PAGE_SIZE),
  });
  let body;
  try {
    const response = await fetchImpl(`${SEARCH_URL}?${query}`, {
      headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 (registration check)' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    body = await response.json();
  } catch (error) {
    throw new RegisterUnavailableError(error);
  }
  // A changed response must read as "unavailable", never as "not registered".
  if (body?.success !== true || !Array.isArray(body.data)) {
    throw new RegisterUnavailableError(new Error('Unexpected response'));
  }
  return { rows: body.data, total: Number(body.pagination?.total) || body.data.length };
};

/**
 * `{ records, incomplete }`. `incomplete` = there were more substring matches
 * than one page holds and none on it was exact, so "not found" isn't certain.
 */
export const findOnRegister = async (
  { registrationNumber, councilCode },
  { fetchImpl = fetch } = {},
) => {
  let incomplete = false;
  for (const term of searchTerms(registrationNumber)) {
    const { rows, total } = await search(term, councilCode, fetchImpl);
    const records = exactRecords(rows, { registrationNumber, councilCode });
    if (records.length) return { records, incomplete: false };
    if (total > rows.length) incomplete = true;
  }
  return { records: [], incomplete };
};

// Looking a doctor up and then verifying them are two requests: ask NMC once.
const cache = createMemoCache({ ttlMs: 10 * 60 * 1000, maxEntries: 100 });
export const lookupRegister = ({ registrationNumber, councilCode }) =>
  cache.memo(`${councilCode}:${clean(registrationNumber, 40).toUpperCase()}`, () =>
    findOnRegister({ registrationNumber, councilCode }),
  );
