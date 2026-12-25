import User from '../models/User.js';
import { isSelfDeletionBlocked } from './accountLifecycle.js';
import { compareOtp, generateOtp, getOtpExpiry, hashOtp, OTP_MAX_ATTEMPTS } from './otp.js';

/**
 * "Forgot password" by emailed code (controllers/passwordResetController.js).
 *
 * The reset endpoints are public, so nothing here may reveal whether an
 * address has an account: callers answer every failure the same way.
 */

/**
 * App accounts only. Staff and doctors can see other people's data and may
 * use their inbox as the second sign-in step, so an inbox alone must not be
 * enough to get in: an administrator resets those. Suspended accounts can't
 * sign in, so they can't reset either.
 */
export const canResetPassword = (user) =>
  Boolean(user) && user.isActive !== false && !user.deletedAt && !isSelfDeletionBlocked(user);

/** Store a fresh code on the account and return it, for the email. */
export const createResetCode = async (userId) => {
  const code = generateOtp();
  await User.updateOne(
    { _id: userId },
    {
      resetOtpHash: await hashOtp(code),
      resetOtpExpiresAt: getOtpExpiry(),
      resetOtpAttempts: 0,
      resetLastSentAt: new Date(),
    },
  );
  return code;
};

/**
 * The account id if `code` is right, else null. The attempt is counted before
 * the code is compared, in one atomic update, so parallel guesses can't get
 * past OTP_MAX_ATTEMPTS.
 */
export const checkResetCode = async (email, code) => {
  const user = await User.findOneAndUpdate(
    {
      email,
      resetOtpHash: { $exists: true },
      resetOtpExpiresAt: { $gt: new Date() },
      resetOtpAttempts: { $lt: OTP_MAX_ATTEMPTS },
    },
    { $inc: { resetOtpAttempts: 1 } },
  ).select('+resetOtpHash role isActive deletedAt');
  if (!user) {
    // Same work as a real check, so the time taken says nothing either.
    await hashOtp(String(code));
    return null;
  }
  const matches = await compareOtp(String(code), user.resetOtpHash);
  return matches && canResetPassword(user) ? user._id : null;
};

/** The code was right: give the person time to choose a password. */
export const extendResetCode = (userId) =>
  User.updateOne({ _id: userId }, { resetOtpExpiresAt: getOtpExpiry(), resetOtpAttempts: 0 });
