import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, Timestamp, type Firestore } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadWorker } from '../../harness/lib/worker-simulator.ts';
import { FirestoreRest } from '../../src/adapters/apps-script/firestore-rest.ts';
import { FakeAppsScript } from '../../src/adapters/fakes/fake-apps-script.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { EMULATOR_TOKEN, fetchFromEmulator } from './apps-script-emulator.ts';

let environment: RulesTestEnvironment;
beforeAll(async () => {
  environment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...FIRESTORE, rules: readFileSync('firestore.rules', 'utf8') },
  });
});
afterAll(() => environment.cleanup());
beforeEach(() => environment.clearFirestore());

/** What the panel does, with the Firebase package. */
const inPanel = async <T>(use: (database: Firestore) => Promise<T>): Promise<T> => {
  let result: T;
  await environment.withSecurityRulesDisabled(async (context) => {
    result = await use(context.firestore() as unknown as Firestore);
  });
  return result!;
};
const put = (path: string, data: object) =>
  inPanel((database) => setDoc(doc(database, path), data));
const stored = (path: string) =>
  inPanel(async (database) => (await getDoc(doc(database, path))).data());

/** The answers as they came, to see what Firestore really says. */
const connect = () => {
  const apps = new FakeAppsScript();
  const answers: { code: number; status: unknown }[] = [];
  apps.token = EMULATOR_TOKEN;
  apps.properties = { ...apps.properties, PROJECT_ID };
  apps.UrlFetchApp.fetch = (url, options) => {
    const response = fetchFromEmulator(url, options);
    const body = JSON.parse(response.getContentText()) as { error?: { status: unknown } };
    answers.push({ code: response.getResponseCode(), status: body.error?.status });
    return response;
  };
  return { apps, answers, database: new FirestoreRest(apps, PROJECT_ID) };
};

const CONFIRMED = Timestamp.fromDate(new Date('2026-01-05T09:00:00.123Z'));
const campaign = {
  name: 'Spring news',
  status: 'running',
  confirmedAt: CONFIRMED,
  counts: { total: 2, sent: 0 },
  audience: { everyone: true, groupIds: [], nothing: {} },
};
const ana = { email: 'ana@example.com', status: 'waiting', attempts: 0 };
const ANA = 'campaigns/one/recipients/ana';

describe('EC-026: the cloud job with the local Firestore', () => {
  it('finds records and reads every kind of value', async () => {
    await put('campaigns/one', campaign);
    await put('campaigns/two', { ...campaign, status: 'draft' });
    await put(ANA, ana);
    const { database } = connect();
    const query = { field: 'status', limit: 10 };
    const updateTime = expect.stringMatching(/^2.*Z$/) as string;
    const data = { ...campaign, confirmedAt: CONFIRMED.toDate() };
    expect(database.find({ ...query, collection: 'campaigns', is: 'running' })).toEqual([
      { path: 'campaigns/one', updateTime, data },
    ]);
    const recipients = { ...query, collection: 'campaigns/one/recipients' };
    expect(database.find({ ...recipients, is: 'waiting' })).toEqual([
      { path: ANA, updateTime, data: ana },
    ]);
    expect(database.find({ ...recipients, is: 'sending' })).toEqual([]);
    expect(database.read(['worker/state', ANA])).toEqual([
      undefined,
      { path: ANA, updateTime, data: ana },
    ]);
  }, 60_000);

  it('saves a recipient with the counts, and can go on with the new times', async () => {
    await put('campaigns/one', campaign);
    await put(ANA, ana);
    const { database } = connect();
    const [recipient, one] = database.read([ANA, 'campaigns/one']);
    const first = database.save([
      { ...recipient!, data: { status: 'sending', attempts: 1 } },
      { path: 'worker/state', updateTime: undefined, data: { sentAt: [CONFIRMED.toDate()] } },
    ]);
    const times = first.status === 'saved' ? first.updateTimes : [];
    expect(times).toHaveLength(2);
    const second = database.save([
      { path: ANA, updateTime: times[0], data: { status: 'sent', 'odd `name\\': 0.5 } },
      { ...one!, data: { counts: { total: 2, sent: 1 } } },
      { path: 'worker/state', updateTime: times[1], data: { sentAt: [] } },
    ]);
    expect(second.status).toBe('saved');
    expect(await stored(ANA)).toEqual({
      ...ana,
      status: 'sent',
      attempts: 1,
      'odd `name\\': 0.5,
    });
    expect(await stored('campaigns/one')).toEqual({ ...campaign, counts: { total: 2, sent: 1 } });
    expect(await stored('worker/state')).toEqual({ sentAt: [] });
  }, 60_000);

  it('saves and reads back unusual values and names without a change', async () => {
    const data = {
      'a.b': 'dot',
      'with "quotes" and 🌷': 'Élan "1" \\ \n 🌷',
      negative: -3,
      decimal: -0.1,
      largest: Number.MAX_SAFE_INTEGER,
      larger: 1e21,
      nothing: null,
      noList: [],
      noFields: {},
      time: CONFIRMED.toDate(),
      nested: { 'c.d': [{ e: false }, '', 0] },
    };
    const { database } = connect();
    const create = { path: 'worker/state', updateTime: undefined, data };
    expect(database.save([create]).status).toBe('saved');
    const [record] = database.read(['worker/state']);
    expect(record!.data).toEqual(data);
    expect(await stored('worker/state')).toEqual({ ...data, time: CONFIRMED });
    // A change without fields must not empty the record.
    expect(database.save([{ ...record!, data: {} }]).status).toBe('saved');
    expect(await stored('worker/state')).toEqual({ ...data, time: CONFIRMED });
  }, 60_000);

  it('saves nothing when Firestore refuses one of the changes', async () => {
    await put(ANA, ana);
    const { database, answers } = connect();
    const [recipient] = database.read([ANA]);
    const save = () =>
      database.save([
        { ...recipient!, data: { status: 'sending' } },
        // This is the path of a collection, not of a record.
        { path: 'worker', updateTime: undefined, data: { status: 'new' } },
      ]);
    expect(save).toThrow(expect.objectContaining({ problem: 'refused-request' }));
    expect(answers.at(-1)).toEqual({ code: 400, status: 'INVALID_ARGUMENT' });
    expect(await stored(ANA)).toEqual(ana);
  }, 60_000);

  it('AC-2: compares the time to the microsecond', async () => {
    await put(ANA, ana);
    const { database } = connect();
    const { updateTime } = database.read([ANA])[0]!;
    // Zeros at the end can be missing.
    const [second, fraction = ''] = updateTime.slice(0, -1).split('.');
    const microseconds = Number(fraction.padEnd(6, '0'));
    const earlier = `${second}.${String(microseconds - 1).padStart(6, '0')}Z`;
    const change = { path: ANA, data: { status: 'sending' } };
    expect(database.save([{ ...change, updateTime: earlier }])).toEqual({ status: 'changed' });
    expect(await stored(ANA)).toEqual(ana);
    expect(database.save([{ ...change, updateTime }]).status).toBe('saved');
  }, 60_000);

  it('AC-2: saves nothing when one of the records was changed meanwhile', async () => {
    await put('campaigns/one', campaign);
    await put(ANA, ana);
    const { database, answers } = connect();
    const [recipient, one] = database.read([ANA, 'campaigns/one']);
    await put('campaigns/one', { ...campaign, name: 'Changed' });
    const result = database.save([
      { ...recipient!, data: { status: 'sending' } },
      { ...one!, data: { name: 'Mine' } },
    ]);
    expect(result).toEqual({ status: 'changed' });
    expect(answers.at(-1)).toEqual({ code: 400, status: 'FAILED_PRECONDITION' });
    expect(await stored(ANA)).toEqual(ana);
    expect(await stored('campaigns/one')).toEqual({ ...campaign, name: 'Changed' });
  }, 60_000);

  it('AC-2: notices a record that was deleted or created meanwhile', async () => {
    await put(ANA, ana);
    const { database, answers } = connect();
    const [recipient] = database.read([ANA]);
    const create = { path: ANA, updateTime: undefined, data: { status: 'new' } };
    expect(database.save([create])).toEqual({ status: 'changed' });
    expect(await stored(ANA)).toEqual(ana);
    await environment.clearFirestore();
    expect(database.save([{ ...recipient!, data: { status: 'sending' } }])).toEqual({
      status: 'changed',
    });
    expect(await stored(ANA)).toBeUndefined();
    expect(answers.slice(1)).toEqual([
      { code: 409, status: 'ALREADY_EXISTS' },
      { code: 400, status: 'FAILED_PRECONDITION' },
    ]);
  }, 60_000);

  it('runs the built file with an empty queue and with a waiting campaign', async () => {
    execFileSync(process.execPath, ['harness/bin/build-worker.ts']);
    const code = readFileSync('dist/worker/Code.js', 'utf8');
    const { apps, answers } = connect();
    const { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp } = apps;
    const services = { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp };
    const worker = loadWorker(code, services);
    expect(worker.runQueue()).toEqual({ sent: 0 });
    await put('campaigns/one', campaign);
    await put(ANA, ana);
    expect(worker.runQueue()).toEqual({ sent: 0 });
    expect(answers).toEqual([
      { code: 200, status: undefined },
      { code: 200, status: undefined },
    ]);
    expect(apps.emails).toEqual([]);
    expect(apps.isLocked).toBe(false);
    expect(await stored(ANA)).toEqual(ana);
  }, 60_000);
});
