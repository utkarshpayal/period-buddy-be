/* eslint-disable no-console -- a CLI tool: its output is the point. */
/**
 * A throwaway local backend with demo data: prescriptions, eight months of
 * day logs and medical documents, for trying the PDFs and reports.
 *
 *   node src/scripts/localDemo.js            seed (first run only) and start on :5001
 *   node src/scripts/localDemo.js --reset    wipe the demo database, seed again, start
 *
 * Can't touch real data: it never loads .env, always uses its own database
 * (nura_local_demo) on this machine, and drops the keys of every outside
 * service from the environment, so no email, push, AWS, payment or AI call is
 * possible, except looking a doctor up on the public NMC register when an admin
 * presses Search register (files go to a small stand-in for S3 on :5002). Sessions end when it stops (the signing key is made up per run).
 */
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import forge from 'node-forge';

const DB_NAME = 'nura_local_demo';
const PORT = '5001';
const FILES_PORT = '5002';
const OUTSIDE =
  /^(AWS_|RESEND_|SARVAM_|CASHFREE_|RAZORPAY_|FIREBASE_|GOOGLE_|JITSI_|MONGODB_|DATA_ENCRYPTION_|PRESCRIPTION_|DOTENV_)/;

/** A throwaway signing certificate, so demo PDFs are signed (readers call it untrusted). */
const testCertificate = () => {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '01';
  cert.validity.notBefore = new Date(Date.now() - 86_400_000);
  cert.validity.notAfter = new Date(Date.now() + 365 * 86_400_000);
  const name = [{ name: 'commonName', value: 'Nura TEST certificate' }];
  cert.setSubject(name);
  cert.setIssuer(name);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  const password = crypto.randomBytes(12).toString('hex');
  const p12 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], password, { algorithm: '3des' });
  return {
    PRESCRIPTION_SIGNING_P12: Buffer.from(forge.asn1.toDer(p12).getBytes(), 'binary').toString(
      'base64',
    ),
    PRESCRIPTION_SIGNING_P12_PASSWORD: password,
  };
};

for (const key of Object.keys(process.env)) if (OUTSIDE.test(key)) delete process.env[key];
Object.assign(process.env, {
  DOTENV_CONFIG_PATH: '/dev/null',
  MONGODB_URI: `mongodb://127.0.0.1:27017/${DB_NAME}`,
  PORT,
  NODE_ENV: 'development',
  APP_ENV: 'local-demo',
  JWT_SECRET: crypto.randomBytes(48).toString('hex'),
  ENABLE_IN_PROCESS_SCHEDULER: 'false',
  // A stand-in for S3 on this machine (below), so documents really open.
  AWS_REGION: 'us-east-1',
  AWS_S3_BUCKET: 'nura-local-demo',
  AWS_ACCESS_KEY_ID: 'local-demo',
  AWS_SECRET_ACCESS_KEY: 'local-demo',
  AWS_ENDPOINT_URL_S3: `http://127.0.0.1:${FILES_PORT}`,
  PRESCRIPTION_VERIFY_URL: 'http://localhost:5173/verify',
  ...testCertificate(),
});

// Keeps what the S3 client PUTs under logs/ (git-ignored) and serves it back.
const FILES_DIR = path.resolve('logs', 'local-demo-files');
fs.mkdirSync(FILES_DIR, { recursive: true });
const files = http.createServer((req, res) => {
  const key = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const file = path.join(FILES_DIR, crypto.createHash('sha256').update(key).digest('hex'));
  if (req.method === 'PUT') {
    if (key.split('/').length < 4) return req.resume().on('end', () => res.end()); // bucket settings
    return req.pipe(fs.createWriteStream(file)).on('finish', () => res.end());
  }
  if (req.method === 'GET' && fs.existsSync(file)) {
    res.setHeader(
      'Content-Type',
      key.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream',
    );
    res.setHeader('Access-Control-Allow-Origin', '*');
    return fs.createReadStream(file).pipe(res);
  }
  if (req.method === 'DELETE') fs.rmSync(file, { force: true });
  res.statusCode = req.method === 'GET' ? 404 : req.method === 'DELETE' ? 204 : 200;
  return res.end();
});
await new Promise((resolve, reject) => {
  files.once('error', reject).listen(Number(FILES_PORT), '127.0.0.1', resolve);
});

// Imported only now, so nothing can read the environment before it's set.
const { default: mongoose } = await import('mongoose');
const load = async (name) => (await import(`../models/${name}.js`)).default;
const [User, Doctor, Consultation, CycleLog, CycleSettings, Document] = await Promise.all(
  ['User', 'Doctor', 'Consultation', 'CycleLog', 'CycleSettings', 'Document'].map(load),
);
const { CURRENT_CYCLE_DAY, at, dateKey, demoDayLogs } = await import('../utils/demoDayLogs.js');
const { rxToText } = await import('../utils/prescriptionRx.js');
const { savePrescriptionDocument } = await import('../utils/prescriptionDocumentStore.js');

const { DOCTORS, PRESCRIPTIONS, demoReportFiles, uploadDemoFile } =
  await import('../utils/demoDocuments.js');

const DOCTOR_LOGIN = { email: DOCTORS[0].email, password: 'Demo@1234' };
const ADMIN_LOGIN = { email: 'demo.admin@example.com', password: 'Demo@1234' };
const PATIENT = { email: 'demo.patient@example.com', password: 'Demo@1234' };
/** Every start: a Super Admin for the Admin Workspace (verify doctors, approve requests). */
const ensureAdminLogin = async () => {
  if (await User.exists({ email: ADMIN_LOGIN.email })) return;
  await User.create({
    ...ADMIN_LOGIN,
    firstName: 'Demo',
    lastName: 'Admin',
    role: 'admin',
    isEmailVerified: true,
    isProfileComplete: true,
  });
};

/**
 * Every start: a login for the first demo doctor and one session open right
 * now, since a prescription can only be written during a live session.
 */
const ensureDoctorLogin = async () => {
  const [patient, doctor] = await Promise.all([
    User.findOne({ email: PATIENT.email }),
    Doctor.findOne({ email: DOCTORS[0].email }),
  ]);
  const login =
    (await User.findOne({ email: DOCTOR_LOGIN.email })) ??
    (await User.create({
      ...DOCTOR_LOGIN,
      firstName: 'Asha',
      lastName: 'Rao',
      role: 'doctor',
      isEmailVerified: true,
      isProfileComplete: true,
    }));
  doctor.userId = login._id;
  await doctor.save();

  const slot = {
    scheduledFor: new Date(Date.now() - 5 * 60_000),
    slotEndsAt: new Date(Date.now() + 12 * 3_600_000),
  };
  const open = await Consultation.findOne({ doctorId: doctor._id, status: 'active' });
  if (open) await Consultation.updateOne({ _id: open._id }, slot);
  else {
    await Consultation.create({
      ...slot,
      userId: patient._id,
      doctorId: doctor._id,
      status: 'active',
      paymentStatus: 'paid',
      amountPaid: doctor.pricePerSession,
      slotTimezone: 'Asia/Kolkata',
      startedAt: slot.scheduledFor,
    });
  }
};

const seed = async () => {
  const patient = await User.create({
    ...PATIENT,
    firstName: 'Priya',
    lastName: 'Demo',
    dateOfBirth: new Date('1998-06-14'),
    gender: 'female',
    isEmailVerified: true,
    isProfileComplete: true,
    state: 'Karnataka',
  });
  const doctors = await Doctor.create(DOCTORS);
  const logs = demoDayLogs(patient._id);
  await CycleLog.insertMany(logs);
  await CycleSettings.create({
    userId: patient._id,
    lastPeriodStartDate: new Date(dateKey(at(CURRENT_CYCLE_DAY - 1))),
    cycleLength: 31,
    periodLength: 5,
  });

  for (const p of PRESCRIPTIONS) {
    const doctor = doctors[p.doctor];
    const start = at(p.daysAgo);
    const prescription = p.rx ? rxToText(p.rx) : p.text;
    const prescribedAt = new Date(start.getTime() + 25 * 60_000);
    const consultation = await Consultation.create({
      userId: patient._id,
      doctorId: doctor._id,
      status: 'completed',
      paymentStatus: 'paid',
      amountPaid: doctor.pricePerSession,
      scheduledFor: start,
      slotEndsAt: new Date(start.getTime() + 30 * 60_000),
      slotTimezone: 'Asia/Kolkata',
      startedAt: start,
      completedAt: new Date(start.getTime() + 30 * 60_000),
      prescription,
      prescribedAt,
      ...(p.rx && { rx: p.rx }),
    });
    await savePrescriptionDocument(consultation._id);
  }
  const reports = await demoReportFiles(patient);
  for (const file of reports) await Document.create(await uploadDemoFile(patient._id, file));
  console.log(
    `Added ${logs.length} day logs, ${PRESCRIPTIONS.length} prescriptions and ${reports.length} other documents.`,
  );
};

await mongoose.connect(process.env.MONGODB_URI);
const { host, name } = mongoose.connection;
if (host !== '127.0.0.1' || name !== DB_NAME) {
  throw new Error(`Refusing to run on ${host}/${name}: this only fills ${DB_NAME} on this machine`);
}
if (process.argv.includes('--reset')) await mongoose.connection.dropDatabase();
if (!(await User.exists({ email: PATIENT.email }))) await seed();
await ensureDoctorLogin();
await ensureAdminLogin();
await mongoose.disconnect();

console.log(`\nDatabase  ${host}/${DB_NAME}`);
console.log(`API       http://localhost:${PORT}`);
console.log(`Patient   ${PATIENT.email} / ${PATIENT.password}`);
console.log(`Admin     ${ADMIN_LOGIN.email} / ${ADMIN_LOGIN.password} (admin workspace)`);
console.log(`Doctor    ${DOCTOR_LOGIN.email} / ${DOCTOR_LOGIN.password} (doctor portal)\n`);
await import('../../index.js');
