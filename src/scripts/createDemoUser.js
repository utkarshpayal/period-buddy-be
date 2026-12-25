/* eslint-disable no-console -- a CLI tool: its output is the point. */
/**
 * Creates ONE test user (or uses the account if it's there) and fills it with
 * dummy data: a finished profile, cycle settings, eight months of day logs,
 * and seven PDF documents (prescriptions, lab reports, a scan, a bill), so the
 * tracker, graphs, doctor report and Documents all have something to show.
 *
 *   node src/scripts/createDemoUser.js --email a@example.com --password 'Test@123'            (dry run)
 *   node src/scripts/createDemoUser.js --email a@example.com --password 'Test@123' --apply
 *   node src/scripts/createDemoUser.js --email a@example.com --remove [--apply]
 *
 * --name sets the first name of a new account (default "Kate").
 * Uses MONGODB_URI from .env (or the environment); the database is printed
 * first, so check it before adding --apply.
 *
 * Safe on a shared database: it touches this account only, never changes an
 * existing password, and refuses an account that isn't a plain user or that
 * already has logs or cycle settings of its own. It adds no doctors or
 * consultations: the prescriptions are plain files stamped SAMPLE, stored
 * privately in the S3 bucket from .env. Running it again adds only what an
 * earlier run didn't. What it added is kept in
 * logs/demo-user-<userId>.json (git-ignored), so --remove deletes exactly
 * that; the account itself stays. For habits, notifications and chats too,
 * run seedUserDemo.js on the same email afterwards.
 */
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import CycleLog from '../models/CycleLog.js';
import CycleSettings from '../models/CycleSettings.js';
import Document from '../models/Document.js';
import User from '../models/User.js';
import { CURRENT_CYCLE_DAY, at, dateKey, demoDayLogs } from '../utils/demoDayLogs.js';
import { demoPrescriptionFiles, demoReportFiles, uploadDemoFile } from '../utils/demoDocuments.js';
import { validatePasswordStrength } from '../utils/password.js';
import { deleteFromS3, isS3Configured } from '../utils/s3.js';

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const apply = process.argv.includes('--apply');
const remove = process.argv.includes('--remove');
const email = String(arg('email') || '')
  .trim()
  .toLowerCase();
const password = arg('password');
const manifestPath = (userId) => path.resolve('logs', `demo-user-${userId}.json`);

const readManifest = (userId) =>
  fs.existsSync(manifestPath(userId)) && JSON.parse(fs.readFileSync(manifestPath(userId), 'utf8'));
const writeManifest = (userId, data) => {
  fs.mkdirSync('logs', { recursive: true });
  fs.writeFileSync(manifestPath(userId), JSON.stringify(data));
};
const DOCUMENTS = 7;

const PROFILE = { dateOfBirth: new Date('1998-06-14'), gender: 'female', isProfileComplete: true };

const removeData = async (user) => {
  const added = user && readManifest(user._id);
  if (!added) {
    throw new Error('Nothing to remove: this script has no record of adding data to that account');
  }
  const { logIds, settingsId, documents = [] } = added;
  console.log(
    `${apply ? 'Removing' : 'Would remove'} ${logIds.length} day logs, the settings and ${documents.length} documents`,
  );
  if (!apply) return;
  await CycleLog.deleteMany({ _id: { $in: logIds }, userId: user._id });
  await CycleSettings.deleteOne({ _id: settingsId, userId: user._id });
  await Document.deleteMany({ _id: { $in: documents.map((d) => d.id) }, userId: user._id });
  await Promise.all(documents.map((d) => deleteFromS3(d.key)));
  fs.unlinkSync(manifestPath(user._id));
};

const addLogs = async (userId, manifest) => {
  // Ids are made and written down first, so a run that stops halfway can
  // still be removed.
  const logs = demoDayLogs(userId).map((log) => ({ _id: new mongoose.Types.ObjectId(), ...log }));
  manifest.settingsId = new mongoose.Types.ObjectId();
  manifest.logIds = logs.map((l) => l._id);
  writeManifest(userId, manifest);
  await CycleSettings.create({
    _id: manifest.settingsId,
    userId,
    lastPeriodStartDate: new Date(dateKey(at(CURRENT_CYCLE_DAY - 1))),
    cycleLength: 31,
    periodLength: 5,
  });
  await CycleLog.insertMany(logs);
};

const addDocuments = async (user, manifest) => {
  const files = [...(await demoPrescriptionFiles(user)), ...(await demoReportFiles(user))];
  manifest.documents ??= [];
  for (const file of files.slice(manifest.documents.length)) {
    const document = new Document(await uploadDemoFile(user._id, file));
    manifest.documents.push({ id: document._id, key: document.fileKey });
    writeManifest(user._id, manifest);
    await document.save();
  }
};

const addData = async (existing) => {
  const earlier = existing && readManifest(existing._id);
  if (existing) {
    if (existing.role !== 'user' || existing.deletedAt) {
      throw new Error('That account is not a plain, active user. Use another email');
    }
    const [logs, settings] = await Promise.all([
      CycleLog.exists({ userId: existing._id }),
      CycleSettings.exists({ userId: existing._id }),
    ]);
    if (!earlier && (logs || settings)) {
      throw new Error('That account already has cycle data, so it was left alone');
    }
    console.log('Account  exists: its password stays as it is');
  } else {
    if (!validatePasswordStrength(password)) {
      throw new Error(
        'A new account needs --password: 8+ characters with upper, lower, digit and symbol',
      );
    }
    console.log('Account  will be created');
  }
  if (!isS3Configured())
    throw new Error('The AWS_* keys are not set, so documents have no storage');
  const missing = DOCUMENTS - (earlier?.documents?.length ?? 0);
  const logs = earlier ? 'day logs already there' : `${demoDayLogs(null).length} day logs`;
  console.log(`${apply ? 'Adding' : 'Would add'} ${logs}, ${missing} PDF documents`);
  console.log(`Files    bucket ${process.env.AWS_S3_BUCKET}`);
  if (!apply) return;

  const user =
    existing ??
    new User({ firstName: arg('name') || 'Kate', email, password, isEmailVerified: true });
  for (const [key, value] of Object.entries(PROFILE)) user[key] ||= value;
  await user.save();

  const manifest = earlier || { email };
  if (!earlier) await addLogs(user._id, manifest);
  await addDocuments(user, manifest);
};

try {
  if (!email) throw new Error('--email is required');
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set');
  await mongoose.connect(process.env.MONGODB_URI, { autoIndex: false });
  console.log(`Database ${mongoose.connection.host}/${mongoose.connection.name}`);
  const user = await User.findOne({ email });
  await (remove ? removeData(user) : addData(user));
  console.log(apply ? 'Done.' : 'Dry run: nothing was changed. Add --apply to do it.');
} catch (error) {
  console.error(`Stopped: ${error.message}`);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
