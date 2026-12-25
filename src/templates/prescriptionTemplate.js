/**
 * The printable prescription for a teleconsultation: one A4 HTML page that
 * the patient app turns into a PDF (expo-print) and the doctor portal prints.
 * Pure: everything it shows comes in as arguments, nothing is looked up.
 *
 * `prescriptionView` works out every fact on it once; this page and the PDF
 * saved to the patient's Documents (utils/prescriptionPdf.js) both draw from
 * it, so the two always say the same thing in the same order: letterhead,
 * prescriber and patient, complaints and diagnosis, the medicine table with
 * morning / noon / night columns, investigations, advice, follow-up, an
 * electronic signature (stated as text, never a fake handwritten one or a
 * seal) and the notes a pharmacist expects on an online prescription
 * (Telemedicine Practice Guidelines, India, 2020).
 * A prescription without the structured `rx` (older ones) prints its text.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { parseDoseSchedule } from '../utils/prescriptionRx.js';

const BRAND = '#C2416F';

/** The Nura mark, inlined so the page prints with no network fetch (~20 KB). */
export const NURA_MARK_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'assets',
  'brand',
  'nura-mark.png',
);
let markDataUri = null;
const nuraMarkDataUri = () => {
  if (markDataUri === null) {
    try {
      markDataUri = `data:image/png;base64,${fs.readFileSync(NURA_MARK_PATH).toString('base64')}`;
    } catch {
      markDataUri = '';
    }
  }
  return markDataUri;
};
const DEFAULT_ZONE = 'Asia/Kolkata';

const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const formatDate = (date, zone, options) => {
  if (!date) return '';
  try {
    return new Intl.DateTimeFormat('en-IN', { timeZone: zone || DEFAULT_ZONE, ...options }).format(
      new Date(date),
    );
  } catch {
    return new Intl.DateTimeFormat('en-IN', { timeZone: DEFAULT_ZONE, ...options }).format(
      new Date(date),
    );
  }
};

/** Whole years between a date of birth and `on`, or null. */
export const ageOn = (dateOfBirth, on = new Date()) => {
  if (!dateOfBirth) return null;
  const dob = new Date(dateOfBirth);
  const at = new Date(on);
  if (Number.isNaN(dob.getTime()) || Number.isNaN(at.getTime()) || dob > at) return null;
  let years = at.getUTCFullYear() - dob.getUTCFullYear();
  const beforeBirthday =
    at.getUTCMonth() < dob.getUTCMonth() ||
    (at.getUTCMonth() === dob.getUTCMonth() && at.getUTCDate() < dob.getUTCDate());
  if (beforeBirthday) years -= 1;
  return years >= 0 && years < 130 ? years : null;
};

/** "NURA-RX-1A2B3C4D": short, stable reference a pharmacy can quote back. */
export const prescriptionNumber = (consultationId) =>
  `NURA-RX-${String(consultationId ?? '')
    .slice(-8)
    .toUpperCase()}`;

/** "prescription-2026-10-08-dr-asha-rao.pdf" */
export const prescriptionFileName = ({ issuedAt, doctorName }) => {
  const day = formatDate(issuedAt || new Date(), DEFAULT_ZONE, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .split('/')
    .reverse()
    .join('-');
  const who = String(doctorName || 'doctor')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `prescription-${day}-${who || 'doctor'}.pdf`;
};

const GENDER_LABELS = { female: 'Female', male: 'Male', other: 'Other' };

/** Free text as lines: "- x" / "1. x" markers dropped, blanks removed. */
export const textLines = (text) =>
  String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*•]|\d{1,2}[.)])\s+/, '').trim())
    .filter(Boolean);

/**
 * Every fact a prescription shows, as plain strings ready to draw.
 *
 * @param {object} input
 * @param {object} input.consultation  _id, prescription, rx, scheduledFor, slotTimezone
 * @param {object} input.doctor        name, specialty, education[], licenses[], hospital
 * @param {object} input.patient       _id, firstName, lastName, dateOfBirth, gender
 * @param {Date}   [input.issuedAt]    when the prescription was written
 * @param {{ size: number, path: string }} [input.qr]  the check link as a QR code
 */
export const prescriptionView = ({ consultation, doctor, patient, issuedAt, qr }) => {
  const zone = consultation?.slotTimezone || DEFAULT_ZONE;
  const issued = issuedAt || consultation?.updatedAt || new Date();
  const age = ageOn(patient?.dateOfBirth, issued);
  const gender = GENDER_LABELS[String(patient?.gender || '').toLowerCase()] || '';
  const dateTime = {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  };
  const rx = consultation?.rx;
  const structured = Boolean(rx && (rx.medicines?.length || rx.advice || rx.investigations));
  return {
    number: prescriptionNumber(consultation?._id),
    qr: qr || null,
    cancelledOn: consultation?.prescriptionCancelledAt
      ? formatDate(consultation.prescriptionCancelledAt, zone, dateTime)
      : '',
    issuedDate: formatDate(issued, zone, { day: '2-digit', month: 'short', year: 'numeric' }),
    issuedStamp: formatDate(issued, zone, { ...dateTime, timeZoneName: 'short' }),
    consultedOn: consultation?.scheduledFor
      ? formatDate(consultation.scheduledFor, zone, dateTime)
      : '',
    doctorName: doctor?.name || 'Doctor',
    qualifications: (doctor?.education || []).filter(Boolean).join(', '),
    registration: (doctor?.licenses || []).filter(Boolean).join(', '),
    practice: [doctor?.specialty, doctor?.hospital].filter(Boolean).join(' · '),
    patientName:
      [patient?.firstName, patient?.lastName].filter(Boolean).join(' ').trim() || 'Patient',
    ageSex: [age !== null ? `${age} yrs` : '', gender].filter(Boolean).join(' / ') || '—',
    patientId: patient?._id ? `NU-${String(patient._id).slice(-6).toUpperCase()}` : '—',
    structured,
    complaints: structured ? textLines(rx.complaints) : [],
    diagnosis: structured ? textLines(rx.diagnosis) : [],
    medicines: structured
      ? (rx.medicines || []).map((m) => ({
          name: m.name.toUpperCase(),
          notes: m.notes || '',
          dose: m.dose || '—',
          // [morning, noon, night], or null when the frequency is words.
          schedule: parseDoseSchedule(m.frequency),
          frequency: m.frequency || '—',
          timing: m.timing || '—',
          duration: m.duration || '—',
        }))
      : [],
    investigations: structured ? textLines(rx.investigations) : [],
    advice: structured ? textLines(rx.advice) : [],
    followUp: structured ? rx.followUp || '' : '',
    text: structured ? '' : String(consultation?.prescription || '').trim(),
  };
};

export const PRESCRIPTION_NOTES = [
  'Issued after an online video consultation, in line with the Telemedicine Practice Guidelines (India, 2020). Not valid for narcotic or psychotropic medicines.',
  'Take medicines only as prescribed. In an emergency, call 112 or go to the nearest hospital.',
];

/** Free text as paragraphs: blank lines kept as spacing, nothing dropped. */
const textHtml = (text) =>
  String(text || '')
    .replace(/\r\n?/g, '\n')
    .trim()
    .split('\n')
    .map((line) => (line.trim() ? `<p>${escapeHtml(line)}</p>` : '<p class="gap"></p>'))
    .join('');

/** Three cells (morning, noon, night), or one across all three for words. */
const scheduleCells = (m) =>
  m.schedule
    ? m.schedule
        .map(
          (count, i) =>
            `<td class="slot${count === '0' ? ' off' : ''}" data-label="${['Morning', 'Noon', 'Night'][i]}"><b>${count === '0' ? '–' : escapeHtml(count)}</b></td>`,
        )
        .join('')
    : `<td class="slot words" colspan="3" data-label="How often">${escapeHtml(m.frequency)}</td>`;

const medicinesHtml = (medicines) => `
  <table class="meds">
    <thead>
      <tr><th class="n">#</th><th>Medicine</th><th class="dose">Dose</th><th class="slot">Morning</th><th class="slot">Noon</th><th class="slot">Night</th><th class="when">When</th><th class="dur">Duration</th></tr>
    </thead>
    <tbody>${medicines
      .map(
        (m, i) => `
      <tr>
        <td class="n">${i + 1}</td>
        <td class="name"><b>${escapeHtml(m.name)}</b>${m.notes ? `<small>${escapeHtml(m.notes)}</small>` : ''}</td>
        <td data-label="Dose">${escapeHtml(m.dose)}</td>
        ${scheduleCells(m)}
        <td data-label="When">${escapeHtml(m.timing)}</td>
        <td data-label="Duration">${escapeHtml(m.duration)}</td>
      </tr>`,
      )
      .join('')}
    </tbody>
  </table>`;

const listHtml = (label, lines) => {
  if (!lines.length) return '';
  const body =
    lines.length === 1
      ? `<p>${escapeHtml(lines[0])}</p>`
      : `<ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>`;
  return `<div class="block"><h3>${label}</h3><div class="text">${body}</div></div>`;
};

const pairHtml = (...blocks) =>
  blocks.some(Boolean) ? `<div class="pair">${blocks.join('')}</div>` : '';

const STYLES = `
  @page { size: A4; margin: 12mm 13mm; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    color: #2B0A1C; font-family: "Helvetica Neue", Helvetica, Roboto, Arial, sans-serif; font-size: 10pt; line-height: 1.45;
    -webkit-print-color-adjust: exact; print-color-adjust: exact;
  }
  h1, h2, h3, p, ul { margin: 0; padding: 0; }
  .sheet { display: flex; flex-direction: column; margin: 0 auto; max-width: 184mm; min-height: 268mm; }

  .head { align-items: center; border-bottom: 2px solid ${BRAND}; display: flex; gap: 20px; justify-content: space-between; padding-bottom: 12px; }
  .logo { align-items: center; display: flex; gap: 11px; }
  .logo img { height: 44px; width: auto; }
  .logo b { display: block; font-size: 17pt; font-weight: 700; letter-spacing: -0.02em; line-height: 1.1; }
  .logo small, .title small { color: #7A6470; display: block; font-size: 8.5pt; }
  .title { text-align: right; }
  .title h1 { font-size: 17pt; font-weight: 700; letter-spacing: -0.02em; line-height: 1.1; }

  .people { display: grid; gap: 24px; grid-template-columns: 1fr 1fr; padding: 14px 0; }
  .label, h3 { color: ${BRAND}; font-size: 8.5pt; font-weight: 700; }
  .people h2 { font-size: 13pt; font-weight: 700; letter-spacing: -0.01em; line-height: 1.25; margin-top: 2px; }
  .people p { color: #5C4551; font-size: 9pt; margin-top: 1px; }
  .people .reg { color: #2B0A1C; font-weight: 700; }
  .patient { border-left: 1px solid #EADFE4; padding-left: 24px; }
  .facts { color: #5C4551; display: grid; font-size: 9pt; gap: 1px 10px; grid-template-columns: auto 1fr; margin: 3px 0 0; }
  .facts dd { color: #2B0A1C; margin: 0; }

  .main { flex: 1 1 auto; }
  .pair { background: #FBF7F9; border-radius: 8px; display: grid; gap: 24px; grid-template-columns: 1fr 1fr; margin-bottom: 16px; padding: 11px 14px; page-break-inside: avoid; }
  .pair .block:only-child { grid-column: 1 / -1; }
  .text { margin-top: 2px; }
  .text p, .free p { white-space: pre-wrap; word-break: break-word; }
  .text p.gap, .free p.gap { height: 0.6em; }
  .text ul { padding-left: 14px; }
  .text li { margin-bottom: 2px; }
  .text li::marker { color: ${BRAND}; }
  .rx { align-items: center; display: flex; gap: 9px; margin-bottom: 7px; page-break-after: avoid; }
  .rx span { color: ${BRAND}; font-size: 18pt; font-weight: 700; letter-spacing: -0.02em; line-height: 1; }
  .rx h2 { font-size: 12pt; font-weight: 700; }
  .rx small { color: #7A6470; font-size: 9pt; margin-left: auto; }
  .free { font-size: 11pt; line-height: 1.65; }

  .meds { border-collapse: collapse; font-size: 9.5pt; margin-bottom: 16px; width: 100%; }
  .meds th { background: #2B0A1C; color: #fff; font-size: 8.5pt; font-weight: 700; padding: 7px 8px; text-align: left; }
  .meds th:first-child { border-radius: 6px 0 0 0; }
  .meds th:last-child { border-radius: 0 6px 0 0; }
  .meds td { border-bottom: 1px solid #EADFE4; padding: 9px 8px; vertical-align: middle; }
  .meds tr { page-break-inside: avoid; }
  .meds .n { color: #7A6470; text-align: center; width: 26px; }
  .meds th.n { color: #fff; }
  .meds .slot { padding-left: 3px; padding-right: 3px; text-align: center; width: 52px; }
  .meds td.slot { background: #FDF1F5; font-size: 11pt; }
  .meds td.slot.off b { color: #B9A5AF; font-weight: 400; }
  .meds td.slot.words { font-size: 9.5pt; font-weight: 700; }
  .meds th.dose { width: 74px; }
  .meds th.when { width: 92px; }
  .meds th.dur { width: 78px; }
  .meds .name { min-width: 48mm; }
  .meds .name b { display: block; font-size: 10pt; }
  .meds .name small { color: #5C4551; display: block; font-size: 8.5pt; margin-top: 1px; }

  .follow { align-items: center; border: 1px solid ${BRAND}; border-radius: 8px; display: flex; gap: 12px; padding: 9px 14px; page-break-inside: avoid; }
  .follow b { font-size: 11pt; }

  .sign { align-items: flex-end; display: flex; gap: 24px; justify-content: space-between; padding-top: 24px; page-break-inside: avoid; }
  .cancelled { background: #FDECEA; border: 1px solid #B42318; border-radius: 8px; color: #B42318; font-size: 11pt; font-weight: 700; margin-top: 14px; padding: 9px 14px; }
  .verify { align-items: center; display: flex; gap: 12px; }
  .verify svg { flex: none; height: 25mm; width: 25mm; }
  .verify { color: #5C4551; font-size: 8.5pt; line-height: 1.5; }
  .verify b { color: #2B0A1C; }
  .who { border-top: 1.5px solid #2B0A1C; min-width: 68mm; padding-top: 6px; }
  .who b { display: block; font-size: 11pt; }
  .who small { color: #5C4551; display: block; font-size: 8.5pt; }
  .foot { border-top: 1px solid #EADFE4; color: #7A6470; font-size: 7.5pt; line-height: 1.5; margin-top: 14px; padding-top: 8px; page-break-inside: avoid; }

  @media screen {
    body { background: #F1E9ED; padding: 24px 12px; }
    .sheet { background: #fff; border-radius: 4px; box-shadow: 0 1px 3px rgba(43, 10, 28, 0.08), 0 16px 40px rgba(43, 10, 28, 0.1); max-width: 210mm; min-height: 297mm; padding: 12mm 13mm; }
  }
  /* On a phone the table becomes one card per medicine: nothing to pinch or scroll sideways. */
  @media screen and (max-width: 600px) {
    body { background: #fff; font-size: 11.5pt; padding: 0; }
    .sheet { border-radius: 0; box-shadow: none; min-height: 0; padding: 18px 16px 28px; }
    .head, .sign { align-items: flex-start; flex-direction: column; }
    .title { text-align: left; }
    .people, .pair { gap: 14px; grid-template-columns: 1fr; }
    .patient { border-left: 0; border-top: 1px solid #EADFE4; padding: 14px 0 0; }
    .people p, .facts, .who small, .verify, .logo small, .title small, .rx small { font-size: 10pt; }
    .label, h3 { font-size: 10pt; }
    .foot { font-size: 9pt; }
    .meds, .meds tbody { display: block; }
    .meds thead { display: none; }
    .meds tr { border: 1px solid #EADFE4; border-radius: 10px; display: grid; gap: 10px; grid-template-columns: repeat(3, 1fr); margin-bottom: 10px; padding: 12px; }
    .meds td { border: 0; padding: 0; }
    .meds .n { display: none; }
    .meds .name { grid-column: 1 / -1; min-width: 0; }
    .meds .name b { font-size: 12pt; }
    .meds .name small { font-size: 10pt; }
    .meds td.slot { border-radius: 8px; order: 1; padding: 6px 4px; width: auto; }
    .meds td.slot.words { font-size: 11pt; grid-column: 1 / -1; }
    .meds td[data-label] { font-size: 11pt; order: 2; }
    .meds td.slot[data-label] { order: 1; }
    .meds td[data-label]::before { color: #7A6470; content: attr(data-label); display: block; font-size: 9.5pt; font-weight: 400; }
    .who { min-width: 0; width: 100%; }
  }
`;

/** @returns {string} a complete HTML document; see `prescriptionView` for the input. */
export const renderPrescriptionHtml = (input) => {
  const v = prescriptionView(input);
  const e = escapeHtml;
  const mark = nuraMarkDataUri();
  const count = v.medicines.length;

  const body = v.structured
    ? `
    ${pairHtml(listHtml('Chief complaints', v.complaints), listHtml('Diagnosis', v.diagnosis))}
    ${
      count
        ? `<div class="rx"><span>Rx</span><h2>Medicines</h2><small>${count} ${count === 1 ? 'medicine' : 'medicines'}</small></div>${medicinesHtml(v.medicines)}`
        : ''
    }
    ${pairHtml(listHtml('Investigations advised', v.investigations), listHtml('Advice', v.advice))}
    ${v.followUp ? `<div class="follow"><span class="label">Follow-up</span><b>${e(v.followUp)}</b></div>` : ''}`
    : `
    <div class="rx"><span>Rx</span></div>
    <div class="free">${textHtml(v.text)}</div>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Prescription ${e(v.number)} · ${e(v.patientName)}</title>
<style>${STYLES}</style>
</head>
<body>
<main class="sheet">
  <header class="head">
    <div class="logo">
      ${mark ? `<img src="${mark}" alt="" />` : ''}
      <div><b>Nura</b><small>The Nura Care · Women's health clinic</small></div>
    </div>
    <div class="title">
      <h1>Prescription</h1>
      <small>${e(v.number)} · ${e(v.issuedDate)}</small>
    </div>
  </header>
  ${v.cancelledOn ? `<p class="cancelled">Cancelled by the doctor on ${e(v.cancelledOn)}. Do not use or dispense.</p>` : ''}

  <section class="people">
    <div>
      <span class="label">Prescribed by</span>
      <h2>${e(v.doctorName)}</h2>
      ${v.qualifications ? `<p>${e(v.qualifications)}</p>` : ''}
      ${v.practice ? `<p>${e(v.practice)}</p>` : ''}
      ${v.registration ? `<p class="reg">Reg. No. ${e(v.registration)}</p>` : ''}
    </div>
    <div class="patient">
      <span class="label">Patient</span>
      <h2>${e(v.patientName)}</h2>
      <dl class="facts">
        <dt>Age / Sex</dt><dd>${e(v.ageSex)}</dd>
        <dt>Patient ID</dt><dd>${e(v.patientId)}</dd>
        ${v.consultedOn ? `<dt>Consulted</dt><dd>${e(v.consultedOn)} (video)</dd>` : ''}
      </dl>
    </div>
  </section>

  <section class="main" aria-label="Prescription">${body}
  </section>

  <section class="sign">
    <div class="verify">
      ${
        v.qr
          ? `<svg viewBox="0 0 ${v.qr.size} ${v.qr.size}" shape-rendering="crispEdges" role="img" aria-label="QR code to check this prescription"><path d="${v.qr.path}" fill="#2B0A1C" /></svg><span><b>Scan to check</b><br />that this prescription is<br />genuine and current</span>`
          : `<span>To verify, write to <b>hello@thenura.care</b><br />with the number <b>${e(v.number)}</b></span>`
      }
    </div>
    <div class="who">
      <small>Electronically signed by</small>
      <b>${e(v.doctorName)}</b>
      <small>${e([v.qualifications, v.registration ? `Reg. No. ${v.registration}` : ''].filter(Boolean).join(' · '))}</small>
      <small>${e(v.issuedStamp)}</small>
    </div>
  </section>

  <footer class="foot">${PRESCRIPTION_NOTES.map((n) => `<p>${e(n)}</p>`).join('')}</footer>
</main>
</body>
</html>`;
};
