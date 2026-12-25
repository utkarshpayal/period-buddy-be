import Consultation from '../models/Consultation.js';
import Doctor from '../models/Doctor.js';
import Document from '../models/Document.js';
import User from '../models/User.js';
import { prescriptionFileName, prescriptionNumber } from '../templates/prescriptionTemplate.js';
import logger from './logger.js';
import { drawPrescriptionPdf } from './prescriptionPdf.js';
import { signPrescriptionPdf } from './prescriptionSign.js';
import { ensurePrescriptionRecord, qrPath, verifyUrl } from './prescriptionVerify.js';
import { deleteFromS3, getSignedViewUrl, uploadBufferToS3 } from './s3.js';

/**
 * A doctor's prescription saved into the patient's Documents: a real,
 * private PDF `Document` (`source: 'consultation'`, one per consultation), so
 * it lists, previews, shares, and feeds the document summary, document chat
 * and health report like any upload, with the prescription text as its
 * `extractedText`. Written when the doctor saves it (`setPrescription`), and
 * caught up by `syncPrescriptionDocuments` for older ones.
 */

export const doctorLabel = (name) => {
  const trimmed = name?.trim();
  if (!trimmed) return '';
  return /^dr\.?\s/i.test(trimmed) ? trimmed : `Dr. ${trimmed}`;
};

/** The document's title: "Prescription from Dr. Asha Rao". */
export const prescriptionTitle = (doctorName) => {
  const doctor = doctorLabel(doctorName);
  return doctor ? `Prescription from ${doctor}` : 'Prescription from a Nura consultation';
};

/**
 * Create or refresh the patient's Document for one consultation's
 * prescription. Returns the Document, or null when there's nothing
 * prescribed. Throws on S3/PDF errors; callers decide how loud to be.
 */
export const savePrescriptionDocument = async (consultationId) => {
  const consultation = await Consultation.findById(consultationId)
    .select(
      'userId doctorId prescription rx scheduledFor slotTimezone prescribedAt prescriptionCancelledAt updatedAt',
    )
    .lean();
  const prescription = consultation?.prescription?.trim();
  if (!prescription) return null;

  const userId = consultation.userId?._id ?? consultation.userId;
  const [doctor, patient] = await Promise.all([
    Doctor.findById(consultation.doctorId)
      .select('name specialty education licenses hospital')
      .lean(),
    User.findById(userId).select('_id firstName lastName dateOfBirth gender').lean(),
  ]);
  const record = await ensurePrescriptionRecord({ consultation, doctor, patient });
  const { issuedAt } = record;
  const cancelled = Boolean(consultation.prescriptionCancelledAt);
  const title = `${cancelled ? 'Cancelled: ' : ''}${prescriptionTitle(doctor?.name)}`;

  // The QR code goes on first: the signature covers the finished file.
  const { buffer, signed } = await signPrescriptionPdf(
    await drawPrescriptionPdf({
      consultation,
      doctor,
      patient,
      issuedAt,
      title,
      qr: qrPath(verifyUrl(record.token)),
    }),
    { number: prescriptionNumber(consultation._id), doctorName: doctor?.name || 'Doctor' },
  );
  const originalFileName = prescriptionFileName({ issuedAt, doctorName: doctor?.name });
  const { key } = await uploadBufferToS3({
    buffer,
    mimeType: 'application/pdf',
    originalName: originalFileName,
    folder: `medical-documents/${userId}`,
  });

  // Saved through the document (not an update query) so the text is encrypted.
  const existing = await Document.findOne({ consultationId: consultation._id });
  const oldKey = existing?.fileKey;
  const document =
    existing ?? new Document({ consultationId: consultation._id, source: 'consultation' });
  Object.assign(document, {
    userId,
    title,
    docType: 'prescription',
    documentDate: issuedAt,
    fileKey: key,
    mimeType: 'application/pdf',
    originalFileName,
    fileSize: buffer.length,
    extractedText: cancelled ? `CANCELLED BY THE DOCTOR.\n${prescription}` : prescription,
    extractionStatus: 'done',
    source: 'consultation',
    prescriptionVersion: fileVersion(record.version, cancelled),
  });
  await document.save();
  if (oldKey && oldKey !== key) {
    deleteFromS3(oldKey).catch((error) =>
      logger.warn('prescription_document_old_file_delete_failed', {
        action: 'prescription_document_old_file_delete_failed',
        error: error.message,
      }),
    );
  }
  logger.info('prescription_document_saved', {
    action: 'prescription_document_saved',
    consultationId: String(consultation._id),
    created: !existing,
    signed,
  });
  return document;
};

const fileVersion = (version, cancelled) => `${version}${cancelled ? '-cancelled' : ''}`;

/**
 * A 10-minute link to the saved (signed) PDF of a prescription, first
 * rewriting a file that shows an older version. Null when storage is
 * unavailable: the app then makes its own PDF from the page.
 */
export const prescriptionPdfUrl = async (consultation) => {
  try {
    const [record, saved] = await Promise.all([
      ensurePrescriptionRecord({ consultation }), // made just before, by the page
      Document.findOne({ consultationId: consultation._id }).select('fileKey prescriptionVersion'),
    ]);
    const current = fileVersion(record.version, Boolean(consultation.prescriptionCancelledAt));
    const document =
      saved?.prescriptionVersion === current
        ? saved
        : await savePrescriptionDocument(consultation._id);
    return await getSignedViewUrl({ key: document.fileKey });
  } catch (error) {
    logger.error('prescription_pdf_url_failed', {
      action: 'prescription_pdf_url_failed',
      consultationId: String(consultation._id),
      error: error.message,
    });
    return null;
  }
};

/** Which consultations need their Document written or rewritten. */
export const staleConsultationIds = (consultations, documents) => {
  const savedAt = new Map(
    documents.map((d) => [String(d.consultationId), new Date(d.updatedAt).getTime()]),
  );
  return consultations
    .filter((c) => {
      const saved = savedAt.get(String(c._id));
      const written = new Date(c.prescribedAt || c.updatedAt || 0).getTime();
      return saved === undefined || saved < written;
    })
    .map((c) => c._id);
};

/**
 * Make sure every prescription this user has is saved in their Documents
 * (prescriptions written before this existed, or a save that failed). Cheap
 * when nothing's missing: two small queries. Never throws.
 */
export const syncPrescriptionDocuments = async (userId) => {
  try {
    const consultations = await Consultation.find({
      userId,
      prescription: { $exists: true, $nin: [null, ''] },
    })
      .select('_id prescribedAt updatedAt')
      .lean();
    if (!consultations.length) return;
    const documents = await Document.find({
      userId,
      consultationId: { $in: consultations.map((c) => c._id) },
    })
      .select('consultationId updatedAt')
      .lean();
    for (const id of staleConsultationIds(consultations, documents)) {
      try {
        await savePrescriptionDocument(id);
      } catch (error) {
        logger.error('prescription_document_sync_failed', {
          action: 'prescription_document_sync_failed',
          consultationId: String(id),
          error: error.message,
        });
      }
    }
  } catch (error) {
    logger.error('prescription_document_sync_error', {
      action: 'prescription_document_sync_error',
      error: error.message,
    });
  }
};
