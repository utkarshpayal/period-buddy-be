import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { drawPrescriptionPdf, wrapText } from '../prescriptionPdf.js';

const base = {
  consultation: { _id: '65f0c0ffee00000000abcdef', prescription: 'Advice: rest and fluids.' },
  doctor: { name: 'Dr. Asha Rao', specialty: 'Gynaecologist' },
  patient: { firstName: 'Priya' },
  issuedAt: new Date('2026-05-02'),
  title: 'Prescription from Dr. Asha Rao',
};
const medicine = (i) => ({
  name: `Tab. Medicine ${i}`,
  dose: '1 tablet',
  frequency: i % 2 ? '1-0-1' : 'Once a week',
  timing: 'After food',
  duration: '30 days',
  notes: 'With a full glass of water',
});

test('an older text prescription is one page, titled', async () => {
  const pdf = await PDFDocument.load(await drawPrescriptionPdf(base));
  assert.equal(pdf.getPageCount(), 1);
  assert.equal(pdf.getTitle(), 'Prescription from Dr. Asha Rao');
  assert.equal(pdf.getAuthor(), 'Dr. Asha Rao');
});

test('a usual structured one fits a page; the longest allowed runs on', async () => {
  const pagesFor = async (n) => {
    const rx = {
      complaints: 'Irregular periods',
      diagnosis: 'PCOS',
      medicines: Array.from({ length: n }, (_, i) => medicine(i)),
      investigations: 'CBC\nTSH',
      advice: 'Walk daily\nSleep 8 hours',
      followUp: 'After 4 weeks',
    };
    const bytes = await drawPrescriptionPdf({
      ...base,
      consultation: { ...base.consultation, rx },
    });
    return (await PDFDocument.load(bytes)).getPageCount();
  };
  assert.equal(await pagesFor(4), 1);
  assert.equal(await pagesFor(20), 2);
});

test('wrapping keeps every character, even in one very long word', () => {
  const font = { widthOfTextAtSize: (t, size) => t.length * size };
  assert.deepEqual(wrapText('one two three', font, 1, 7), ['one two', 'three']);
  assert.equal(wrapText('abcdefghijkl', font, 1, 5).join(''), 'abcdefghijkl');
});
