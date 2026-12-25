import test from 'node:test';
import assert from 'node:assert/strict';
import { prescriptionTitle, staleConsultationIds } from '../prescriptionDocumentStore.js';

test('titles name the doctor once, or fall back', () => {
  assert.equal(prescriptionTitle('Asha Rao'), 'Prescription from Dr. Asha Rao');
  assert.equal(prescriptionTitle('Dr. Meera'), 'Prescription from Dr. Meera');
  assert.equal(prescriptionTitle(''), 'Prescription from a Nura consultation');
});

test('only missing or out-of-date prescriptions are (re)written', () => {
  const consultations = [
    { _id: 'a', prescribedAt: new Date('2026-05-02') },
    { _id: 'b', prescribedAt: new Date('2026-05-05') },
    { _id: 'c', prescribedAt: new Date('2026-05-01') },
  ];
  const documents = [
    { consultationId: 'a', updatedAt: new Date('2026-05-03') }, // up to date
    { consultationId: 'b', updatedAt: new Date('2026-05-04') }, // doctor edited since
  ];
  assert.deepEqual(staleConsultationIds(consultations, documents), ['b', 'c']);
});
