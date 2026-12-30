import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  deleteDoc,
  doc,
  GeoPoint,
  getDoc,
  setDoc,
  Timestamp,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadWorker } from '../../harness/lib/worker-simulator.ts';
import { FirestoreRest } from '../../src/adapters/apps-script/firestore-rest.ts';
import { FakeAppsScript } from '../../src/adapters/fakes/fake-apps-script.ts';
import { fakeServices } from '../../src/adapters/fakes/fake-services.ts';
import { FirebaseCampaigns } from '../../src/adapters/firebase-campaigns.ts';
import { FirebaseSenders } from '../../src/adapters/firebase-senders.ts';
import { FirebaseTestEmails } from '../../src/adapters/firebase-test-emails.ts';
import type { ConfirmedCampaign } from '../../src/modules/campaigns/campaigns.ts';
import { confirmCampaign, openReview } from '../../src/modules/campaigns/confirm.ts';
import { controlCampaign, type Control } from '../../src/modules/campaigns/control.ts';
import { EMPTY_DRAFT } from '../../src/modules/campaigns/drafts.ts';
import { requestTest } from '../../src/modules/sending/test-email.ts';
import type { TemplatePicture } from '../../src/modules/templates/pictures.ts';
import { EMPTY_TEMPLATE } from '../../src/modules/templates/templates.ts';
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

  it('EC-027: finds a record with an unknown kind of value without hiding the others', async () => {
    await put(ANA, { ...ana, place: new GeoPoint(1, 2) });
    await put('campaigns/one/recipients/bea', ana);
    const { database } = connect();
    const query = { collection: 'campaigns/one/recipients', field: 'status', limit: 10 };
    expect(database.find({ ...query, is: 'waiting' })).toEqual([
      { path: ANA, updateTime: expect.any(String) as string, data: {} },
      { path: 'campaigns/one/recipients/bea', updateTime: expect.any(String) as string, data: ana },
    ]);
  }, 60_000);

  it('EC-027: gets the same update time from a save and from reading', async () => {
    await put(ANA, ana);
    const { database } = connect();
    for (let times = 0; times < 5; times++) {
      const [before] = database.read([ANA]);
      const result = database.save([{ ...before!, data: { attempts: times } }]);
      const [after] = database.read([ANA]);
      expect(result).toEqual({ status: 'saved', updateTimes: [after!.updateTime] });
    }
  }, 60_000);
});

describe('EC-027: the built job with a campaign that the panel confirmed', () => {
  let code = '';
  beforeAll(() => {
    execFileSync(process.execPath, ['harness/bin/build-worker.ts']);
    code = readFileSync('dist/worker/Code.js', 'utf8');
  });

  const SHOP = 'shop@example.com';
  const idOf = (address: string) => createHash('sha256').update(address).digest('hex');
  /** One copy of the job, which has its own lock. `later` moves its clock forward. */
  const copy = (address = SHOP) => {
    const { apps, answers } = connect();
    apps.ownAddress = address;
    let later = 0;
    class MovedDate extends Date {
      constructor(value?: number | string) {
        super(value ?? Date.now() + later * 60_000);
      }
    }
    const { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp } = apps;
    const { Session, Utilities } = apps;
    const services = { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp };
    const { runQueue } = loadWorker(code, { ...services, Session, Utilities, Date: MovedDate });
    const advanceMinutes = (minutes: number) => {
      later += minutes;
    };
    return { apps, answers, runQueue, advanceMinutes };
  };
  const rose: TemplatePicture = {
    data: new Uint8Array([1]),
    type: 'image/jpeg',
    width: 10,
    height: 10,
    alt: 'A rose',
    position: 'above',
  };
  /** Confirms a campaign as the panel does. Everything except the campaigns comes from fakes. */
  const confirm = (names: string[], pictures: TemplatePicture[] = []) =>
    inPanel(async (database) => {
      const services = { ...fakeServices(), campaigns: new FirebaseCampaigns(database) };
      const { business, clock, customers, senders, templates, campaigns } = services;
      const createdAt = clock.now();
      await business.save({ name: 'Shop', address: '1 Main Street', email: '', phone: '555-0100' });
      senders.entries = [{ id: 's', email: 's@example.com', lastRunAt: createdAt, emailsLeft: 9 }];
      senders.chosen = 's';
      // The job looks for the choice in the real place.
      await setDoc(doc(database, 'settings/sender'), { senderId: idOf(SHOP) });
      const content = { ...EMPTY_TEMPLATE, name: 'News', subject: 'News for {{firstName}}' };
      const text = 'Hi {{firstName}} {{lastName}},\n\nsee https://example.com/élan.';
      await templates.add({ ...content, text, id: 'spring', updatedAt: createdAt }, pictures);
      for (const id of names) {
        const person = { id, email: `${id}@example.com`, firstName: id, lastName: '' };
        await customers.add({ ...person, linkCode: `code${id}`, createdAt });
        // The job looks for her in the real place.
        await setDoc(doc(database, 'customers', id), { linkCode: `code${id}` });
        await setDoc(doc(database, 'unsubscribeLinks', `code${id}`), { customerIds: [id] });
      }
      const audience = { ...EMPTY_DRAFT.audience, everyone: true };
      const draft = { id: 'one', name: 'May sale', templateId: 'spring', audience };
      await campaigns.addDraft({ ...draft, createdBy: 'owner@example.com', createdAt });
      const { review } = await openReview(services, 'one');
      expect(await confirmCampaign(services, review!, 'owner@example.com')).toEqual({
        status: 'confirmed',
      });
    });
  const shown = () =>
    inPanel((database) => new FirebaseCampaigns(database).getCampaign('one')) as Promise<
      ConfirmedCampaign | undefined
    >;
  const statusOf = async (name: string) =>
    (await stored(`campaigns/one/recipients/${name}`))!['status'] as unknown;

  it('makes four searches when the queue is empty, and reports its account', () => {
    const { apps, answers, runQueue } = copy();
    expect(runQueue()).toEqual({ sent: 0 });
    const good = { code: 200, status: undefined };
    // The unsubscribe requests, who was started, the deleted customers, the campaigns and the test
    // emails, and the report in two steps.
    expect(answers).toEqual([good, good, good, good, good, good, good]);
    expect(apps.emails).toEqual([]);
    expect(apps.isLocked).toBe(false);
  }, 60_000);

  it('AC-1: sends each of 3 recipients one email, and finishes the campaign', async () => {
    await confirm(['ana', 'bea', 'cleo']);
    const { apps, runQueue } = copy();
    expect(runQueue()).toEqual({ sent: 3 });
    expect(apps.emails.map(({ to, subject }) => [to, subject])).toEqual([
      ['ana@example.com', 'News for ana'],
      ['bea@example.com', 'News for bea'],
      ['cleo@example.com', 'News for cleo'],
    ]);
    expect(apps.emails[0]).toMatchObject({
      name: 'Shop',
      body: 'Hi ana,\n\nsee https://example.com/élan.\n\nShop\n1 Main Street\n555-0100\nUnsubscribe: https://shop.example.com/unsubscribe#codeana',
    });
    const finished = await shown();
    expect(finished).toMatchObject({
      status: 'finished',
      counts: { total: 3, sent: 3, failed: 0, uncertain: 0, skipped: 0 },
    });
    // EC-033: the job saves when it finished, and the panel can read that.
    expect(Math.abs(Date.now() - finished!.finishedAt!.getTime())).toBeLessThan(60_000);
    expect(await stored('campaigns/one/recipients/ana')).toMatchObject({
      status: 'sent',
      attempts: 1,
      sendingAt: expect.any(Timestamp) as Timestamp,
    });
    expect(runQueue()).toEqual({ sent: 0 });
    expect(apps.emails).toHaveLength(3);
    expect(await shown()).toEqual(finished);
  }, 60_000);

  it('AC-3: sends no second email after a crash right after Gmail accepted it', async () => {
    await confirm(['ana', 'bea']);
    const { apps, runQueue, advanceMinutes } = copy();
    const fetch = apps.UrlFetchApp.fetch;
    const send = apps.MailApp.sendEmail;
    apps.MailApp.sendEmail = (options) => {
      send(options);
      apps.UrlFetchApp.fetch = () => {
        throw new Error('The program is gone.');
      };
    };
    expect(runQueue).toThrow('Firestore did not answer properly. A later run tries again.');
    expect([await statusOf('ana'), await statusOf('bea')]).toEqual(['sending', 'waiting']);

    apps.UrlFetchApp.fetch = fetch;
    apps.MailApp.sendEmail = send;
    expect(runQueue()).toEqual({ sent: 1 });
    expect(await statusOf('ana')).toBe('sending');
    expect(await shown()).toMatchObject({ status: 'running' });
    advanceMinutes(11);
    expect(runQueue()).toEqual({ sent: 0 });
    expect(apps.emails.map(({ to }) => to)).toEqual(['ana@example.com', 'bea@example.com']);
    expect(await statusOf('ana')).toBe('uncertain');
    expect(await shown()).toMatchObject({
      status: 'finished',
      counts: { total: 2, sent: 1, failed: 0, uncertain: 1, skipped: 0 },
    });
  }, 60_000);

  it('AC-4: two copies without a shared lock send each email once', async () => {
    await confirm(['ana', 'bea', 'cleo']);
    const [first, second] = [copy(), copy()];
    const send = first.apps.MailApp.sendEmail;
    let other: unknown;
    first.apps.MailApp.sendEmail = (options) => {
      // The second copy does everything else while the first one waits for Gmail.
      other ??= second.runQueue();
      send(options);
    };
    expect([first.runQueue(), other]).toEqual([{ sent: 1 }, { sent: 2 }]);
    const all = [...first.apps.emails, ...second.apps.emails].map(({ to }) => to);
    expect(all).toEqual(['ana@example.com', 'bea@example.com', 'cleo@example.com']);
    expect(await shown()).toMatchObject({ status: 'finished', counts: { total: 3, sent: 3 } });
  }, 60_000);

  /** What the page saves, with a time that is more precise than a Date. */
  const REQUESTED = new Timestamp(1_767_604_000, 123_456_000);
  const request = (code: string) => put(`unsubscribes/${code}`, { at: REQUESTED, applied: false });
  /** In whole milliseconds, because the panel could not change the entry otherwise. */
  const BY_LINK = {
    unsubscribedAt: new Timestamp(REQUESTED.seconds, 123_000_000),
    unsubscribedVia: 'link',
  };

  it('EC-028, AC-1, AC-3: skips who may not get the email any more, with the reason', async () => {
    await confirm(['ana', 'bea', 'cleo', 'dora']);
    const { apps, runQueue } = copy();
    const send = apps.MailApp.sendEmail;
    // The email to Ana is being sent while everything else happens.
    apps.MailApp.sendEmail = (options) => {
      send(options);
      const { database } = connect();
      const change = (path: string, data: Record<string, Date | string | boolean>) =>
        database.save([{ path, updateTime: undefined, data }]);
      change('unsubscribes/codebea', { at: REQUESTED.toDate(), applied: false });
      change('suppressions/cleo', { bouncedAt: REQUESTED.toDate() });
      const [dora] = database.read(['customers/dora']);
      database.save([{ ...dora!, data: { linkCode: 'another' } }]);
    };
    expect(runQueue()).toEqual({ sent: 1 });
    expect(apps.emails.map(({ to }) => to)).toEqual(['ana@example.com']);
    const reasons = ['bea', 'cleo', 'dora'].map(async (name) => {
      const { status, reason, attempts } = (await stored(`campaigns/one/recipients/${name}`))!;
      return [status, reason, attempts] as unknown[];
    });
    expect(await Promise.all(reasons)).toEqual([
      ['skipped', 'unsubscribed', 0],
      ['skipped', 'bounced', 0],
      ['skipped', 'customer-gone', 0],
    ]);
    expect(await shown()).toMatchObject({
      status: 'finished',
      counts: { total: 4, sent: 1, failed: 0, uncertain: 0, skipped: 3 },
    });
  }, 60_000);

  it('EC-028, AC-1: an old link that is used during the run stops the next email', async () => {
    await confirm(['ana', 'bea', 'cleo']);
    await put('unsubscribeLinks/oldbea', { customerIds: ['bea'] });
    // Cleo had her address before. That does not make this her request.
    await put('unsubscribeLinks/codecleo', { customerIds: ['bea', 'cleo'] });
    await put('movedAddresses/bea', { linkCode: 'codecleo' });
    const { apps, answers, runQueue } = copy();
    const send = apps.MailApp.sendEmail;
    apps.MailApp.sendEmail = (options) => {
      send(options);
      if (options.to !== 'ana@example.com') return;
      const data = { at: new Date(), applied: false };
      connect().database.save([{ path: 'unsubscribes/oldbea', updateTime: undefined, data }]);
    };
    expect(runQueue()).toEqual({ sent: 2 });
    expect(apps.emails.map(({ to }) => to)).toEqual(['ana@example.com', 'cleo@example.com']);
    expect(await stored('campaigns/one/recipients/bea')).toMatchObject({
      status: 'skipped',
      reason: 'unsubscribed',
    });
    expect(answers.every(({ code: answer }) => answer === 200)).toBe(true);
    expect(runQueue()).toEqual({ sent: 0 });
    expect(await stored('suppressions/bea')).toMatchObject({ unsubscribedVia: 'link' });
    expect(await stored('suppressions/cleo')).toBeUndefined();
  }, 60_000);

  it('EC-028, AC-4: a damaged entry never means "not blocked", and others get their email', async () => {
    await confirm(['ana', 'bea']);
    await put('suppressions/ana', { bouncedAt: new GeoPoint(1, 2) });
    const { apps, runQueue } = copy();
    expect(runQueue).toThrow('A record of a customer is damaged.');
    expect(apps.emails.map(({ to }) => to)).toEqual(['bea@example.com']);
    expect(await statusOf('ana')).toBe('waiting');
  }, 60_000);

  it('EC-028, AC-5, AC-6: blocks every address of a request without a campaign', async () => {
    await put('unsubscribeLinks/code1', { customerIds: ['old', 'new'] });
    await put('movedAddresses/old', { linkCode: 'code2' });
    await put('unsubscribeLinks/code2', { customerIds: ['old', 'newest'] });
    await put('suppressions/new', { bouncedAt: CONFIRMED });
    await request('code1');
    await request('nobody');
    const { answers, runQueue } = copy();
    expect(runQueue()).toEqual({ sent: 0 });
    expect(answers.every(({ code: answer }) => answer === 200)).toBe(true);
    expect(await stored('suppressions/old')).toEqual(BY_LINK);
    expect(await stored('suppressions/newest')).toEqual(BY_LINK);
    expect(await stored('suppressions/new')).toEqual({ ...BY_LINK, bouncedAt: CONFIRMED });
    expect(await stored('unsubscribes/code1')).toEqual({ at: REQUESTED, applied: true });
    expect(await stored('unsubscribes/nobody')).toEqual({ at: REQUESTED, applied: true });
  }, 60_000);

  it('EC-028, AC-7: two copies and a crash halfway keep the first date', async () => {
    await put('unsubscribeLinks/code1', { customerIds: ['ana'] });
    await request('code1');
    const [first, second] = [copy(), copy()];
    const fetch = first.apps.UrlFetchApp.fetch;
    let saves = 0;
    first.apps.UrlFetchApp.fetch = (url, options) => {
      if (url.endsWith(':commit')) saves += 1;
      if (saves >= 2) throw new Error('The program is gone.');
      return fetch(url, options);
    };
    // It blocked her, but did not mark the request.
    expect(first.runQueue).toThrow('The answer to a save was lost.');
    expect(await stored('suppressions/ana')).toEqual(BY_LINK);
    expect(await stored('unsubscribes/code1')).toMatchObject({ applied: false });

    let other: unknown;
    first.apps.UrlFetchApp.fetch = (url, options) => {
      if (url.endsWith(':commit')) other ??= second.runQueue();
      return fetch(url, options);
    };
    expect(first.runQueue()).toEqual({ sent: 0 });
    expect(other).toEqual({ sent: 0 });
    expect(await stored('suppressions/ana')).toEqual(BY_LINK);
    expect(await stored('unsubscribes/code1')).toEqual({ at: REQUESTED, applied: true });
  }, 60_000);

  it('EC-028: applies more than 100 requests in one run', async () => {
    const codes = Array.from({ length: 110 }, (_, index) => `code${index}`);
    await inPanel((database) =>
      Promise.all(
        codes.flatMap((one) => [
          setDoc(doc(database, 'unsubscribeLinks', one), { customerIds: [`id-${one}`] }),
          setDoc(doc(database, 'unsubscribes', one), { at: REQUESTED, applied: false }),
        ]),
      ),
    );
    const { runQueue } = copy();
    expect(runQueue()).toEqual({ sent: 0 });
    const open = { collection: 'unsubscribes', field: 'applied', limit: 200 };
    const { database } = connect();
    expect(database.find({ ...open, is: false })).toEqual([]);
    expect(database.find({ ...open, is: true })).toHaveLength(110);
    expect(await stored('suppressions/id-code109')).toEqual(BY_LINK);
  }, 60_000);

  it('EC-028, EC-029: applies a request at the limit, and skips her when a place is free', async () => {
    await confirm(['ana', 'bea']);
    await put('settings/sending', { dailyLimit: 1 });
    const { apps, runQueue, advanceMinutes } = copy();
    expect(runQueue()).toEqual({ sent: 1 });
    await request('codebea');
    expect(runQueue()).toEqual({ sent: 0 });
    expect(await stored('suppressions/bea')).toEqual(BY_LINK);
    expect(await statusOf('bea')).toBe('waiting');
    const state = await stored('worker/state');
    advanceMinutes(24 * 60 + 7);
    expect(runQueue()).toEqual({ sent: 0 });
    expect(apps.emails.map(({ to }) => to)).toEqual(['ana@example.com']);
    expect(await statusOf('bea')).toBe('skipped');
    // Skipping her took no place.
    expect(await stored('worker/state')).toEqual(state);
    expect(await shown()).toMatchObject({ status: 'finished', counts: { sent: 1, skipped: 1 } });
  }, 60_000);

  it('EC-029: two copies share one limit, and continue after 24 hours', async () => {
    await confirm(['ana', 'bea', 'cleo']);
    await put('settings/sending', { dailyLimit: 2 });
    const [first, second] = [copy(), copy()];
    const send = first.apps.MailApp.sendEmail;
    let other: unknown;
    first.apps.MailApp.sendEmail = (options) => {
      // One place is left. The second copy takes it while the first one waits for Gmail.
      other ??= second.runQueue();
      send(options);
    };
    expect([first.runQueue(), other]).toEqual([{ sent: 1 }, { sent: 1 }]);
    const state = await stored('worker/state');
    const updateTime = expect.stringMatching(/^2.*Z$/) as string;
    expect(state).toEqual({
      sentAt: [expect.any(Timestamp), expect.any(Timestamp)],
      // They leave the list together with the next email.
      started: ['ana', 'bea'].map((name) => ({
        path: `campaigns/one/recipients/${name}`,
        updateTime,
      })),
    });
    expect(await statusOf('cleo')).toBe('waiting');

    first.answers.length = 0;
    first.advanceMinutes(24 * 60 - 1);
    expect(first.runQueue()).toEqual({ sent: 0 });
    // The requests, who was started and these two recipients, the deleted customers, the running
    // campaigns, who is "sending", the test emails, the limit together with its state and the chosen
    // account, and the report in two steps.
    expect(first.answers).toEqual(Array(11).fill({ code: 200, status: undefined }));
    expect(await stored('worker/state')).toEqual(state);
    // Including the 6 minutes that the last email of a run counts longer.
    first.advanceMinutes(8);
    expect(first.runQueue()).toEqual({ sent: 1 });
    const all = [...first.apps.emails, ...second.apps.emails].map(({ to }) => to);
    expect(all.sort()).toEqual(['ana@example.com', 'bea@example.com', 'cleo@example.com']);
    expect((await stored('worker/state'))!['sentAt']).toHaveLength(1);
    expect(await shown()).toMatchObject({ status: 'finished', counts: { total: 3, sent: 3 } });
  }, 60_000);

  it('EC-029: saves 400 times together with an email', async () => {
    await confirm(['ana', 'bea']);
    await put('settings/sending', { dailyLimit: 400 });
    await put('worker/state', { sentAt: Array(399).fill(Timestamp.now()) });
    const { apps, runQueue } = copy();
    expect(runQueue()).toEqual({ sent: 1 });
    expect(apps.emails.map(({ to }) => to)).toEqual(['ana@example.com']);
    expect((await stored('worker/state'))!['sentAt']).toHaveLength(400);
  }, 60_000);

  it('EC-029: stops for 24 hours when the state is lost, and then continues', async () => {
    await confirm(['ana', 'bea']);
    await put('settings/sending', { dailyLimit: 1 });
    const { runQueue, advanceMinutes } = copy();
    expect(runQueue()).toEqual({ sent: 1 });
    await inPanel((database) => deleteDoc(doc(database, 'worker/state')));
    expect(runQueue).toThrow(
      'The count of the last 24 hours was missing or damaged. Sending continues after 24 hours.',
    );
    expect(runQueue()).toEqual({ sent: 0 });
    advanceMinutes(24 * 60 + 7);
    expect(runQueue()).toEqual({ sent: 1 });
    expect(await shown()).toMatchObject({ status: 'finished' });
  }, 60_000);

  it('EC-043 AC-1, AC-2: reports an account that the panel can list and choose, and waits for it', async () => {
    await confirm(['ana']);
    await inPanel((database) => deleteDoc(doc(database, 'settings/sender')));
    const { apps, runQueue } = copy(' Shop@Example.com ');
    apps.emailsLeft = 42;
    expect(runQueue()).toEqual({ sent: 0 });
    expect(await statusOf('ana')).toBe('waiting');
    await put('allowedUsers/owner@example.com', {});
    const owner = environment
      .authenticatedContext('owner', { email: 'owner@example.com', email_verified: true })
      .firestore() as unknown as Firestore;
    // With the security rules, as the owner does it.
    const senders = new FirebaseSenders(owner);
    const [sender, ...others] = await senders.list();
    expect(others).toEqual([]);
    expect(sender).toEqual({
      id: idOf(SHOP),
      email: SHOP,
      lastRunAt: expect.any(Date) as Date,
      emailsLeft: 42,
    });
    expect(Object.keys((await stored(`senders/${idOf(SHOP)}`))!).sort()).toEqual([
      'email',
      'emailsLeft',
      'lastRunAt',
    ]);
    await senders.choose(sender!.id);
    expect(runQueue()).toEqual({ sent: 1 });
    expect(await stored('campaigns/one/recipients/ana')).toMatchObject({
      status: 'sent',
      senderId: idOf(SHOP),
    });
  }, 60_000);

  it('EC-043 AC-3, AC-7: another account continues, and ends what the old one left', async () => {
    await confirm(['ana', 'bea', 'cleo']);
    const [first, second] = [copy(), copy('new@example.com')];
    const send = first.apps.MailApp.sendEmail;
    first.apps.MailApp.sendEmail = (options) => {
      send(options);
      const { database } = connect();
      const [choice] = database.read(['settings/sender']);
      database.save([{ ...choice!, data: { senderId: idOf('new@example.com') } }]);
    };
    expect(first.runQueue()).toEqual({ sent: 1 });
    expect(await statusOf('bea')).toBe('waiting');
    // As if the first copy had stopped before it saved the result of another email.
    const bea = (await stored('campaigns/one/recipients/bea'))!;
    const sendingAt = Timestamp.now();
    const left = { ...bea, status: 'sending', attempts: 1, sendingAt, senderId: idOf(SHOP) };
    await put('campaigns/one/recipients/bea', left);
    second.advanceMinutes(11);
    expect(first.runQueue()).toEqual({ sent: 0 });
    expect(second.runQueue()).toEqual({ sent: 1 });
    expect(first.apps.emails.map(({ to }) => to)).toEqual(['ana@example.com']);
    expect(second.apps.emails.map(({ to }) => to)).toEqual(['cleo@example.com']);
    expect(await statusOf('bea')).toBe('uncertain');
    expect(await shown()).toMatchObject({
      status: 'finished',
      counts: { total: 3, sent: 2, uncertain: 1 },
    });
    // Both accounts share the count of the last 24 hours.
    expect((await stored('worker/state'))!['sentAt']).toHaveLength(2);
  }, 60_000);

  /** The panel changes the status with the real rules. */
  const press = async (control: Control) => {
    await put('allowedUsers/owner@example.com', {});
    const owner = environment
      .authenticatedContext('owner', { email: 'owner@example.com', email_verified: true })
      .firestore() as unknown as Firestore;
    expect(await controlCampaign(new FirebaseCampaigns(owner), 'one', control)).toEqual({
      status: 'done',
    });
  };
  /** The status changes while Gmail has the first email. */
  const stopWhileSending = (apps: FakeAppsScript, status: string) => {
    const send = apps.MailApp.sendEmail;
    apps.MailApp.sendEmail = (options) => {
      send(options);
      const { database } = connect();
      database.save([{ ...database.read(['campaigns/one'])[0]!, data: { status } }]);
      apps.MailApp.sendEmail = send;
    };
  };

  it('EC-032, AC-1, AC-2: stops after the email that is being sent, and sends the others once', async () => {
    await confirm(['ana', 'bea', 'cleo']);
    const { apps, answers, runQueue } = copy();
    stopWhileSending(apps, 'paused');
    expect(runQueue()).toEqual({ sent: 1 });
    expect(await shown()).toMatchObject({ status: 'paused', counts: { total: 3, sent: 1 } });
    expect(runQueue()).toEqual({ sent: 0 });
    expect(await statusOf('bea')).toBe('waiting');
    await press('resume');
    expect(runQueue()).toEqual({ sent: 2 });
    expect(apps.emails.map(({ to }) => to)).toEqual([
      'ana@example.com',
      'bea@example.com',
      'cleo@example.com',
    ]);
    expect(await shown()).toMatchObject({ status: 'finished', counts: { total: 3, sent: 3 } });
    expect((await stored('worker/state'))!['sentAt']).toHaveLength(3);
    // The result of Ana is saved again, because the campaign changed meanwhile.
    expect(answers.filter(({ code: answer }) => answer !== 200)).toEqual([
      { code: 400, status: 'FAILED_PRECONDITION' },
    ]);
  }, 60_000);

  it('EC-032, AC-3: sends nothing any more after "Cancel"', async () => {
    await confirm(['ana', 'bea']);
    const { apps, runQueue, advanceMinutes } = copy();
    stopWhileSending(apps, 'cancelled');
    expect(runQueue()).toEqual({ sent: 1 });
    advanceMinutes(25 * 60);
    expect(runQueue()).toEqual({ sent: 0 });
    expect(apps.emails.map(({ to }) => to)).toEqual(['ana@example.com']);
    expect(await statusOf('bea')).toBe('waiting');
    expect(await shown()).toMatchObject({ status: 'cancelled', counts: { total: 2, sent: 1 } });
  }, 60_000);

  it.each<[Control, string]>([
    ['pause', 'paused'],
    ['cancel', 'cancelled'],
  ])(
    'EC-032: a crash before "%s" still ends as "uncertain"',
    async (control, status) => {
      await confirm(['ana', 'bea']);
      const { apps, runQueue, advanceMinutes } = copy();
      const fetch = apps.UrlFetchApp.fetch;
      const send = apps.MailApp.sendEmail;
      apps.MailApp.sendEmail = (options) => {
        send(options);
        apps.UrlFetchApp.fetch = () => {
          throw new Error('The program is gone.');
        };
      };
      expect(runQueue).toThrow('Firestore did not answer properly. A later run tries again.');
      apps.UrlFetchApp.fetch = fetch;
      apps.MailApp.sendEmail = send;
      await press(control);
      expect(runQueue()).toEqual({ sent: 0 });
      expect(await statusOf('ana')).toBe('sending');
      advanceMinutes(11);
      expect(runQueue()).toEqual({ sent: 0 });
      expect([await statusOf('ana'), await statusOf('bea')]).toEqual(['uncertain', 'waiting']);
      expect(await shown()).toMatchObject({ status, counts: { total: 2, sent: 0, uncertain: 1 } });
      expect(apps.emails.map(({ to }) => to)).toEqual(['ana@example.com']);
    },
    60_000,
  );

  it('EC-030: sends the test that the panel asked for before the campaign, and ends it', async () => {
    await confirm(['ana']);
    await put('allowedUsers/owner@example.com', {});
    const owner = environment
      .authenticatedContext('owner', { email: 'owner@example.com', email_verified: true })
      .firestore() as unknown as Firestore;
    // With the security rules, as the owner does it.
    const services = { ...fakeServices(), testEmails: new FirebaseTestEmails(owner) };
    const { business, clock, senders } = services;
    await business.save({ name: 'Shop', address: '1 Main Street', email: '', phone: '555-0100' });
    senders.entries = [{ id: 's', email: SHOP, lastRunAt: clock.now(), emailsLeft: 9 }];
    senders.chosen = 's';
    const { name: _name, ...empty } = EMPTY_TEMPLATE;
    const pictures = [0, 1, 2].map((start) => ({
      ...rose,
      data: Uint8Array.from({ length: 100 * 1024 }, (_, index) => index * 7 + start),
    }));
    const ask = async () => {
      const result = await requestTest(services, {
        account: 'owner@example.com',
        template: { ...empty, subject: 'News for {{firstName}}', text: 'Hi {{fullName}}' },
        pictures,
        customer: { id: 'a'.repeat(64), firstName: 'Bea', lastName: 'Example' },
      });
      return result.status === 'requested' ? result.id : result.status;
    };
    const id = await ask();
    expect(await ask()).toBe(id);
    const { apps, answers, runQueue } = copy();
    runQueue();
    expect(apps.emails.map(({ to, subject }) => [to, subject])).toEqual([
      ['owner@example.com', '[Test] News for Bea'],
      ['ana@example.com', 'News for ana'],
    ]);
    const { body, inlineImages } = apps.emails[0]!;
    expect(body).toContain('Hi Bea Example');
    expect(body).toContain('Unsubscribe: https://shop.example.com/unsubscribe#test');
    Object.values(inlineImages!).forEach((blob, index) => {
      const bytes = Buffer.from(new Uint8Array(blob.getBytes()));
      expect(bytes.equals(pictures[index]!.data)).toBe(true);
    });
    expect(Object.keys(inlineImages!)).toHaveLength(3);
    expect(await stored(`testEmails/${id}`)).toMatchObject({
      ...{ status: 'sent', attempts: 1, needsJob: false, senderId: idOf(SHOP) },
    });
    // The real answer to deleting is understood, and nothing is left.
    expect(answers.every(({ code: answer }) => answer === 200)).toBe(true);
    for (const number of [1, 2, 3]) {
      expect(await stored(`testEmails/${id}/pictures/${number}`)).toBeUndefined();
    }
    expect((await stored('worker/state'))!['sentAt']).toHaveLength(2);
    expect(runQueue()).toEqual({ sent: 0 });
    expect(await ask()).toBe(id.replace(/1$/, '2'));
  }, 60_000);

  it('EC-044 AC-4: sends the 3 largest pictures to everybody, with every byte as it was', async () => {
    const pictures = [0, 1, 2].map((start) => ({
      ...rose,
      // Every possible byte, and different ones in each picture.
      data: Uint8Array.from({ length: 100 * 1024 }, (_, index) => index * 7 + start),
      alt: `Picture ${start}`,
    }));
    await confirm(['ana', 'bea'], pictures);
    const { apps, runQueue } = copy();
    const fetch = vi.spyOn(apps.UrlFetchApp, 'fetch');
    expect(runQueue()).toEqual({ sent: 2 });
    const searches = fetch.mock.calls.filter(([, { payload }]) => payload.includes('"pictures"'));
    expect(searches).toHaveLength(1);
    expect(apps.emails.map(({ to }) => to)).toEqual(['ana@example.com', 'bea@example.com']);
    for (const { htmlBody, inlineImages } of apps.emails) {
      const names = [...htmlBody.matchAll(/src="cid:([^"]*)"/g)].map(([, name]) => name);
      expect(names).toEqual(['picture1', 'picture2', 'picture3']);
      expect(Object.keys(inlineImages!)).toEqual(names);
      Object.values(inlineImages!).forEach((blob, index) => {
        expect(blob.getContentType()).toBe('image/jpeg');
        const bytes = Buffer.from(new Uint8Array(blob.getBytes()));
        expect(bytes.equals(pictures[index]!.data)).toBe(true);
      });
    }
    expect(await shown()).toMatchObject({ status: 'finished' });
  }, 60_000);

  it('EC-044 AC-6: sends nothing while a picture is missing or damaged, and says so', async () => {
    await confirm(['ana'], [rose, { ...rose, alt: 'A tulip' }]);
    const PICTURE = 'campaigns/one/pictures/2';
    const whole = (await stored(PICTURE))!;
    const { apps, runQueue } = copy();
    const problem = 'A picture of a running campaign is missing or damaged.';
    await inPanel((database) => deleteDoc(doc(database, PICTURE)));
    expect(runQueue).toThrow(problem);
    await put(PICTURE, { ...whole, place: new GeoPoint(1, 2) });
    expect(runQueue).toThrow(problem);
    expect(apps.emails).toEqual([]);
    expect(await statusOf('ana')).toBe('waiting');
    expect(await shown()).toMatchObject({ status: 'running', problem: 'damaged-pictures' });
    await put(PICTURE, whole);
    expect(runQueue()).toEqual({ sent: 1 });
    expect(Object.keys(apps.emails[0]!.inlineImages!)).toEqual(['picture1', 'picture2']);
    expect(await shown()).toMatchObject({ status: 'finished' });
    expect(await shown()).not.toHaveProperty('problem');
  }, 60_000);
});
