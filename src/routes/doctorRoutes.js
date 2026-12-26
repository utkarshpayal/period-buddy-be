import express from 'express';
import * as doctorController from '../controllers/doctorController.js';
import * as verificationController from '../controllers/doctorVerificationController.js';
import * as twoFactorController from '../controllers/twoFactorController.js';
import * as walletController from '../controllers/doctorWalletController.js';
import * as referralController from '../controllers/referralController.js';
import * as doctorCommunityController from '../controllers/doctorCommunityController.js';
import { uploadContentMedia } from '../controllers/uploadController.js';
import { authenticate, authorize } from '../middleware/authMiddleware.js';
import { requirePermission } from '../middleware/rbac.js';
import { PERMISSIONS } from '../config/permissions.js';
import { imageUpload, mediaUpload } from '../middleware/mediaUpload.js';
import * as videoCallController from '../controllers/videoCallController.js';
import {
  authLimiter,
  noopLimiter,
  rateLimitEnabled,
  referralLimiter as referralRateLimiter,
  videoAttendanceLimiter,
  videoJoinLimiter,
} from '../middleware/rateLimiters.js';

const router = express.Router();
const videoLimiter = rateLimitEnabled ? videoJoinLimiter : noopLimiter;
const attendanceLimiter = rateLimitEnabled ? videoAttendanceLimiter : noopLimiter;

/* ---------------------------------------------------------------------------
 * Public — accept an invite
 * ------------------------------------------------------------------------- */

/**
 * @route   POST /api/doctor/set-password
 * @desc    Set password from an invite token and log in
 * @access  Public
 */
router.post('/set-password', doctorController.setPasswordFromInvite);

/* ---------------------------------------------------------------------------
 * Admin — invite & manage gynecologists
 * ------------------------------------------------------------------------- */

router.post(
  '/invite',
  authenticate,
  requirePermission(PERMISSIONS.DOCTORS_MANAGE),
  doctorController.inviteDoctor,
);
router.get(
  '/admin/list',
  authenticate,
  requirePermission(PERMISSIONS.DOCTORS_READ),
  doctorController.listDoctorsForAdmin,
);
router.patch(
  '/admin/:id',
  authenticate,
  requirePermission(PERMISSIONS.DOCTORS_MANAGE),
  doctorController.updateDoctorByAdmin,
);
/**
 * @route   GET /api/doctor/councils
 * @desc    Medical councils a registration can belong to, and the NMC register's page
 * @access  Private
 */
router.get('/councils', authenticate, verificationController.listCouncils);
/**
 * @route   POST /api/doctor/admin/register-lookup
 * @desc    Find a registration on the NMC register ({ registrationNumber, councilCode, name })
 * @access  Private (doctors.manage)
 */
router.post(
  '/admin/register-lookup',
  authenticate,
  requirePermission(PERMISSIONS.DOCTORS_MANAGE),
  verificationController.lookupRegistration,
);
/**
 * @route   POST /api/doctor/admin/:id/verify
 * @desc    Verify a doctor's registration ({ method, registrationNumber, councilCode, recordId?, note? })
 * @access  Private (doctors.manage)
 */
router.post(
  '/admin/:id/verify',
  authenticate,
  requirePermission(PERMISSIONS.DOCTORS_MANAGE),
  verificationController.verifyDoctor,
);
/**
 * @route   POST /api/doctor/admin/:id/unverify
 * @desc    Take a doctor's verification back ({ note })
 * @access  Private (doctors.manage)
 */
router.post(
  '/admin/:id/unverify',
  authenticate,
  requirePermission(PERMISSIONS.DOCTORS_MANAGE),
  verificationController.unverifyDoctor,
);
/**
 * @route   POST /api/doctor/admin/:id/avatar
 * @desc    Set a doctor's profile photo (multipart `file`, image up to 5 MB);
 *          DELETE removes it
 * @access  Private (doctors.manage)
 */
router.post(
  '/admin/:id/avatar',
  authenticate,
  requirePermission(PERMISSIONS.DOCTORS_MANAGE),
  imageUpload.single('file'),
  doctorController.uploadDoctorAvatarByAdmin,
);
router.delete(
  '/admin/:id/avatar',
  authenticate,
  requirePermission(PERMISSIONS.DOCTORS_MANAGE),
  doctorController.removeDoctorAvatarByAdmin,
);
router.post(
  '/admin/:id/resend-invite',
  authenticate,
  requirePermission(PERMISSIONS.DOCTORS_MANAGE),
  doctorController.resendInvite,
);
/**
 * @route   POST /api/doctor/admin/:id/reset-2fa
 * @desc    Turn off a doctor's authenticator app (lost phone and recovery codes)
 * @access  Private (doctors.manage)
 */
router.post(
  '/admin/:id/reset-2fa',
  authenticate,
  requirePermission(PERMISSIONS.DOCTORS_MANAGE),
  twoFactorController.resetDoctorTwoFactor,
);
router.delete(
  '/admin/:id',
  authenticate,
  requirePermission(PERMISSIONS.DOCTORS_MANAGE),
  doctorController.deactivateDoctor,
);
/**
 * @route   POST /api/doctor/admin/:id/reactivate
 * @desc    Undo a deactivation (login and weekly slots back, bookings stay paused)
 * @access  Private (doctors.manage)
 */
router.post(
  '/admin/:id/reactivate',
  authenticate,
  requirePermission(PERMISSIONS.DOCTORS_MANAGE),
  doctorController.reactivateDoctor,
);
/**
 * @route   DELETE /api/doctor/admin/:id/account
 * @desc    Delete a doctor for good (refused while their wallet holds money)
 * @access  Private (doctors.manage)
 */
router.delete(
  '/admin/:id/account',
  authenticate,
  requirePermission(PERMISSIONS.DOCTORS_MANAGE),
  doctorController.deleteDoctorAccount,
);

/* ---------------------------------------------------------------------------
 * Doctor — everything below requires the doctor role
 * ------------------------------------------------------------------------- */

router.get('/me', authenticate, authorize('doctor'), doctorController.getMyProfile);
router.put('/me', authenticate, authorize('doctor'), doctorController.updateMyProfile);
/**
 * @route   GET /api/doctor/me/change-requests
 * @desc    My latest requests to change locked profile details
 * @access  Private (doctor)
 */
router.get(
  '/me/change-requests',
  authenticate,
  authorize('doctor'),
  verificationController.listMyChangeRequests,
);
/**
 * @route   POST /api/doctor/me/change-requests
 * @desc    Ask the Nura team to change locked details ({ reason, name?, specialty?, experience?, qualifications?, registrationNumber?, medicalCouncil? })
 * @access  Private (doctor)
 */
router.post(
  '/me/change-requests',
  authenticate,
  authorize('doctor'),
  verificationController.requestProfileChange,
);
/**
 * @route   POST /api/doctor/me/change-requests/:id/cancel
 * @desc    Withdraw my pending request
 * @access  Private (doctor)
 */
router.post(
  '/me/change-requests/:id/cancel',
  authenticate,
  authorize('doctor'),
  verificationController.cancelMyChangeRequest,
);
/**
 * @route   POST /api/doctor/me/avatar
 * @desc    Upload own profile photo (multipart `file`, image up to 5 MB); DELETE removes it
 * @access  Private (doctor)
 */
router.post(
  '/me/avatar',
  authenticate,
  authorize('doctor'),
  imageUpload.single('file'),
  doctorController.uploadMyAvatar,
);
router.delete('/me/avatar', authenticate, authorize('doctor'), doctorController.removeMyAvatar);

router.get('/dashboard', authenticate, authorize('doctor'), doctorController.getDashboard);

router.get('/consultations', authenticate, authorize('doctor'), doctorController.getConsultations);
/**
 * @route   GET /api/doctor/consultations/:id
 * @desc    One of the doctor's bookings, with the patient
 * @access  Private (doctor)
 */
router.get(
  '/consultations/:id',
  authenticate,
  authorize('doctor'),
  doctorController.getConsultation,
);
router.get(
  '/consultations/:id/patient',
  authenticate,
  authorize('doctor'),
  doctorController.getConsultationPatient,
);
router.get(
  '/consultations/:id/messages',
  authenticate,
  authorize('doctor'),
  doctorController.getConsultationMessages,
);
router.post(
  '/consultations/:id/message',
  authenticate,
  authorize('doctor'),
  doctorController.sendConsultationMessage,
);
/**
 * @route   POST /api/doctor/consultations/:id/call/decline
 * @desc    Decline a ringing video call from the patient
 * @access  Private (doctor)
 */
router.post(
  '/consultations/:id/call/decline',
  authenticate,
  authorize('doctor'),
  doctorController.declineCall,
);
/**
 * @route   POST /api/doctor/consultations/:id/video/join
 * @desc    Short-lived moderator token for this consultation's Jitsi room (assigned doctor, inside the join window)
 * @access  Private (doctor)
 */
router.post(
  '/consultations/:id/video/join',
  authenticate,
  authorize('doctor'),
  videoLimiter,
  videoCallController.joinAsDoctor,
);
/**
 * @route   POST /api/doctor/consultations/:id/video/attendance
 * @desc    Informational joined/left report from the call screen ({ event }); never changes the session
 * @access  Private (doctor)
 */
router.post(
  '/consultations/:id/video/attendance',
  authenticate,
  authorize('doctor'),
  attendanceLimiter,
  videoCallController.reportDoctorAttendance,
);
/**
 * @route   GET /api/doctor/consultations/:id/prescription
 * @desc    The printable prescription the patient downloads ({ html, fileName, number })
 * @access  Private (doctor)
 */
router.get(
  '/consultations/:id/prescription',
  authenticate,
  authorize('doctor'),
  doctorController.getPrescriptionDocument,
);
router.patch(
  '/consultations/:id/prescription',
  authenticate,
  authorize('doctor'),
  doctorController.setPrescription,
);
/**
 * @route   POST /api/doctor/consultations/:id/prescription/cancel
 * @desc    Withdraw a prescription (its QR check then says cancelled; the patient is notified)
 * @access  Private (doctor)
 */
router.post(
  '/consultations/:id/prescription/cancel',
  authenticate,
  authorize('doctor'),
  doctorController.cancelPrescription,
);
router.patch(
  '/consultations/:id/complete',
  authenticate,
  authorize('doctor'),
  doctorController.completeConsultation,
);
router.patch(
  '/consultations/:id/cancel',
  authenticate,
  authorize('doctor'),
  doctorController.cancelConsultation,
);

router.get('/payments', authenticate, authorize('doctor'), doctorController.getPayments);

/* ---------------------------------------------------------------------------
 * Doctor — wallet & withdrawals (utils/doctorWallet.js)
 * ------------------------------------------------------------------------- */

// Adding a payout method checks the password: cap wrong guesses like login.
const passwordLimiter = rateLimitEnabled ? authLimiter : noopLimiter;
const doctorOnly = [authenticate, authorize('doctor')];

/**
 * @route   GET /api/doctor/wallet
 * @desc    Wallet balances (available, on hold, withdrawn), commission and withdrawal rules, payout methods
 * @access  Private (doctor)
 */
router.get('/wallet', ...doctorOnly, walletController.getWallet);

/**
 * @route   GET /api/doctor/wallet/payouts
 * @desc    The doctor's withdrawals, newest first (?page=&limit=)
 * @access  Private (doctor)
 */
router.get('/wallet/payouts', ...doctorOnly, walletController.getMyPayouts);

/**
 * @route   POST /api/doctor/wallet/payouts
 * @desc    Request a withdrawal { amount, methodId } with an Idempotency-Key header
 * @access  Private (doctor)
 */
router.post('/wallet/payouts', ...doctorOnly, walletController.createPayoutRequest);

/**
 * @route   POST /api/doctor/wallet/payouts/:id/cancel
 * @desc    Cancel a withdrawal that is still awaiting approval
 * @access  Private (doctor)
 */
router.post('/wallet/payouts/:id/cancel', ...doctorOnly, walletController.cancelMyPayout);

/**
 * @route   POST /api/doctor/wallet/methods
 * @desc    Add a bank account or UPI ID for withdrawals (needs the account password)
 * @access  Private (doctor)
 */
router.post('/wallet/methods', passwordLimiter, ...doctorOnly, walletController.addMethod);

/**
 * @route   DELETE /api/doctor/wallet/methods/:id
 * @desc    Remove a payout method
 * @access  Private (doctor)
 */
router.delete('/wallet/methods/:id', ...doctorOnly, walletController.removeMethod);

/**
 * @route   POST /api/doctor/wallet/methods/:id/default
 * @desc    Make a payout method the default
 * @access  Private (doctor)
 */
router.post('/wallet/methods/:id/default', ...doctorOnly, walletController.makeDefaultMethod);

/* ---------------------------------------------------------------------------
 * Doctor — refer a colleague (controllers/referralController.js)
 * ------------------------------------------------------------------------- */

/**
 * @route   GET /api/doctor/referrals
 * @desc    My referrals, commission-free sessions left and the program rules
 * @access  Private (doctor)
 */
router.get('/referrals', ...doctorOnly, referralController.getMyReferrals);

/* ---------------------------------------------------------------------------
 * Doctor — answer community posts (shown in the app as "Medically verified")
 * ------------------------------------------------------------------------- */

/**
 * @route   GET /api/doctor/community
 * @desc    Community posts, authors hidden (?view=unanswered|mine|all&category=&search=&page=&limit=)
 * @access  Private (doctor)
 */
router.get('/community', ...doctorOnly, doctorCommunityController.listPosts);

/**
 * @route   GET /api/doctor/community/:id
 * @desc    One post with its comments, authors hidden
 * @access  Private (doctor)
 */
router.get('/community/:id', ...doctorOnly, doctorCommunityController.getPost);

/**
 * @route   POST /api/doctor/community/:id/answers
 * @desc    Answer a post as a verified gynecologist ({ content, showName })
 * @access  Private (doctor)
 */
router.post('/community/:id/answers', ...doctorOnly, doctorCommunityController.answerPost);

/**
 * @route   DELETE /api/doctor/community/:id/answers/:commentId
 * @desc    Remove your own answer
 * @access  Private (doctor)
 */
router.delete(
  '/community/:id/answers/:commentId',
  ...doctorOnly,
  doctorCommunityController.deleteAnswer,
);

/**
 * @route   POST /api/doctor/referrals
 * @desc    Refer a colleague { name, email, phone?, note? }
 * @access  Private (doctor)
 */
// Each referral emails an invite: a per-account daily cap on top of the open-referral cap.
const referralLimiter = rateLimitEnabled ? referralRateLimiter : noopLimiter;
router.post('/referrals', ...doctorOnly, referralLimiter, referralController.createMyReferral);

/**
 * @route   DELETE /api/doctor/referrals/:id
 * @desc    Withdraw a referral that is still in review
 * @access  Private (doctor)
 */
router.delete('/referrals/:id', ...doctorOnly, referralController.withdrawMyReferral);

router.get('/availability', authenticate, authorize('doctor'), doctorController.getAvailability);
router.put('/availability', authenticate, authorize('doctor'), doctorController.setAvailability);

/**
 * @route   GET /api/doctor/availability/schedule
 * @desc    Weekly hours, date overrides (special hours / days off) and booking rules
 * @access  Private (doctor)
 */
router.get(
  '/availability/schedule',
  authenticate,
  authorize('doctor'),
  doctorController.getSchedule,
);

/**
 * @route   PUT /api/doctor/availability/schedule
 * @desc    Replace weekly hours, date overrides and booking rules; lists booked sessions now outside hours
 * @access  Private (doctor)
 */
router.put(
  '/availability/schedule',
  authenticate,
  authorize('doctor'),
  doctorController.saveSchedule,
);

// Reel video / thumbnail uploads for the clinician portal — same S3 handler
// as the admin content upload, but scoped to the doctor role.
router.post(
  '/media/upload',
  authenticate,
  authorize('doctor'),
  mediaUpload.single('file'),
  uploadContentMedia,
);

router.get('/reels', authenticate, authorize('doctor'), doctorController.getMyReels);
router.post('/reels', authenticate, authorize('doctor'), doctorController.createReel);
router.put('/reels/:id', authenticate, authorize('doctor'), doctorController.updateReel);
router.delete('/reels/:id', authenticate, authorize('doctor'), doctorController.deleteReel);

export default router;
