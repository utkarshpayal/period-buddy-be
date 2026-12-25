/**
 * The prescription as a PDF file, drawn with pdf-lib (no browser on the
 * server) for the patient's Documents. Same facts, order and look as the
 * printable page: both come from templates/prescriptionTemplate.js. Long
 * prescriptions run onto more pages: rows never split, the table header
 * repeats, and every page carries the number, patient and page count.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import {
  NURA_MARK_PATH,
  PRESCRIPTION_NOTES,
  prescriptionView,
} from '../templates/prescriptionTemplate.js';

const FONT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'fonts');
const [W, H] = [595.28, 841.89];
const M = 40;
const INNER = W - M * 2;
const BOTTOM = 62; // the page footer sits below this
const INK = rgb(0.169, 0.039, 0.11);
const BODY = rgb(0.361, 0.271, 0.318);
const MUTED = rgb(0.478, 0.392, 0.439);
const ROSE = rgb(0.761, 0.255, 0.435);
const RULE = rgb(0.918, 0.875, 0.894);
const SOFT = rgb(0.984, 0.969, 0.976);
const TINT = rgb(0.992, 0.945, 0.961);
const FAINT = rgb(0.725, 0.647, 0.686);
const WHITE = rgb(1, 1, 1);

/** A rounded rectangle as an SVG path (pdf-lib draws it from its top-left). */
const roundedPath = (w, h, r) =>
  `M${r},0 H${w - r} Q${w},0 ${w},${r} V${h - r} Q${w},${h} ${w - r},${h} H${r} Q0,${h} 0,${h - r} V${r} Q0,0 ${r},0 Z`;

/** Break text to a width; a single word too long for the line is cut to fit. */
export const wrapText = (text, font, size, width) => {
  const fits = (t) => font.widthOfTextAtSize(t, size) <= width;
  const lines = [];
  for (const raw of String(text).split('\n')) {
    let line = '';
    for (let word of raw.trim().split(/\s+/)) {
      if (fits(line ? `${line} ${word}` : word)) {
        line = line ? `${line} ${word}` : word;
        continue;
      }
      if (line) lines.push(line);
      while (!fits(word)) {
        let n = word.length - 1;
        while (n > 1 && !fits(word.slice(0, n))) n -= 1;
        lines.push(word.slice(0, n));
        word = word.slice(n);
      }
      line = word;
    }
    lines.push(line);
  }
  return lines;
};

// Medicine table columns: x from the left margin, and width.
const COLS = {
  n: [0, 24],
  name: [24, 172],
  dose: [196, 66],
  slots: [262, 126],
  when: [388, 68],
  duration: [456, INNER - 456],
};
const SLOT = COLS.slots[1] / 3;
const PAD = 6;
const QR = 72;

/** @returns {Promise<Buffer>} input is `prescriptionView`'s, plus the PDF `title`. */
export const drawPrescriptionPdf = async ({ title, ...input }) => {
  const v = prescriptionView(input);
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(title || `Prescription ${v.number}`);
  doc.setAuthor(v.doctorName);
  doc.setSubject(`Prescription ${v.number}`);
  doc.setCreator('The Nura Care');
  doc.setProducer('The Nura Care');
  const font = await doc.embedFont(fs.readFileSync(path.join(FONT_DIR, 'Arimo-Regular.ttf')));
  const bold = await doc.embedFont(fs.readFileSync(path.join(FONT_DIR, 'Arimo-Bold.ttf')));

  let page;
  let y; // distance from the page's top; everything below works downwards
  /** Text whose line box starts at `top`. */
  const text = (value, x, top, { size = 9.5, f = font, color = INK } = {}) =>
    page.drawText(String(value), { x, y: H - top - size * 0.92, size, font: f, color });
  const right = (value, x, top, opts = {}) =>
    text(value, x - (opts.f || font).widthOfTextAtSize(String(value), opts.size || 9.5), top, opts);
  const centred = (value, x, w, top, opts = {}) =>
    text(
      value,
      x + (w - (opts.f || font).widthOfTextAtSize(String(value), opts.size || 9.5)) / 2,
      top,
      opts,
    );
  const box = (x, top, w, h, color, r = 0) =>
    r
      ? page.drawSvgPath(roundedPath(w, h, r), { x, y: H - top, color })
      : page.drawRectangle({ x, y: H - top - h, width: w, height: h, color });
  const rule = (top, color = RULE, thickness = 0.75, x1 = M, x2 = W - M) =>
    page.drawLine({
      start: { x: x1, y: H - top },
      end: { x: x2, y: H - top },
      thickness,
      color,
    });
  const newPage = () => {
    page = doc.addPage([W, H]);
    y = M;
  };
  const nextPage = () => {
    newPage();
    text(`Prescription ${v.number}`, M, y, { f: bold });
    right(v.patientName, W - M, y, { color: BODY });
    y += 20;
    rule(y, ROSE, 1.5);
    y += 16;
  };
  const room = (height) => {
    if (y + height <= H - BOTTOM) return false;
    nextPage();
    return true;
  };

  /* Letterhead */
  newPage();
  let logoX = M;
  try {
    const mark = await doc.embedPng(fs.readFileSync(NURA_MARK_PATH));
    const w = (mark.width / mark.height) * 38;
    page.drawImage(mark, { x: M, y: H - y - 38, width: w, height: 38 });
    logoX = M + w + 10;
  } catch {
    // No logo file: the name alone still reads as the letterhead.
  }
  text('Nura', logoX, y + 3, { size: 18, f: bold });
  text("The Nura Care · Women's health clinic", logoX, y + 25, { size: 8.5, color: MUTED });
  right('Prescription', W - M, y + 3, { size: 18, f: bold });
  right(`${v.number} · ${v.issuedDate}`, W - M, y + 25, { size: 8.5, color: MUTED });
  y += 48;
  rule(y, ROSE, 1.75);
  y += 14;

  if (v.cancelledOn) {
    box(M, y, INNER, 26, rgb(0.992, 0.925, 0.918), 6);
    text(`Cancelled by the doctor on ${v.cancelledOn}. Do not use or dispense.`, M + 14, y + 8, {
      size: 10.5,
      f: bold,
      color: rgb(0.706, 0.137, 0.094),
    });
    y += 40;
  }

  /* Prescriber and patient */
  const half = (INNER - 28) / 2;
  const column = (x, label, name, lines) => {
    let at = y;
    text(label, x, at, { size: 8.5, f: bold, color: ROSE });
    at += 14;
    for (const line of wrapText(name, bold, 13, half)) {
      text(line, x, at, { size: 13, f: bold });
      at += 17;
    }
    for (const [value, strong] of lines) {
      for (const line of wrapText(value, strong ? bold : font, 9, half)) {
        text(line, x, at, { size: 9, f: strong ? bold : font, color: strong ? INK : BODY });
        at += 12.5;
      }
    }
    return at;
  };
  const rightX = M + half + 28;
  const peopleEnd = Math.max(
    column(
      M,
      'Prescribed by',
      v.doctorName,
      [
        [v.qualifications],
        [v.practice],
        [v.registration && `Reg. No. ${v.registration}`, true],
      ].filter(([value]) => value),
    ),
    column(
      rightX,
      'Patient',
      v.patientName,
      [
        [`Age / Sex: ${v.ageSex}`],
        [`Patient ID: ${v.patientId}`],
        [v.consultedOn && `Consulted: ${v.consultedOn} (video)`],
      ].filter(([value]) => value),
    ),
  );
  page.drawLine({
    start: { x: rightX - 14, y: H - y },
    end: { x: rightX - 14, y: H - peopleEnd },
    thickness: 0.75,
    color: RULE,
  });
  y = peopleEnd + 12;

  /** One or two labelled notes side by side on a soft panel. `items`: [label, lines]. */
  const panel = (items) => {
    const shown = items.filter(([, lines]) => lines.length);
    if (!shown.length) return;
    const w = shown.length === 2 ? (INNER - 28 - 22) / 2 : INNER - 28;
    const cells = shown.map(([label, lines]) => ({
      label,
      rows: lines.flatMap((line) => {
        const bullet = lines.length > 1;
        return wrapText(line, font, 9.5, w - (bullet ? 10 : 0)).map((t, i) => ({
          t,
          bullet: bullet && i === 0,
          indent: bullet ? 10 : 0,
        }));
      }),
    }));
    const height = 24 + Math.max(...cells.map((c) => c.rows.length)) * 13.5 + 8;
    room(height);
    box(M, y, INNER, height, SOFT, 7);
    cells.forEach((c, i) => {
      const x = M + 14 + i * (w + 22);
      text(c.label, x, y + 10, { size: 8.5, f: bold, color: ROSE });
      c.rows.forEach((row, r) => {
        const top = y + 24 + r * 13.5;
        if (row.bullet) text('•', x, top, { color: ROSE });
        text(row.t, x + row.indent, top);
      });
    });
    y += height + 14;
  };

  const tableHead = () => {
    box(M, y, INNER, 22, INK, 5);
    box(M, y + 10, INNER, 12, INK); // square bottom corners
    const o = { size: 8.5, f: bold, color: WHITE };
    centred('#', M, COLS.n[1], y + 7, o);
    text('Medicine', M + COLS.name[0] + PAD, y + 7, o);
    text('Dose', M + COLS.dose[0] + PAD, y + 7, o);
    ['Morning', 'Noon', 'Night'].forEach((s, i) =>
      centred(s, M + COLS.slots[0] + i * SLOT, SLOT, y + 7, o),
    );
    text('When', M + COLS.when[0] + PAD, y + 7, o);
    text('Duration', M + COLS.duration[0] + PAD, y + 7, o);
    y += 22;
  };

  const medicineRow = (m, i) => {
    const cell = (key, value, f = font, size = 9) =>
      wrapText(value, f, size, COLS[key][1] - PAD * 2);
    const name = cell('name', m.name, bold, 9.5);
    const notes = m.notes ? cell('name', m.notes, font, 8.5) : [];
    const dose = cell('dose', m.dose);
    const when = cell('when', m.timing);
    const duration = cell('duration', m.duration);
    const words = m.schedule ? [] : cell('slots', m.frequency, bold);
    const nameHeight = name.length * 12.5 + notes.length * 11.5;
    const height =
      16 + Math.max(nameHeight, ...[dose, when, duration, words].map((l) => l.length * 12));
    if (room(height)) tableHead();
    box(M + COLS.slots[0], y, COLS.slots[1], height, TINT);
    const middle = (lines, key, draw) => {
      let top = y + (height - lines.length * 12) / 2 + 1;
      for (const line of lines) {
        draw(line, M + COLS[key][0], top);
        top += 12;
      }
    };
    middle([String(i + 1)], 'n', (t, x, top) =>
      centred(t, x, COLS.n[1], top, { size: 9, color: MUTED }),
    );
    let top = y + (height - nameHeight) / 2 + 1;
    for (const line of name) {
      text(line, M + COLS.name[0] + PAD, top, { f: bold });
      top += 12.5;
    }
    for (const line of notes) {
      text(line, M + COLS.name[0] + PAD, top, { size: 8.5, color: BODY });
      top += 11.5;
    }
    const plain = (t, x, at) => text(t, x + PAD, at, { size: 9 });
    middle(dose, 'dose', plain);
    middle(when, 'when', plain);
    middle(duration, 'duration', plain);
    middle(words, 'slots', (t, x, at) => centred(t, x, COLS.slots[1], at, { size: 9, f: bold }));
    (m.schedule || []).forEach((count, s) =>
      centred(
        count === '0' ? '–' : count,
        M + COLS.slots[0] + s * SLOT,
        SLOT,
        y + height / 2 - 5.5,
        count === '0' ? { size: 11, color: FAINT } : { size: 11, f: bold },
      ),
    );
    y += height;
    rule(y);
  };

  /* Body */
  if (v.structured) {
    panel([
      ['Chief complaints', v.complaints],
      ['Diagnosis', v.diagnosis],
    ]);
    if (v.medicines.length) {
      room(90); // the heading stays with its table
      text('Rx', M, y, { size: 16, f: bold, color: ROSE });
      text('Medicines', M + 28, y + 3, { size: 12, f: bold });
      const n = v.medicines.length;
      right(`${n} ${n === 1 ? 'medicine' : 'medicines'}`, W - M, y + 5, { size: 9, color: MUTED });
      y += 24;
      tableHead();
      v.medicines.forEach(medicineRow);
      y += 16;
    }
    panel([
      ['Investigations advised', v.investigations],
      ['Advice', v.advice],
    ]);
    if (v.followUp) {
      const lines = wrapText(v.followUp, bold, 11, INNER - 110);
      const height = 16 + lines.length * 14;
      room(height);
      page.drawSvgPath(roundedPath(INNER, height, 7), {
        x: M,
        y: H - y,
        borderColor: ROSE,
        borderWidth: 0.9,
      });
      text('Follow-up', M + 14, y + 10, { size: 8.5, f: bold, color: ROSE });
      lines.forEach((l, i) => text(l, M + 82, y + 8 + i * 14, { size: 11, f: bold }));
      y += height + 14;
    }
  } else {
    text('Rx', M, y, { size: 18, f: bold, color: ROSE });
    y += 28;
    for (const raw of v.text.split('\n')) {
      if (!raw.trim()) {
        y += 8;
        continue;
      }
      // rxToText's own section names ("Advice: …") read better in bold.
      const label = /^[A-Z][A-Za-z -]{1,30}:/.exec(raw)?.[0] || '';
      wrapText(raw, font, 10.5, INNER).forEach((line, i) => {
        room(16);
        const strong = i === 0 && label && line.startsWith(label);
        if (strong) text(label, M, y, { size: 10.5, f: bold });
        text(
          strong ? line.slice(label.length).trimStart() : line,
          strong ? M + bold.widthOfTextAtSize(`${label} `, 10.5) : M,
          y,
          { size: 10.5 },
        );
        y += 16;
      });
    }
    y += 10;
  }

  /* Signature: at the foot of the last page */
  const credentials = [v.qualifications, v.registration && `Reg. No. ${v.registration}`]
    .filter(Boolean)
    .join(' · ');
  const signWidth = 210;
  const signLines = credentials ? wrapText(credentials, font, 8.5, signWidth) : [];
  const nameLines = wrapText(v.doctorName, bold, 11, signWidth);
  const signHeight = Math.max(34 + nameLines.length * 14 + signLines.length * 11.5, v.qr ? QR : 0);
  room(signHeight + 6);
  let top = H - BOTTOM - signHeight;
  const signX = W - M - signWidth;
  rule(top, INK, 1.1, signX);
  top += 7;
  text('Electronically signed by', signX, top, { size: 8.5, color: BODY });
  top += 12;
  for (const line of nameLines) {
    text(line, signX, top, { size: 11, f: bold });
    top += 14;
  }
  for (const line of [...signLines, v.issuedStamp]) {
    text(line, signX, top, { size: 8.5, color: BODY });
    top += 11.5;
  }
  if (v.qr) {
    const qrTop = H - BOTTOM - QR;
    page.drawSvgPath(v.qr.path, { x: M, y: H - qrTop, scale: QR / v.qr.size, color: INK });
    text('Scan to check', M + QR + 12, qrTop + 20, { size: 9.5, f: bold });
    text('that this prescription is', M + QR + 12, qrTop + 33, { size: 8.5, color: BODY });
    text('genuine and current', M + QR + 12, qrTop + 44.5, { size: 8.5, color: BODY });
  } else {
    text('To verify, write to hello@thenura.care', M, H - BOTTOM - 38, { size: 8.5, color: BODY });
    text(`with the number ${v.number}`, M, H - BOTTOM - 26, { size: 8.5, color: BODY });
  }

  /* Every page's footer */
  const pages = doc.getPages();
  pages.forEach((p, i) => {
    page = p;
    rule(H - 52);
    PRESCRIPTION_NOTES.flatMap((n) => wrapText(n, font, 6.8, INNER - 45)).forEach((line, n) =>
      text(line, M, H - 46 + n * 9, { size: 6.8, color: MUTED }),
    );
    right(`Page ${i + 1} of ${pages.length}`, W - M, H - 46, { size: 7, color: MUTED });
  });
  return Buffer.from(await doc.save());
};
