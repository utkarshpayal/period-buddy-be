import { councilByCode } from '../constants/medicalCouncils.js';
import { registrationDigits } from './nmcRegister.js';

/**
 * Pure rules for doctor verification: which profile fields are locked, how a
 * name is compared with the register, and what a check writes on the Doctor.
 */

/**
 * Set by Nura when a doctor is added, then changed only by an approved
 * request: patients choose a doctor, and pharmacies trust a prescription, on these.
 */
export const LOCKED_FIELDS = ['name', 'specialty', 'experience', 'education', 'licenses'];

export const FIELD_LABELS = {
  name: 'name',
  specialty: 'specialty',
  experience: 'experience',
  education: 'qualifications',
  licenses: 'registration number',
};

const normal = (value) =>
  (Array.isArray(value) ? value : [value])
    .map((v) =>
      String(v ?? '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(Boolean)
    .join('|');

/** Locked fields in `updates` whose value really differs from the doctor's. */
export const changedLockedFields = (doctor, updates) =>
  LOCKED_FIELDS.filter(
    (field) => updates[field] !== undefined && normal(updates[field]) !== normal(doctor[field]),
  );

const TITLES = new Set(['DR', 'PROF', 'MR', 'MRS', 'MS', 'MISS', 'SMT', 'KUM', 'SHRI', 'SRI']);
const nameTokens = (name) =>
  String(name ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .split(/[^A-Z]+/)
    .filter((t) => t && !TITLES.has(t));

/**
 * 'match': the same words in any order. 'partial': one name fits inside the
 * other, initials included ("Asha Rao" / "RAO ASHA K"), with at least one full
 * word in common. 'mismatch': anything else.
 */
export const compareNames = (a, b) => {
  const left = nameTokens(a);
  const right = nameTokens(b);
  if (!left.length || !right.length) return 'mismatch';
  if ([...left].sort().join(' ') === [...right].sort().join(' ')) return 'match';
  if (left.join('') === right.join('')) return 'match';

  const [short, long] = left.length <= right.length ? [left, right] : [right, left];
  const free = [...long];
  let fullWords = 0;
  // Full words first, so an initial can't use up a word another token needs.
  for (const token of [...short].sort((x, y) => y.length - x.length)) {
    let at = free.indexOf(token);
    if (at >= 0 && token.length > 2) fullWords += 1;
    if (at < 0) {
      at = free.findIndex(
        (other) => (token.length === 1 || other.length === 1) && token[0] === other[0],
      );
    }
    if (at < 0) return 'mismatch';
    free.splice(at, 1);
  }
  return fullWords > 0 ? 'partial' : 'mismatch';
};

/** One registration per doctor: council + digits, however it was typed. */
export const registrationKey = (councilCode, registrationNumber) =>
  `${councilCode}:${registrationDigits(registrationNumber)}`;

/** As printed on prescriptions: a number alone doesn't say which council issued it. */
export const licenseLabel = (registrationNumber, councilName) =>
  `${registrationNumber} (${councilName})`;

/** `{ registrationNumber, council }` or `{ error }`. */
export const parseRegistration = (input) => {
  const registrationNumber = String(input?.registrationNumber ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  const council = councilByCode(input?.councilCode);
  if (!council) return { error: 'Choose the medical council' };
  if (!registrationDigits(registrationNumber) || registrationNumber.length > 40) {
    return { error: 'Enter a valid registration number' };
  }
  return { registrationNumber, council };
};

/** Fields for a doctor whose registration still has to be checked. */
export const unverifiedFields = ({ registrationNumber, council }) => ({
  licenses: [licenseLabel(registrationNumber, council.name)],
  verification: {
    status: 'unverified',
    registrationNumber,
    councilCode: council.code,
    councilName: council.name,
  },
  verificationReview: undefined,
});

/** Fields for a completed check. `record` is the register's row, or null for a manual one. */
export const verifiedFields = ({
  registrationNumber,
  council,
  record,
  nameMatch,
  note,
  adminId,
  now = new Date(),
}) => {
  const number = record?.registrationNumber || registrationNumber;
  return {
    licenses: [licenseLabel(number, council.name)],
    verification: {
      status: 'verified',
      source: record ? 'nmc_register' : 'manual',
      registrationNumber: number,
      councilCode: council.code,
      councilName: council.name,
      ...(record?.registrationYear && { registrationYear: record.registrationYear }),
      ...(record?.qualifications.length && { qualifications: record.qualifications }),
      verifiedAt: now,
    },
    verificationReview: {
      key: registrationKey(council.code, number),
      ...(record && { registeredName: record.name, nameMatch }),
      ...(note && { note }),
      verifiedBy: adminId,
    },
  };
};

export const isVerified = (doctor) => doctor?.verification?.status === 'verified';

/** Off by default, so doctors added before this existed stay bookable until checked. */
export const verificationRequired = () => process.env.DOCTOR_VERIFICATION_REQUIRED === 'true';

export const isBookingAllowed = (doctor) => !verificationRequired() || isVerified(doctor);
