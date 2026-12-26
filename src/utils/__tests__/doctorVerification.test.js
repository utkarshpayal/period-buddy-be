import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  changedLockedFields,
  compareNames,
  isBookingAllowed,
  parseRegistration,
  registrationKey,
  verifiedFields,
} from '../doctorVerification.js';
import {
  RegisterUnavailableError,
  exactRecords,
  findOnRegister,
  registrationDigits,
  searchTerms,
  toRecord,
} from '../nmcRegister.js';

const row = (over = {}) => ({
  id: 1,
  name: 'TEST DOCTOR',
  father_name: 'PRIVATE FATHER',
  dob: '01-01-1980',
  permanent_address: 'PRIVATE ADDRESS',
  registration_no: '12345',
  registration_date: '25-03-2005',
  state_code: 'KAR',
  year_of_info: 2005,
  qualification: 'M.B.B.S',
  additional_qualifications: [{ qualification: 'MS (OBG)', year: '2009' }],
  removed_status: null,
  ...over,
});
const answer = (rows, total = rows.length) => ({
  ok: true,
  json: async () => ({ success: true, data: rows, pagination: { total } }),
});

test('compareNames: order, titles and case do not matter', () => {
  assert.equal(compareNames('Dr. Asha Rao', 'RAO ASHA'), 'match');
  assert.equal(compareNames('Dr Asha Rao', 'ASHARAO'), 'match');
  assert.equal(compareNames('Dr. Asha Rao', 'ASHA K RAO'), 'partial');
  assert.equal(compareNames('A. Rao', 'ASHA RAO'), 'partial');
  assert.equal(compareNames('Dr. Asha Rao', 'ASHA IYER'), 'mismatch');
  assert.equal(compareNames('A R', 'ASHA RAO'), 'mismatch');
  assert.equal(compareNames('Dr.', 'ASHA RAO'), 'mismatch');
  assert.equal(compareNames('', ''), 'mismatch');
});

test('private register fields never leave toRecord', () => {
  const text = JSON.stringify(toRecord(row()));
  assert.doesNotMatch(text, /PRIVATE|1980/);
  assert.deepEqual(toRecord(row()).qualifications, ['M.B.B.S', 'MS (OBG)']);
  assert.equal(toRecord(row()).registrationYear, 2005);
});

test('removed doctors are recognised', () => {
  for (const value of [null, '', '0', 0]) {
    assert.equal(toRecord(row({ removed_status: value })).removed, false);
  }
  assert.equal(toRecord(row({ removed_status: '1' })).removed, true);
});

test('exactRecords: exact number, right council, duplicates once', () => {
  const wanted = { registrationNumber: 'KMC 12345', councilCode: 'KAR' };
  const rows = [
    row(),
    row({ id: 2 }),
    row({ id: 3, registration_no: '112345' }),
    row({ id: 4, state_code: 'TAM' }),
    row({ id: 5, name: 'SOMEONE ELSE', registration_no: 'KMC/12345' }),
  ];
  assert.deepEqual(
    exactRecords(rows, wanted).map((r) => r.recordId),
    ['1', '5'],
  );
  assert.equal(exactRecords([row(), row({ id: 2, removed_status: '1' })], wanted)[0].removed, true);
});

test('registration numbers compare by digits', () => {
  assert.equal(registrationDigits('DMC/R/012345'), '12345');
  assert.deepEqual(searchTerms('KMC 12345'), ['KMC 12345', '12345']);
  assert.deepEqual(searchTerms('2014/05/1234'), ['2014/05/1234']);
  assert.equal(registrationKey('KAR', 'KMC 12345'), registrationKey('KAR', '12345'));
});

test('findOnRegister tries the number without its prefix', async () => {
  const asked = [];
  const fetchImpl = async (url) => {
    const term = new URL(url).searchParams.get('reg_no');
    asked.push(term);
    return answer(term === '12345' ? [row()] : []);
  };
  const query = { registrationNumber: 'KMC 12345', councilCode: 'KAR' };
  const { records } = await findOnRegister(query, { fetchImpl });
  assert.equal(records.length, 1);
  assert.deepEqual(asked, ['KMC 12345', '12345']);
});

test('a down or changed register is an error, never "not registered"', async () => {
  const query = { registrationNumber: '1', councilCode: 'KAR' };
  for (const fetchImpl of [
    async () => ({ ok: false, status: 502 }),
    async () => ({ ok: true, json: async () => ({ html: true }) }),
    async () => {
      throw new Error('timeout');
    },
  ]) {
    await assert.rejects(findOnRegister(query, { fetchImpl }), RegisterUnavailableError);
  }
  const partial = await findOnRegister(query, { fetchImpl: async () => answer([], 900) });
  assert.equal(partial.incomplete, true);
});

test('changedLockedFields ignores values an old portal sends back unchanged', () => {
  const doctor = { name: 'Dr. Asha Rao', education: ['MBBS'], licenses: [], specialty: 'Gynac' };
  assert.deepEqual(
    changedLockedFields(doctor, { name: ' Dr. Asha  Rao ', education: ['MBBS'], licenses: [] }),
    [],
  );
  assert.deepEqual(changedLockedFields(doctor, { name: 'Dr. X', licenses: ['1'], bio: 'hi' }), [
    'name',
    'licenses',
  ]);
});

test('verifiedFields: register data wins, internal details stay in the review', () => {
  const { council } = parseRegistration({ registrationNumber: '1', councilCode: 'KAR' });
  const fields = verifiedFields({
    registrationNumber: 'KMC 12345',
    council,
    record: toRecord(row()),
    nameMatch: 'match',
    adminId: 'a1',
  });
  assert.deepEqual(fields.licenses, ['12345 (Karnataka Medical Council)']);
  assert.equal(fields.verification.source, 'nmc_register');
  assert.equal(JSON.stringify(fields.verification).includes('TEST DOCTOR'), false);
  const manual = verifiedFields({ registrationNumber: 'KMC 9', council, note: 'x', adminId: 'a' });
  assert.equal(manual.verification.source, 'manual');
  assert.equal(manual.verification.registrationYear, undefined);
});

test('parseRegistration needs a known council and a number', () => {
  assert.ok(parseRegistration({ registrationNumber: '1', councilCode: 'XXX' }).error);
  assert.ok(parseRegistration({ registrationNumber: 'abc', councilCode: 'KAR' }).error);
});

test('unverified doctors stay bookable until the switch is on', () => {
  const before = process.env.DOCTOR_VERIFICATION_REQUIRED;
  delete process.env.DOCTOR_VERIFICATION_REQUIRED;
  assert.equal(isBookingAllowed({}), true);
  process.env.DOCTOR_VERIFICATION_REQUIRED = 'true';
  assert.equal(isBookingAllowed({}), false);
  assert.equal(isBookingAllowed({ verification: { status: 'verified' } }), true);
  if (before === undefined) delete process.env.DOCTOR_VERIFICATION_REQUIRED;
  else process.env.DOCTOR_VERIFICATION_REQUIRED = before;
});
