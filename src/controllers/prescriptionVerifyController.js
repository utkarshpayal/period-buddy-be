import { checkPrescription } from '../utils/prescriptionVerify.js';
import { sendError, sendResponse } from '../utils/sendResponse.js';

/** POST /api/prescriptions/verify — `{ token }` from the QR code. */
export const verifyPrescription = async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    const result = await checkPrescription(req.body?.token);
    if (!result) return sendError(res, 404, 'This is not a prescription issued by Nura');
    return sendResponse(res, 200, 'Prescription checked', result);
  } catch (error) {
    next(error);
  }
};
