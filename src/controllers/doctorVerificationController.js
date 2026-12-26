import Doctor from '../models/Doctor.js';
import ChangeRequest from '../models/ChangeRequest.js';
import { MEDICAL_COUNCILS, councilByName } from '../constants/medicalCouncils.js';
import { DEPARTMENTS } from '../config/permissions.js';
import { HTTP_STATUS } from '../constants/httpStatus.js';
import { registerApprovalHandler } from '../middleware/approvalGate.js';
import { isValidObjectId } from '../utils/apiHelpers.js';
import { recordAudit, AUDIT_ACTIONS } from '../utils/auditLog.js';
import {
  changedLockedFields,
  compareNames,
  isVerified,
  parseRegistration,
  registrationKey,
  unverifiedFields,
  verifiedFields,
} from '../utils/doctorVerification.js';
import logger from '../utils/logger.js';
import { REGISTER_URL, RegisterUnavailableError, lookupRegister } from '../utils/nmcRegister.js';
import { sendError, sendResponse } from '../utils/sendResponse.js';

const MIN_NOTE = 10;
const DUPLICATE_MESSAGE = 'Another doctor on Nura is already verified with this registration';

export class VerificationError extends Error {
  constructor(message, status = HTTP_STATUS.BAD_REQUEST) {
    super(message);
    this.status = status;
  }
}

const cleanNote = (value) =>
  String(value ?? '')
    .trim()
    .slice(0, 500);

const handle = (res, next, error) => {
  if (error instanceof VerificationError) return sendError(res, error.status, error.message);
  if (error instanceof RegisterUnavailableError) {
    logger.warn('nmc_register_unavailable', {
      action: 'nmc_register_unavailable',
      error: error.cause?.message,
    });
    return sendError(res, HTTP_STATUS.SERVICE_UNAVAILABLE, error.message);
  }
  if (error?.code === 11000 && error.keyPattern?.['verificationReview.key']) {
    return sendError(res, HTTP_STATUS.CONFLICT, DUPLICATE_MESSAGE);
  }
  return next(error);
};

/**
 * Check a registration and return the Doctor fields to save. The register is
 * read again here (from a short cache): the client only says which row it
 * picked, never what the row contains. Throws VerificationError.
 *
 * @param {object} input { method: 'register'|'manual', registrationNumber, councilCode, recordId?, note? }
 */
export const checkRegistration = async (input, { name, doctorId, adminId }) => {
  const parsed = parseRegistration(input);
  if (parsed.error) throw new VerificationError(parsed.error);
  const { registrationNumber, council } = parsed;
  const note = cleanNote(input.note);

  let record = null;
  let nameMatch;
  if (input.method === 'register') {
    const { records } = await lookupRegister({ registrationNumber, councilCode: council.code });
    record = records.find((r) => r.recordId === String(input.recordId ?? ''));
    if (!record) {
      throw new VerificationError(
        'That record is no longer on the register. Search again.',
        HTTP_STATUS.CONFLICT,
      );
    }
    if (record.removed) {
      throw new VerificationError(
        'The register marks this doctor as removed, so they cannot be verified',
        HTTP_STATUS.CONFLICT,
      );
    }
    nameMatch = compareNames(name, record.name);
    if (nameMatch === 'mismatch' && note.length < MIN_NOTE) {
      throw new VerificationError(
        'The name is different on the register. Explain why this is the same person.',
      );
    }
  } else if (input.method === 'manual') {
    if (note.length < MIN_NOTE) {
      throw new VerificationError('Say what you checked and where (at least 10 characters)');
    }
  } else {
    throw new VerificationError('Choose how the registration was checked');
  }

  const key = registrationKey(council.code, record?.registrationNumber || registrationNumber);
  const taken = await Doctor.exists({
    'verificationReview.key': key,
    ...(doctorId && { _id: { $ne: doctorId } }),
  });
  if (taken) throw new VerificationError(DUPLICATE_MESSAGE, HTTP_STATUS.CONFLICT);

  return verifiedFields({ registrationNumber, council, record, nameMatch, note, adminId });
};

/** GET /api/doctor/councils — the councils a registration can belong to. */
export const listCouncils = (req, res) =>
  sendResponse(res, HTTP_STATUS.OK, 'Councils fetched', {
    councils: MEDICAL_COUNCILS,
    registerUrl: REGISTER_URL,
  });

/** POST /api/doctor/admin/register-lookup — { registrationNumber, councilCode, name } */
export const lookupRegistration = async (req, res, next) => {
  try {
    const parsed = parseRegistration(req.body);
    if (parsed.error) return sendError(res, HTTP_STATUS.BAD_REQUEST, parsed.error);
    const { records, incomplete } = await lookupRegister({
      registrationNumber: parsed.registrationNumber,
      councilCode: parsed.council.code,
    });
    return sendResponse(res, HTTP_STATUS.OK, 'Register checked', {
      records: records.map((r) => ({ ...r, nameMatch: compareNames(req.body?.name, r.name) })),
      incomplete,
      registerUrl: REGISTER_URL,
    });
  } catch (error) {
    return handle(res, next, error);
  }
};

const loadDoctor = async (req) => {
  if (!isValidObjectId(req.params.id)) throw new VerificationError('Invalid doctor id');
  const doctor = await Doctor.findOne({ _id: req.params.id, deletedAt: null }).select(
    '+verificationReview',
  );
  if (!doctor) throw new VerificationError('Doctor not found', HTTP_STATUS.NOT_FOUND);
  return doctor;
};

/** POST /api/doctor/admin/:id/verify — see checkRegistration for the body. */
export const verifyDoctor = async (req, res, next) => {
  try {
    const doctor = await loadDoctor(req);
    const fields = await checkRegistration(req.body ?? {}, {
      name: doctor.name,
      doctorId: doctor._id,
      adminId: req.userId,
    });
    doctor.set(fields);
    // Nobody has filled in the qualifications yet: use the register's.
    if (!doctor.education?.length && fields.verification.qualifications) {
      doctor.education = fields.verification.qualifications;
    }
    await doctor.save();
    await recordAudit({
      req,
      action: AUDIT_ACTIONS.DOCTOR_VERIFIED,
      resourceType: 'doctor',
      resourceId: doctor._id,
      metadata: {
        source: fields.verification.source,
        registration: fields.licenses[0],
        nameMatch: fields.verificationReview.nameMatch,
        note: fields.verificationReview.note,
      },
    });
    return sendResponse(res, HTTP_STATUS.OK, 'Doctor verified', doctor);
  } catch (error) {
    return handle(res, next, error);
  }
};

/** Back to unverified, keeping the number so it can be checked again. */
export const clearVerification = (doctor) => {
  const { registrationNumber, councilCode, councilName } = doctor.verification ?? {};
  doctor.set({
    verification: { status: 'unverified', registrationNumber, councilCode, councilName },
    verificationReview: undefined,
  });
};

/** POST /api/doctor/admin/:id/unverify — { note } */
export const unverifyDoctor = async (req, res, next) => {
  try {
    const doctor = await loadDoctor(req);
    const note = cleanNote(req.body?.note);
    if (!isVerified(doctor)) throw new VerificationError('This doctor is not verified');
    if (note.length < MIN_NOTE) {
      throw new VerificationError('Say why the verification is being removed');
    }
    clearVerification(doctor);
    await doctor.save();
    await recordAudit({
      req,
      action: AUDIT_ACTIONS.DOCTOR_VERIFICATION_REMOVED,
      resourceType: 'doctor',
      resourceId: doctor._id,
      metadata: { note },
    });
    return sendResponse(res, HTTP_STATUS.OK, 'Verification removed', doctor);
  } catch (error) {
    return handle(res, next, error);
  }
};

/* ---------------------------------------------------------------------------
 * Doctor — ask for a change to the locked details
 * ------------------------------------------------------------------------- */

const REQUEST_KEY = 'doctor.profile_change';

/** The locked fields as the approver sees them, side by side with the request. */
const currentDetails = (doctor) => ({
  name: doctor.name,
  specialty: doctor.specialty,
  experience: doctor.experience,
  qualifications: doctor.education,
  registrationNumber: doctor.verification?.registrationNumber || doctor.licenses?.join(', '),
  medicalCouncil: doctor.verification?.councilName,
});

/**
 * The Doctor fields a request body asks for, or `{ error }`. Runs when the
 * doctor asks and again on approval.
 */
const requestedFields = (doctor, body) => {
  const fields = {};
  for (const [key, max] of [
    ['name', 80],
    ['specialty', 80],
    ['experience', 40],
  ]) {
    if (body[key] === undefined) continue;
    const value = String(body[key] ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!value) return { error: `Enter your ${key}` };
    if (value.length > max) return { error: `Your ${key} must be ${max} characters or fewer` };
    fields[key] = value;
  }
  if (body.qualifications !== undefined) {
    if (!Array.isArray(body.qualifications)) return { error: 'qualifications must be a list' };
    const list = body.qualifications.map((q) => String(q ?? '').trim()).filter(Boolean);
    if (!list.length || list.length > 10 || list.some((q) => q.length > 80)) {
      return { error: 'Add 1 to 10 qualifications of up to 80 characters each' };
    }
    fields.education = list;
  }
  let registration;
  if (body.registrationNumber !== undefined || body.medicalCouncil !== undefined) {
    registration = parseRegistration({
      registrationNumber: body.registrationNumber,
      councilCode: councilByName(body.medicalCouncil)?.code,
    });
    if (registration.error) return { error: registration.error };
    const current = doctor.verification ?? {};
    const same =
      current.councilCode === registration.council.code &&
      current.registrationNumber === registration.registrationNumber;
    if (same) registration = undefined;
  }
  const changed = changedLockedFields(doctor, fields);
  if (!changed.length && !registration) return { error: 'Nothing is different from your profile' };
  return { fields: Object.fromEntries(changed.map((key) => [key, fields[key]])), registration };
};

/** Applies an approved request (replayed as the doctor, see approvalGate.js). */
const applyProfileChange = async (req, res, next) => {
  try {
    const doctor = await Doctor.findOne({ userId: req.userId, deletedAt: null }).select(
      '+verificationReview',
    );
    if (!doctor) return sendError(res, HTTP_STATUS.NOT_FOUND, 'Doctor profile not found');
    const { error, fields, registration } = requestedFields(doctor, req.body);
    if (error) return sendError(res, HTTP_STATUS.BAD_REQUEST, error);
    doctor.set(fields);
    // The check was of the old name and number, so it no longer counts.
    if (registration) doctor.set(unverifiedFields(registration));
    else if (fields.name) clearVerification(doctor);
    await doctor.save();
    return sendResponse(res, HTTP_STATUS.OK, 'Profile updated', doctor);
  } catch (error) {
    return next(error);
  }
};
registerApprovalHandler(REQUEST_KEY, applyProfileChange);

const OWN_REQUEST_FIELDS = 'status summary body requesterNote reviewNote reviewedAt createdAt';

/** GET /api/doctor/me/change-requests — my latest requests, newest first. */
export const listMyChangeRequests = async (req, res, next) => {
  try {
    const requests = await ChangeRequest.find({ requestedBy: req.userId, key: REQUEST_KEY })
      .select(OWN_REQUEST_FIELDS)
      .sort({ createdAt: -1 })
      .limit(5)
      .lean();
    return sendResponse(res, HTTP_STATUS.OK, 'Requests fetched', requests);
  } catch (error) {
    return next(error);
  }
};

/** POST /api/doctor/me/change-requests — the changed fields plus `reason`. */
export const requestProfileChange = async (req, res, next) => {
  try {
    const doctor = await Doctor.findOne({ userId: req.userId, deletedAt: null });
    if (!doctor) return sendError(res, HTTP_STATUS.NOT_FOUND, 'Doctor profile not found');
    const reason = cleanNote(req.body?.reason);
    const { error, fields, registration } = requestedFields(doctor, req.body ?? {});
    if (error) return sendError(res, HTTP_STATUS.BAD_REQUEST, error);
    if (reason.length < MIN_NOTE) {
      return sendError(
        res,
        HTTP_STATUS.BAD_REQUEST,
        'Tell the Nura team why this needs to change (at least 10 characters)',
      );
    }
    if (
      await ChangeRequest.exists({ requestedBy: req.userId, key: REQUEST_KEY, status: 'pending' })
    ) {
      return sendError(
        res,
        HTTP_STATUS.CONFLICT,
        'You already have a request in review. Withdraw it to send a new one.',
      );
    }

    const { education, ...plain } = fields;
    const body = {
      ...plain,
      ...(education && { qualifications: education }),
      ...(registration && {
        registrationNumber: registration.registrationNumber,
        medicalCouncil: registration.council.name,
      }),
    };
    const current = currentDetails(doctor);
    const request = await ChangeRequest.create({
      key: REQUEST_KEY,
      department: DEPARTMENTS.CLINICAL,
      action: 'doctor_profile',
      resourceType: 'doctor',
      resourceId: String(doctor._id),
      summary: `${doctor.name}: change profile details`,
      body,
      before: Object.fromEntries(Object.keys(body).map((key) => [key, current[key]])),
      requestedBy: req.userId,
      requesterRole: req.user.role,
      requesterNote: reason,
    });
    await recordAudit({
      req,
      action: AUDIT_ACTIONS.CHANGE_REQUEST_CREATED,
      resourceType: 'change_request',
      resourceId: request._id,
      metadata: { key: REQUEST_KEY, targetId: String(doctor._id), fields: Object.keys(body) },
    });
    return sendResponse(res, HTTP_STATUS.CREATED, 'Request sent to the Nura team', request);
  } catch (error) {
    return next(error);
  }
};

/** POST /api/doctor/me/change-requests/:id/cancel — withdraw my pending request. */
export const cancelMyChangeRequest = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return sendError(res, HTTP_STATUS.BAD_REQUEST, 'Invalid request id');
    }
    const request = await ChangeRequest.findOneAndUpdate(
      { _id: req.params.id, requestedBy: req.userId, key: REQUEST_KEY, status: 'pending' },
      { status: 'cancelled', reviewedAt: new Date() },
      { new: true },
    ).select(OWN_REQUEST_FIELDS);
    if (!request) return sendError(res, HTTP_STATUS.NOT_FOUND, 'No pending request found');
    await recordAudit({
      req,
      action: AUDIT_ACTIONS.CHANGE_REQUEST_CANCELLED,
      resourceType: 'change_request',
      resourceId: request._id,
    });
    return sendResponse(res, HTTP_STATUS.OK, 'Request withdrawn', request);
  } catch (error) {
    return next(error);
  }
};
