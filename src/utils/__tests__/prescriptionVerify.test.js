import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import forge from 'node-forge';
import { prescriptionView, renderPrescriptionHtml } from '../../templates/prescriptionTemplate.js';
import { drawPrescriptionPdf } from '../prescriptionPdf.js';
import { signPrescriptionPdf } from '../prescriptionSign.js';
import {
  checkPrescription,
  hashOf,
  initials,
  publicFacts,
  qrPath,
  verifyUrl,
} from '../prescriptionVerify.js';

const input = {
  consultation: {
    _id: '65f0c0ffee00000000abcdef',
    prescription: 'Tab. Iron',
    rx: {
      complaints: 'Tiredness',
      diagnosis: 'Anaemia',
      medicines: [
        {
          name: 'Tab. Iron',
          dose: '1 tablet',
          frequency: '1-0-0',
          timing: 'After food',
          duration: '30 days',
        },
      ],
    },
  },
  doctor: { name: 'Dr. Asha Rao', licenses: ['KMC 1'] },
  patient: { _id: '65f0c0ffee00000000123456', firstName: 'Priya', lastName: 'Demo' },
  issuedAt: new Date('2026-05-02'),
};

const p12For = (notAfter) => {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.validity.notBefore = new Date('2020-01-01');
  cert.validity.notAfter = notAfter;
  cert.setSubject([{ name: 'commonName', value: 'Test' }]);
  cert.setIssuer([{ name: 'commonName', value: 'Test' }]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  const der = forge.asn1.toDer(
    forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], 'pw', { algorithm: '3des' }),
  );
  return Buffer.from(der.getBytes(), 'binary').toString('base64');
};

test('the public check never shows who the patient is or why they came', () => {
  const facts = publicFacts(prescriptionView(input));
  assert.equal(facts.patientInitials, 'P. D.');
  assert.equal(facts.medicines[0].name, 'TAB. IRON');
  assert.doesNotMatch(JSON.stringify(facts), /Priya|Anaemia|Tiredness|NU-/);
  assert.equal(initials(''), '');
});

test('saving again is a new version even with the same words', () => {
  const one = { prescription: 'Iron ', prescribedAt: new Date('2026-05-02') };
  assert.equal(hashOf(one), hashOf({ ...one, prescription: 'Iron' }));
  assert.notEqual(hashOf(one), hashOf({ ...one, prescribedAt: new Date('2026-05-03') }));
});

test('a malformed code is refused before the database is asked', async () => {
  for (const bad of ['', undefined, { $ne: null }, ['a'.repeat(22)], 'short', 'x'.repeat(23)]) {
    assert.equal(await checkPrescription(bad), null);
  }
});

test('page and PDF carry the QR code, and say when cancelled', async () => {
  const qr = qrPath(verifyUrl('a'.repeat(22)));
  const html = renderPrescriptionHtml({ ...input, qr });
  assert.match(html, /Scan to check/);
  assert.doesNotMatch(html, /Cancelled by/);
  const cancelled = {
    ...input,
    qr,
    consultation: { ...input.consultation, prescriptionCancelledAt: new Date() },
  };
  assert.match(renderPrescriptionHtml(cancelled), /Do not use or dispense/);
  assert.ok((await drawPrescriptionPdf(cancelled)).length > 1000);
});

test('the signature covers the file and breaks on any change', async () => {
  const pdf = await drawPrescriptionPdf({ ...input, qr: qrPath(verifyUrl('a'.repeat(22))) });
  const who = { number: 'NURA-RX-1', doctorName: 'Dr. Asha Rao' };
  process.env.PRESCRIPTION_SIGNING_P12_PASSWORD = 'pw';
  process.env.PRESCRIPTION_SIGNING_P12 = p12For(new Date('2100-01-01'));
  const { buffer, signed } = await signPrescriptionPdf(pdf, who);
  assert.equal(signed, true);

  const digestMatches = (file) => {
    const raw = file.toString('latin1');
    const [a, b, c, d] = /\/ByteRange\s*\[\s*(\d+) (\d+) (\d+) (\d+)\s*\]/
      .exec(raw)
      .slice(1)
      .map(Number);
    assert.equal(c + d, file.length);
    const covered = Buffer.concat([file.subarray(a, a + b), file.subarray(c, c + d)]);
    const hex = raw.slice(b + 1, c - 1).replace(/(00)+$/, '');
    const der = Buffer.from(hex.length % 2 ? `${hex}0` : hex, 'hex');
    return der.includes(crypto.createHash('sha256').update(covered).digest());
  };
  assert.equal(digestMatches(buffer), true);
  const edited = Buffer.from(buffer);
  edited[200] ^= 1;
  assert.equal(digestMatches(edited), false);

  // An expired certificate, or none, gives the plain PDF rather than an error.
  process.env.PRESCRIPTION_SIGNING_P12 = p12For(new Date('2021-01-01'));
  assert.equal((await signPrescriptionPdf(pdf, who)).signed, false);
  delete process.env.PRESCRIPTION_SIGNING_P12;
  assert.deepEqual(await signPrescriptionPdf(pdf, who), { buffer: pdf, signed: false });
});
