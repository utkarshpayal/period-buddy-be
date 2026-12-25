/**
 * The digital signature on a prescription PDF. It covers the whole file, so a
 * PDF reader shows who signed it and flags any later change.
 *
 * Uses the certificate in PRESCRIPTION_SIGNING_P12 (a base64 PKCS#12 file)
 * and PRESCRIPTION_SIGNING_P12_PASSWORD. That is one certificate for Nura as
 * the issuer, not the doctor's own. A certificate a licensed authority keeps
 * in its own hardware (eSign, a document-signer service) needs another
 * `Signer` here; nothing else changes. With no certificate set, PDFs are
 * saved unsigned and the QR code still verifies them.
 */
import forge from 'node-forge';
import { PDFDocument } from 'pdf-lib';
import { pdflibAddPlaceholder } from '@signpdf/placeholder-pdf-lib';
import { P12Signer } from '@signpdf/signer-p12';
import { SignPdf } from '@signpdf/signpdf';
import logger from './logger.js';

export const isSigningConfigured = () => Boolean(process.env.PRESCRIPTION_SIGNING_P12);

/** The signing certificate's dates; throws when the file or password is wrong. */
const certificateOf = (p12, passphrase) => {
  const parsed = forge.pkcs12.pkcs12FromAsn1(
    forge.asn1.fromDer(p12.toString('binary')),
    passphrase,
  );
  const bags = parsed.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] || [];
  const own = bags.find((bag) => bag.cert && !isIssuerOf(bag.cert, bags)) || bags[0];
  if (!own?.cert) throw new Error('no certificate in the file');
  return own.cert;
};
const isIssuerOf = (cert, bags) =>
  bags.some((bag) => bag.cert && bag.cert !== cert && bag.cert.isIssuer(cert));

/** @returns {Promise<{ buffer: Buffer, signed: boolean }>} never fails: an unsigned copy beats none. */
export const signPrescriptionPdf = async (buffer, { number, doctorName, at = new Date() }) => {
  if (!isSigningConfigured()) return { buffer, signed: false };
  try {
    const p12 = Buffer.from(process.env.PRESCRIPTION_SIGNING_P12, 'base64');
    const passphrase = process.env.PRESCRIPTION_SIGNING_P12_PASSWORD || '';
    const { validity } = certificateOf(p12, passphrase);
    if (at < validity.notBefore || at > validity.notAfter) {
      throw new Error('the signing certificate is expired or not valid yet');
    }
    const pdfDoc = await PDFDocument.load(buffer);
    pdflibAddPlaceholder({
      pdfDoc,
      reason: `Prescription ${number} by ${doctorName}`,
      contactInfo: 'hello@thenura.care',
      name: 'The Nura Care',
      location: 'India',
      signingTime: at,
      signatureLength: 16384, // room for a certificate chain
    });
    const prepared = Buffer.from(await pdfDoc.save({ useObjectStreams: false }));
    const signer = new P12Signer(p12, { passphrase });
    return { buffer: await new SignPdf().sign(prepared, signer, at), signed: true };
  } catch (error) {
    logger.error('prescription_sign_failed', {
      action: 'prescription_sign_failed',
      error: error.message,
    });
    return { buffer, signed: false };
  }
};
