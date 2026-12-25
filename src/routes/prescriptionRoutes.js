import express from 'express';
import { verifyPrescription } from '../controllers/prescriptionVerifyController.js';
import {
  noopLimiter,
  prescriptionVerifyLimiter,
  rateLimitEnabled,
} from '../middleware/rateLimiters.js';

const router = express.Router();

/**
 * @route   POST /api/prescriptions/verify
 * @desc    Check the QR code on a prescription. Body: { token }. 404 when Nura didn't issue it
 * @access  Public (the token is only on the prescription)
 */
router.post(
  '/verify',
  rateLimitEnabled ? prescriptionVerifyLimiter : noopLimiter,
  verifyPrescription,
);

export default router;
