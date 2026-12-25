import { body, validationResult } from 'express-validator';
import { ERROR_MESSAGES } from '../constants/errorMessages.js';
import { validatePasswordStrength } from '../utils/password.js';

const normalizeProfilePicture = (value) => {
  if (value === undefined || value === null || typeof value !== 'string') {
    return undefined;
  }

  const trimmedValue = value.trim();
  if (!trimmedValue) {
    return undefined;
  }

  try {
    const url = new URL(trimmedValue);
    return ['http:', 'https:'].includes(url.protocol) ? trimmedValue : undefined;
  } catch {
    return undefined;
  }
};

export const validateSignup = [
  body('firstName')
    .trim()
    .notEmpty()
    .withMessage('First name is required')
    .isLength({ min: 2, max: 50 })
    .withMessage('First name must be between 2 and 50 characters'),

  body('lastName')
    .optional({ nullable: true })
    .trim()
    .isLength({ max: 50 })
    .withMessage('Last name must be at most 50 characters'),

  body('email')
    .trim()
    .notEmpty()
    .withMessage('Email is required')
    .isEmail()
    .withMessage(ERROR_MESSAGES.INVALID_EMAIL)
    .normalizeEmail({ gmail_remove_dots: false }),

  body('password')
    .notEmpty()
    .withMessage('Password is required')
    .isLength({ min: 8 })
    .withMessage('Password must be at least 8 characters')
    .custom((value) => {
      if (!validatePasswordStrength(value)) {
        throw new Error(ERROR_MESSAGES.INVALID_PASSWORD_FORMAT);
      }
      return true;
    }),

  body('phone').optional().trim().isMobilePhone().withMessage(ERROR_MESSAGES.INVALID_PHONE),

  body('dateOfBirth').optional().isISO8601().withMessage('Invalid date format'),

  body('gender')
    .optional()
    .isIn(['male', 'female', 'other', 'prefer_not_to_say'])
    .withMessage('Invalid gender'),

  body('role').optional().isIn(['user', 'partner']).withMessage('Invalid role'),
];

export const validateVerifyOtp = [
  body('email')
    .trim()
    .notEmpty()
    .withMessage('Email is required')
    .isEmail()
    .withMessage(ERROR_MESSAGES.INVALID_EMAIL)
    .normalizeEmail({ gmail_remove_dots: false }),

  body('otp')
    .trim()
    .notEmpty()
    .withMessage('Verification code is required')
    .isLength({ min: 6, max: 6 })
    .withMessage('Verification code must be 6 digits')
    .isNumeric()
    .withMessage('Verification code must be numeric'),
];

export const validateResendOtp = [
  body('email')
    .trim()
    .notEmpty()
    .withMessage('Email is required')
    .isEmail()
    .withMessage(ERROR_MESSAGES.INVALID_EMAIL)
    .normalizeEmail({ gmail_remove_dots: false }),
];

export const validateGoogleAuth = [
  body('idToken').trim().notEmpty().withMessage(ERROR_MESSAGES.GOOGLE_TOKEN_MISSING),
];

export const validateLogin = [
  body('email')
    .trim()
    .notEmpty()
    .withMessage('Email is required')
    .isEmail()
    .withMessage(ERROR_MESSAGES.INVALID_EMAIL)
    .normalizeEmail({ gmail_remove_dots: false }),

  body('password').notEmpty().withMessage('Password is required'),
];

export const validateOnboarding = [
  body('dateOfBirth')
    .notEmpty()
    .withMessage('Date of birth is required')
    .isISO8601()
    .withMessage('Invalid date format'),

  body('gender')
    .notEmpty()
    .withMessage('Gender is required')
    .isIn(['male', 'female', 'other', 'prefer_not_to_say'])
    .withMessage('Invalid gender'),

  body('phone')
    .optional({ nullable: true, checkFalsy: true })
    .trim()
    .isMobilePhone()
    .withMessage(ERROR_MESSAGES.INVALID_PHONE),

  body('profilePicture').customSanitizer(normalizeProfilePicture),
];

export const validateProfileUpdate = [
  body('firstName')
    .optional()
    .trim()
    .isLength({ min: 2, max: 50 })
    .withMessage('First name must be between 2 and 50 characters'),

  body('lastName')
    .optional({ nullable: true })
    .trim()
    .isLength({ max: 50 })
    .withMessage('Last name must be at most 50 characters'),

  body('phone')
    .optional({ nullable: true, checkFalsy: true })
    .trim()
    .isMobilePhone()
    .withMessage(ERROR_MESSAGES.INVALID_PHONE),

  body('dateOfBirth')
    .optional({ nullable: true, checkFalsy: true })
    .isISO8601()
    .withMessage('Invalid date format'),

  body('gender')
    .optional({ nullable: true, checkFalsy: true })
    .isIn(['male', 'female', 'other', 'prefer_not_to_say'])
    .withMessage('Invalid gender'),

  body('profilePicture').customSanitizer(normalizeProfilePicture),

  body('notificationsEnabled')
    .optional()
    .isBoolean()
    .withMessage('notificationsEnabled must be a boolean'),

  body('anonymousCommunityMode')
    .optional()
    .isBoolean()
    .withMessage('anonymousCommunityMode must be a boolean'),
];

export const validateChangePassword = [
  body('currentPassword').notEmpty().withMessage('Current password is required'),

  body('newPassword')
    .notEmpty()
    .withMessage('New password is required')
    .isLength({ min: 8 })
    .withMessage('Password must be at least 8 characters')
    .custom((value) => {
      if (!validatePasswordStrength(value)) {
        throw new Error(ERROR_MESSAGES.INVALID_PASSWORD_FORMAT);
      }
      return true;
    }),
];

export const validateDeleteAccount = [
  body('password').notEmpty().withMessage('Password is required'),
];

// Self-service deletion (marketing site "delete my data" page) — unauthenticated,
// so identity is proven purely by possession of the email inbox via OTP.
export const validateRequestSelfDeletion = [
  body('email')
    .trim()
    .notEmpty()
    .withMessage('Email is required')
    .isEmail()
    .withMessage(ERROR_MESSAGES.INVALID_EMAIL)
    .normalizeEmail({ gmail_remove_dots: false }),
];

export const validateConfirmSelfDeletion = [
  body('email')
    .trim()
    .notEmpty()
    .withMessage('Email is required')
    .isEmail()
    .withMessage(ERROR_MESSAGES.INVALID_EMAIL)
    .normalizeEmail({ gmail_remove_dots: false }),

  body('code')
    .trim()
    .notEmpty()
    .withMessage('Confirmation code is required')
    .isLength({ min: 6, max: 6 })
    .withMessage('Confirmation code must be 6 digits')
    .isNumeric()
    .withMessage('Confirmation code must be numeric'),
];

const resetEmail = () =>
  body('email')
    .trim()
    .notEmpty()
    .withMessage('Email is required')
    .isEmail()
    .withMessage(ERROR_MESSAGES.INVALID_EMAIL)
    .normalizeEmail({ gmail_remove_dots: false });

const resetCode = () =>
  body('code')
    .trim()
    .matches(/^\d{6}$/)
    .withMessage('The code must be 6 digits');

// Forgot password: request a code, check it, set the new password.
export const validateRequestPasswordReset = [resetEmail()];
export const validateVerifyPasswordReset = [resetEmail(), resetCode()];
export const validateResetPassword = [
  resetEmail(),
  resetCode(),
  body('newPassword')
    .custom(validatePasswordStrength)
    .withMessage(ERROR_MESSAGES.INVALID_PASSWORD_FORMAT),
];

export const handleValidationErrors = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(422).json({
      success: false,
      statusCode: 422,
      message: 'Validation failed',
      errors: errors.array().map((error) => ({
        field: error.path || error.param,
        message: error.msg,
      })),
    });
  }
  next();
};
