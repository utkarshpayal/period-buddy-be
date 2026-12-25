/**
 * Checking that a prescription is genuine. Every version a doctor saves gets
 * a record with its own unguessable link, printed as a QR code. Whoever holds
 * the paper scans it and compares what Nura has on file with what's printed.
 *
 * The token sits after a # in the link, so it never reaches a web server's
 * logs or a Referer header; the page sends it to the API itself.
 */
import crypto from 'crypto';
import QRCode from 'qrcode';
import PrescriptionRecord from '../models/PrescriptionRecord.js';
import { prescriptionView } from '../templates/prescriptionTemplate.js';

const TOKEN = /^[A-Za-z0-9_-]{22}$/;

export const verifyUrl = (token) =>
  `${process.env.PRESCRIPTION_VERIFY_URL || 'https://thenura.care/verify'}#${token}`;

/** A QR code as an SVG path on a `size` × `size` grid (HTML and pdf-lib both draw it). */
export const qrPath = (text) => {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: 'M' });
  let path = '';
  for (let y = 0; y < modules.size; y += 1) {
    for (let x = 0; x < modules.size; x += 1) {
      if (!modules.get(y, x)) continue;
      let width = 1;
      while (x + width < modules.size && modules.get(y, x + width)) width += 1;
      path += `M${x} ${y}h${width}v1h-${width}z`;
      x += width;
    }
  }
  return { size: modules.size, path };
};

/** "Priya Demo" → "P. D." */
export const initials = (name) =>
  String(name || '')
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => `${[...part][0].toUpperCase()}.`)
    .join(' ');

/**
 * What the check page shows: enough to compare with the paper. No full
 * name, patient id, complaints or diagnosis.
 */
export const publicFacts = (view) => ({
  number: view.number,
  issuedOn: view.issuedStamp,
  doctorName: view.doctorName,
  qualifications: view.qualifications,
  registration: view.registration,
  patientInitials: initials(view.patientName),
  medicines: view.medicines.map((m) => ({
    name: m.name,
    dose: m.dose,
    frequency: m.frequency,
    timing: m.timing,
    duration: m.duration,
    notes: m.notes,
  })),
  text: view.text,
});

export const hashOf = ({ prescription, prescribedAt }) =>
  crypto
    .createHash('sha256')
    .update(
      JSON.stringify([
        String(prescription || '').trim(),
        prescribedAt ? new Date(prescribedAt).toISOString() : '',
      ]),
    )
    .digest('hex');

/** The record for the prescription as it is now, made the first time it's needed. */
export const ensurePrescriptionRecord = async ({ consultation, doctor, patient }) => {
  const contentHash = hashOf(consultation);
  const find = () => PrescriptionRecord.findOne({ consultationId: consultation._id, contentHash });
  const known = await find();
  if (known) return known;

  const issuedAt = consultation.prescribedAt || consultation.updatedAt || new Date();
  const latest = await PrescriptionRecord.findOne({ consultationId: consultation._id })
    .sort({ version: -1 })
    .select('version');
  try {
    return await PrescriptionRecord.create({
      token: crypto.randomBytes(16).toString('base64url'),
      consultationId: consultation._id,
      userId: consultation.userId?._id ?? consultation.userId,
      version: (latest?.version || 0) + 1,
      contentHash,
      issuedAt,
      cancelledAt: consultation.prescriptionCancelledAt,
      snapshot: JSON.stringify(
        publicFacts(prescriptionView({ consultation, doctor, patient, issuedAt })),
      ),
    });
  } catch (error) {
    // Two requests made it at once: the other one's is the record.
    const other = error.code === 11000 && (await find());
    if (other) return other;
    throw error;
  }
};

/** @returns the check page's data, or null for a link Nura never issued. */
export const checkPrescription = async (token) => {
  // Only ever a plain string in the query, never an object or array from the body.
  if (typeof token !== 'string' || !TOKEN.test(token)) return null;
  const record = await PrescriptionRecord.findOne({ token: { $eq: token } });
  if (!record) return null;
  const newer = await PrescriptionRecord.exists({
    consultationId: record.consultationId,
    version: { $gt: record.version },
  });
  return {
    status: record.cancelledAt ? 'cancelled' : newer ? 'replaced' : 'valid',
    ...JSON.parse(record.snapshot),
  };
};
