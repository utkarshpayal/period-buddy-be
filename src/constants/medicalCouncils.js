/**
 * State medical councils as the NMC's Indian Medical Register lists them
 * (https://nmc.org.in/indian-medical-register/states). `code` is the register's
 * own code: a registration number is only unique within its council.
 */
export const MEDICAL_COUNCILS = [
  { code: 'AND', name: 'Andhra Pradesh Medical Council' },
  { code: 'ARU', name: 'Arunachal Pradesh Medical Council' },
  { code: 'ASS', name: 'Assam Medical Council' },
  { code: 'BIH', name: 'Bihar Medical Council' },
  { code: 'CHA', name: 'Chhattisgarh Medical Council' },
  { code: 'DEL', name: 'Delhi Medical Council' },
  { code: 'GOA', name: 'Goa Medical Council' },
  { code: 'GUJ', name: 'Gujarat Medical Council' },
  { code: 'HAR', name: 'Haryana Medical Council' },
  { code: 'HIM', name: 'Himachal Pradesh Medical Council' },
  { code: 'JAM', name: 'Jammu & Kashmir Medical Council' },
  { code: 'JHA', name: 'Jharkhand Medical Council' },
  { code: 'KAR', name: 'Karnataka Medical Council' },
  { code: 'MAD', name: 'Madhya Pradesh Medical Council' },
  { code: 'MAH', name: 'Maharashtra Medical Council' },
  { code: 'MAN', name: 'Manipur Medical Council' },
  { code: 'MCI', name: 'Medical Council of India' },
  { code: 'MEG', name: 'Meghalaya Medical Council' },
  { code: 'MIZ', name: 'Mizoram Medical Council' },
  { code: 'NAG', name: 'Nagaland Medical Council' },
  { code: 'ORI', name: 'Odisha Council of Medical Registration' },
  { code: 'PUN', name: 'Punjab Medical Council' },
  { code: 'RAJ', name: 'Rajasthan Medical Council' },
  { code: 'SIK', name: 'Sikkim Medical Council' },
  { code: 'TAM', name: 'Tamil Nadu Medical Council' },
  { code: 'TEL', name: 'Telangana State Medical Council' },
  { code: 'TC', name: 'Travancore Cochin Medical Council, Trivandrum' },
  { code: 'TRI', name: 'Tripura State Medical Council' },
  { code: 'UP', name: 'Uttar Pradesh Medical Council' },
  { code: 'UTT', name: 'Uttarakhand Medical Council' },
  { code: 'WES', name: 'West Bengal Medical Council' },
];

const byCode = new Map(MEDICAL_COUNCILS.map((c) => [c.code, c]));
const byName = new Map(MEDICAL_COUNCILS.map((c) => [c.name, c]));

export const councilByCode = (code) => byCode.get(String(code ?? '').trim()) ?? null;
export const councilByName = (name) => byName.get(String(name ?? '').trim()) ?? null;
