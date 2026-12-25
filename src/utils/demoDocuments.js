/**
 * Made-up doctors, prescriptions, lab reports, a scan and a bill for demo
 * accounts, as real PDF files. Shared by scripts/localDemo.js and
 * scripts/createDemoUser.js; nothing in the running API uses it. Every page
 * is stamped SAMPLE, so none can pass for a real medical document.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';
import { PDFDocument, degrees, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { prescriptionFileName } from '../templates/prescriptionTemplate.js';
import { at } from './demoDayLogs.js';
import { prescriptionTitle } from './prescriptionDocumentStore.js';
import { drawPrescriptionPdf, wrapText } from './prescriptionPdf.js';
import { rxToText } from './prescriptionRx.js';
import { uploadBufferToS3 } from './s3.js';

const FONT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'fonts');
const embed = (doc, name) => {
  doc.registerFontkit(fontkit);
  return doc.embedFont(fs.readFileSync(path.join(FONT_DIR, `Arimo-${name}.ttf`)));
};

export const DOCTORS = [
  {
    name: 'Dr. Asha Rao',
    email: 'demo.asha@example.com',
    specialty: 'Obstetrician & Gynaecologist',
    education: ['MBBS', 'MS (OBG)'],
    licenses: ['DEMO 000001'],
    hospital: 'Nura Demo Clinic, Bengaluru',
    pricePerSession: 599,
    experience: '12 years',
    bio: 'Demo doctor. PCOS, period problems and hormonal health.',
    languages: ['English', 'Hindi', 'Kannada'],
  },
  {
    name: 'Dr. Meera Iyer',
    email: 'demo.meera@example.com',
    specialty: 'Gynaecologist',
    education: ['MBBS', 'DGO', 'DNB'],
    licenses: ['DEMO 000002'],
    hospital: 'Nura Demo Clinic, Chennai',
    pricePerSession: 499,
    experience: '8 years',
    bio: 'Demo doctor. Period pain, anaemia and adolescent health.',
    languages: ['English', 'Tamil', 'Hindi'],
  },
];

// Sample text for layout only; not treatment advice.
export const PRESCRIPTIONS = [
  {
    doctor: 0,
    daysAgo: 6,
    rx: {
      complaints:
        'Irregular periods for 5 months, with a gap of up to 41 days\nHeavy flow on days 1–2 with cramps\nTiredness',
      diagnosis: 'Irregular cycles, under evaluation for PCOS\nMild iron-deficiency anaemia',
      medicines: [
        {
          name: 'Tab. Ferrous ascorbate 100 mg + Folic acid 1.5 mg',
          dose: '1 tablet',
          frequency: '0-1-0',
          timing: 'After lunch',
          duration: '3 months',
          notes: 'Not with tea, coffee or milk',
        },
        {
          name: 'Tab. Mefenamic acid 500 mg',
          dose: '1 tablet',
          frequency: '1-0-1',
          timing: 'After food',
          duration: '3 days',
          notes: 'Only on painful period days',
        },
        {
          name: 'Cap. Vitamin D3 60000 IU',
          dose: '1 capsule',
          frequency: 'Once a week',
          timing: 'After breakfast',
          duration: '8 weeks',
          notes: '',
        },
        {
          name: 'Tab. Myo-inositol 1 g',
          dose: '1 tablet',
          frequency: '1-0-1',
          timing: 'Before food',
          duration: '3 months',
          notes: '',
        },
      ],
      investigations:
        'CBC and serum ferritin\nTSH, prolactin\nFasting glucose and insulin\nPelvic ultrasound, day 2–5 of the cycle',
      advice:
        'Iron-rich food: leafy greens, dates, lentils\n30 minutes of brisk walking, 5 days a week\nKeep logging periods and flow in the app\nCome sooner if you soak a pad every hour',
      followUp: 'After 4 weeks, with the reports',
    },
  },
  {
    doctor: 1,
    daysAgo: 58,
    rx: {
      complaints: 'Painful periods and lower back ache on days 1 and 2',
      diagnosis: 'Primary dysmenorrhoea',
      medicines: [
        {
          name: 'Tab. Drotaverine 80 mg',
          dose: '1 tablet',
          frequency: '1-0-1',
          timing: 'After food',
          duration: '2 days',
          notes: '',
        },
        {
          name: 'Tab. Magnesium 250 mg',
          dose: '1 tablet',
          frequency: '0-0-1',
          timing: 'At bedtime',
          duration: '30 days',
          notes: '',
        },
      ],
      investigations: '',
      advice: 'Warm compress on the lower belly\nGentle stretching or yoga',
      followUp: 'After 2 cycles, or sooner if the pain gets worse',
    },
  },
  {
    doctor: 1,
    daysAgo: 130,
    text: 'Tab. Folic acid 5 mg\n1-0-0 x 30 days, after breakfast\n\nAdvice: Drink 2–3 litres of water a day.\nFollow-up: After 4 weeks',
  },
];

/** `rows`: [test, result, unit, reference range, 'Low' | 'High' | '']. */
const REPORTS = [
  {
    title: 'CBC and serum ferritin',
    docType: 'lab_report',
    daysAgo: 20,
    heading: 'Laboratory report',
    columns: ['Test', 'Result', 'Unit', 'Reference range', 'Flag'],
    rows: [
      ['Haemoglobin', '10.8', 'g/dL', '12.0–15.0', 'Low'],
      ['Red blood cells', '4.1', 'million/µL', '3.8–4.8', ''],
      ['MCV', '74', 'fL', '83–101', 'Low'],
      ['White blood cells', '7,200', '/µL', '4,000–10,000', ''],
      ['Platelets', '2.6', 'lakh/µL', '1.5–4.1', ''],
      ['Serum ferritin', '9', 'ng/mL', '15–150', 'Low'],
    ],
    notes: ['Haemoglobin, MCV and ferritin are below the reference range.'],
  },
  {
    title: 'Thyroid profile',
    docType: 'lab_report',
    daysAgo: 19,
    heading: 'Laboratory report',
    columns: ['Test', 'Result', 'Unit', 'Reference range', 'Flag'],
    rows: [
      ['TSH', '2.4', 'µIU/mL', '0.4–4.0', ''],
      ['Free T4', '1.2', 'ng/dL', '0.8–1.8', ''],
      ['Free T3', '3.1', 'pg/mL', '2.3–4.2', ''],
      ['Prolactin', '14.2', 'ng/mL', '4.8–23.3', ''],
    ],
    notes: ['All values are within the reference range.'],
  },
  {
    title: 'Pelvic ultrasound',
    docType: 'scan',
    daysAgo: 75,
    heading: 'Ultrasound report',
    columns: ['Structure', 'Finding', '', 'Size', ''],
    rows: [
      ['Uterus', 'Normal', '', '7.4 × 4.1 × 3.6 cm', ''],
      ['Endometrium', 'Normal', '', '7 mm', ''],
      ['Right ovary', 'Normal', '', '8.2 mL', ''],
      ['Left ovary', 'Normal', '', '7.6 mL', ''],
    ],
    notes: ['No fibroid or cyst seen.', 'No free fluid in the pelvis.'],
  },
  {
    title: 'Lab tests bill',
    docType: 'bill',
    daysAgo: 20,
    heading: 'Bill',
    columns: ['Item', 'Amount', '', 'Status', ''],
    rows: [
      ['CBC', '₹350', '', 'Paid', ''],
      ['Serum ferritin', '₹650', '', 'Paid', ''],
      ['Thyroid profile', '₹700', '', 'Paid', ''],
      ['Total', '₹1,700', '', 'Paid', ''],
    ],
    notes: ['Paid by UPI.'],
  },
];

const stampSample = async (buffer) => {
  const doc = await PDFDocument.load(buffer);
  const bold = await embed(doc, 'Bold');
  for (const page of doc.getPages()) {
    page.drawText('SAMPLE', {
      x: 120,
      y: 270,
      size: 110,
      font: bold,
      color: rgb(0.76, 0.26, 0.44),
      opacity: 0.08,
      rotate: degrees(40),
    });
    const note = 'Sample document with made-up data. Not for medical use.';
    page.drawText(note, {
      x: (page.getWidth() - bold.widthOfTextAtSize(note, 8)) / 2,
      y: page.getHeight() - 22,
      size: 8,
      font: bold,
      color: rgb(0.76, 0.26, 0.44),
    });
  }
  return Buffer.from(await doc.save());
};

const dateLabel = (date) =>
  date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });

const drawReport = async (report, patient, date) => {
  const doc = await PDFDocument.create();
  const [font, bold] = [await embed(doc, 'Regular'), await embed(doc, 'Bold')];
  doc.setTitle(report.title);
  const [ink, grey, blue] = [rgb(0.12, 0.16, 0.22), rgb(0.4, 0.44, 0.5), rgb(0.12, 0.36, 0.55)];
  const red = rgb(0.75, 0.15, 0.15);
  const page = doc.addPage([595.28, 841.89]);
  const put = (t, x, y, size = 10, f = font, color = ink) =>
    page.drawText(String(t), { x, y, size, font: f, color });
  const line = (y, thickness = 0.6, color = rgb(0.86, 0.88, 0.9)) =>
    page.drawLine({ start: { x: 44, y }, end: { x: 551, y }, thickness, color });

  put('Sample Diagnostics', 44, 772, 18, bold, blue);
  put('Demo laboratory, Bengaluru', 44, 756, 9, font, grey);
  put(report.heading, 551 - bold.widthOfTextAtSize(report.heading, 14), 772, 14, bold);
  line(742, 1.6, blue);
  const name = [patient.firstName, patient.lastName].filter(Boolean).join(' ');
  put('Patient', 44, 720, 8.5, font, grey);
  put(name, 44, 705, 12, bold);
  put('Date', 300, 720, 8.5, font, grey);
  put(dateLabel(date), 300, 705, 12, bold);
  put(report.title, 44, 664, 14, bold);

  const xs = [54, 215, 290, 375, 500];
  page.drawRectangle({ x: 44, y: 626, width: 507, height: 24, color: rgb(0.93, 0.95, 0.97) });
  report.columns.forEach((c, i) => put(c, xs[i], 634, 9, bold));
  let y = 604;
  for (const row of report.rows) {
    const strong = Boolean(row[4]) || row[0] === 'Total';
    row.forEach((cell, i) => {
      const flagged = row[4] && (i === 1 || i === 4);
      put(cell, xs[i], y, 10, strong && i !== 2 && i !== 3 ? bold : font, flagged ? red : ink);
    });
    line(y - 11);
    y -= 28;
  }
  y -= 12;
  for (const note of report.notes) {
    for (const part of wrapText(note, font, 10, 500)) {
      put(part, 44, y, 10, font, grey);
      y -= 15;
    }
  }
  return Buffer.from(await doc.save());
};

const reportText = (r) =>
  [r.title, ...r.rows.map((row) => row.filter(Boolean).join(' ')), ...r.notes].join('\n');

/** The lab reports, scan and bill: `{ title, docType, documentDate, fileName, text, buffer }`. */
export const demoReportFiles = (patient) =>
  Promise.all(
    REPORTS.map(async (r) => ({
      title: r.title,
      docType: r.docType,
      documentDate: at(r.daysAgo),
      fileName: `${r.title.toLowerCase().replace(/ /g, '-')}.pdf`,
      text: reportText(r),
      buffer: await stampSample(await drawReport(r, patient, at(r.daysAgo))),
    })),
  );

/** The prescriptions as plain PDF files, with no doctor or consultation behind them. */
export const demoPrescriptionFiles = (patient) =>
  Promise.all(
    PRESCRIPTIONS.map(async (p) => {
      const doctor = DOCTORS[p.doctor];
      const scheduledFor = at(p.daysAgo);
      const issuedAt = new Date(scheduledFor.getTime() + 25 * 60_000);
      const text = p.rx ? rxToText(p.rx) : p.text;
      const title = prescriptionTitle(doctor.name);
      const consultation = {
        _id: new mongoose.Types.ObjectId(),
        scheduledFor,
        slotTimezone: 'Asia/Kolkata',
        prescription: text,
        rx: p.rx,
      };
      const pdf = await drawPrescriptionPdf({ consultation, doctor, patient, issuedAt, title });
      return {
        title,
        docType: 'prescription',
        documentDate: issuedAt,
        fileName: prescriptionFileName({ issuedAt, doctorName: doctor.name }),
        text,
        buffer: await stampSample(pdf),
      };
    }),
  );

/** Stores one of the files above privately; returns the fields of its Document. */
export const uploadDemoFile = async (userId, file) => {
  const { key } = await uploadBufferToS3({
    buffer: file.buffer,
    mimeType: 'application/pdf',
    originalName: file.fileName,
    folder: `medical-documents/${userId}`,
  });
  return {
    userId,
    title: file.title,
    docType: file.docType,
    documentDate: file.documentDate,
    fileKey: key,
    mimeType: 'application/pdf',
    originalFileName: file.fileName,
    fileSize: file.buffer.length,
    extractedText: file.text,
    extractionStatus: 'done',
    source: 'upload',
  };
};
