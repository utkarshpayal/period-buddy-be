import User from '../models/User.js';
import { disconnectUser } from '../config/websocket.js';
import { ERROR_MESSAGES, SUCCESS_MESSAGES } from '../constants/errorMessages.js';
import { HTTP_STATUS } from '../constants/httpStatus.js';
import {
  getPasswordChangedTemplate,
  getPasswordResetOtpEmailTemplate,
} from '../templates/emailTemplates.js';
import logger from '../utils/logger.js';
import { sendMail } from '../utils/mailer.js';
import { hashOtp, OTP_EXPIRY_MINUTES, OTP_RESEND_COOLDOWN_SECONDS } from '../utils/otp.js';
import {
  canResetPassword,
  checkResetCode,
  createResetCode,
  extendResetCode,
} from '../utils/passwordReset.js';
import { sendError, sendResponse } from '../utils/sendResponse.js';
import { revokeAllSessions, startSession } from '../utils/sessions.js';

const normalize = (email) => String(email).trim().toLowerCase();

const badCode = (res) => sendError(res, HTTP_STATUS.BAD_REQUEST, ERROR_MESSAGES.RESET_CODE_INVALID);

/**
 * Step 1: email a code. Same answer whether or not the address has an
 * account, and the email isn't awaited, so neither reveals it.
 */
export const requestPasswordReset = async (req, res, next) => {
  try {
    const email = normalize(req.body.email);
    const user = await User.findOne({ email }).select(
      '+resetLastSentAt firstName role isActive deletedAt',
    );
    const lastSent = user?.resetLastSentAt?.getTime() ?? 0;
    const tooSoon = Date.now() - lastSent < OTP_RESEND_COOLDOWN_SECONDS * 1000;

    if (canResetPassword(user) && !tooSoon) {
      const otp = await createResetCode(user._id);
      sendMail({
        to: email,
        subject: 'Reset your Nura password',
        html: getPasswordResetOtpEmailTemplate({
          firstName: user.firstName,
          otp,
          expiryMinutes: OTP_EXPIRY_MINUTES,
        }),
      }).catch((error) => logger.error('password_reset_mail_failed', { error: error?.message }));
      logger.info('password_reset_requested', { userId: String(user._id) });
    } else {
      // Server log only: the answer below never says so. Without this, "no
      // email came" can't be told apart from a mail failure.
      const reason = !user ? 'no_account' : tooSoon ? 'too_soon' : 'not_allowed';
      logger.info('password_reset_skipped', { reason });
      await hashOtp('000000');
    }

    return sendResponse(res, HTTP_STATUS.OK, SUCCESS_MESSAGES.RESET_CODE_SENT, {
      email,
      expiresInMinutes: OTP_EXPIRY_MINUTES,
    });
  } catch (error) {
    next(error);
  }
};

/** Step 2: is the code right? It stays valid for step 3, which checks it again. */
export const verifyPasswordResetCode = async (req, res, next) => {
  try {
    const userId = await checkResetCode(normalize(req.body.email), req.body.code);
    if (!userId) return badCode(res);
    await extendResetCode(userId);
    return sendResponse(res, HTTP_STATUS.OK, SUCCESS_MESSAGES.RESET_CODE_VALID);
  } catch (error) {
    next(error);
  }
};

/**
 * Step 3: set the password, sign every device out and this one in. Also gives
 * a Google account a password; Google sign-in keeps working.
 */
export const resetPassword = async (req, res, next) => {
  try {
    const userId = await checkResetCode(normalize(req.body.email), req.body.code);
    if (!userId) return badCode(res);

    const user = await User.findById(userId).select('+password');
    if (!user) return badCode(res);
    user.password = req.body.newPassword; // hashed by the model's save hook
    user.isEmailVerified = true; // they just read a code from it
    user.lastLogin = new Date();
    await user.save();
    // The code works once, and a lock from wrong guesses no longer applies.
    await User.updateOne(
      { _id: userId },
      {
        $unset: { resetOtpHash: 1, resetOtpExpiresAt: 1, resetOtpAttempts: 1, lockUntil: 1 },
        $set: { failedLoginCount: 0 },
      },
    );

    await revokeAllSessions(user._id, 'password_reset');
    disconnectUser(user._id);
    const token = await startSession(user, req);

    sendMail({
      to: user.email,
      subject: 'Your Nura password was changed',
      html: getPasswordChangedTemplate({ firstName: user.firstName }),
    }).catch((error) => logger.error('password_changed_mail_failed', { error: error?.message }));
    logger.info('password_reset_done', { userId: String(user._id) });

    return sendResponse(res, HTTP_STATUS.OK, SUCCESS_MESSAGES.PASSWORD_RESET, user.toJSON(), token);
  } catch (error) {
    next(error);
  }
};
