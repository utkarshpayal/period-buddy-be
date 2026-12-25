import mongoose from 'mongoose';
import { encryptFields } from '../utils/fieldEncryption.js';

/**
 * One saved version of a prescription, behind the QR code printed on it
 * (utils/prescriptionVerify.js). The doctor saving again makes a new version;
 * the earlier ones then check as "replaced".
 */
const prescriptionRecordSchema = new mongoose.Schema(
  {
    // Random (128 bits), printed only on the prescription itself.
    token: { type: String, required: true, unique: true },
    consultationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Consultation', required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    version: { type: Number, required: true },
    contentHash: { type: String, required: true },
    issuedAt: { type: Date, required: true },
    cancelledAt: { type: Date },
    // JSON of what the check page shows, as it was printed.
    snapshot: { type: String, required: true },
  },
  { timestamps: true },
);

prescriptionRecordSchema.index({ consultationId: 1, version: 1 }, { unique: true });
prescriptionRecordSchema.plugin(encryptFields, { fields: ['snapshot'] });

export default mongoose.model('PrescriptionRecord', prescriptionRecordSchema);
