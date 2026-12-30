import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { loadWorker } from '../../harness/lib/worker-simulator.ts';
import { FirestoreRest } from '../../src/adapters/apps-script/firestore-rest.ts';
import { FakeAppsScript } from '../../src/adapters/fakes/fake-apps-script.ts';
import type { Fields } from '../../src/modules/sending/job-database.ts';
import { EMULATOR_TOKEN, fetchFromEmulator } from '../rules/apps-script-emulator.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { draw } from './support/photos.ts';
import { expect, test } from './support/test.ts';

const BUILT = 'dist/worker/Code.js';

/** Builds the job now. An old file is removed first, so a failed build cannot go unnoticed. */
const buildJob = () => {
  rmSync(BUILT, { force: true });
  execFileSync(process.execPath, ['harness/bin/build-worker.ts']);
  return readFileSync(BUILT, 'utf8');
};

/** Everything that Apps Script gives to the job. */
const servicesOf = (apps: FakeAppsScript) => {
  const { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp } = apps;
  const { Session, Utilities } = apps;
  const services = { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp };
  return { ...services, Session, Utilities };
};
const accountId = (address: string) => createHash('sha256').update(address).digest('hex');
/** EC-043: the owner chose the account of this copy. Without a choice, the job sends nothing. */
const choiceOf = ({ ownAddress }: FakeAppsScript) => ({
  path: 'settings/sender',
  updateTime: undefined,
  data: { senderId: accountId(ownAddress) },
});

test('EC-026: AC-7 the built job ends without an error and sends nothing when the queue is empty', () => {
  const apps = new FakeAppsScript();
  apps.token = EMULATOR_TOKEN;
  apps.properties = { ...apps.properties, PROJECT_ID };
  const answers: { url: string; collection?: string; code: number; found: unknown[] }[] = [];
  apps.UrlFetchApp.fetch = (url, options) => {
    const response = fetchFromEmulator(url, options);
    // A search and reading give a list, and saving gives one object.
    const entries = [JSON.parse(response.getContentText())].flat() as {
      document?: unknown;
      found?: unknown;
    }[];
    const found = entries.filter((entry) => entry.document ?? entry.found);
    const { structuredQuery } = JSON.parse(options.payload) as {
      structuredQuery?: { from: { collectionId: string }[] };
    };
    const collection = structuredQuery?.from[0]?.collectionId;
    answers.push({ url, collection, code: response.getResponseCode(), found });
    return response;
  };

  expect(loadWorker(buildJob(), servicesOf(apps)).runQueue()).toEqual({ sent: 0 });

  // The local Firestore really answered, and it found no request to unsubscribe or to erase somebody,
  // no campaign and no test email.
  const documents = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
  const nothing = { url: `${documents}:runQuery`, code: 200, found: [] };
  expect(answers).toEqual([
    { ...nothing, collection: 'unsubscribes' },
    // EC-032: whose email was started.
    { ...nothing, url: `${documents}:batchGet`, collection: undefined },
    // EC-045
    { ...nothing, collection: 'erasures' },
    { ...nothing, collection: 'campaigns' },
    // EC-030
    { ...nothing, collection: 'testEmails' },
    // EC-043: then it reports its account, which was not connected before.
    { ...nothing, url: `${documents}:batchGet`, collection: undefined },
    { ...nothing, url: `${documents}:commit`, collection: undefined },
  ]);
  expect(apps.emails).toEqual([]);
  expect(apps.isLocked).toBe(false);
});

test('EC-027: a campaign that the built job sent is shown as finished, and cannot be changed', async ({
  page,
}) => {
  const apps = new FakeAppsScript();
  apps.token = EMULATOR_TOKEN;
  apps.properties = { ...apps.properties, PROJECT_ID };
  apps.UrlFetchApp.fetch = fetchFromEmulator;
  const now = new Date();
  const person = { firstName: 'Ana', lastName: '', linkCode: 'a'.repeat(32) };
  const waiting = { ...person, status: 'waiting', attempts: 0 };
  const campaign = `campaigns/${'d'.repeat(32)}`;
  const recipients = `${campaign}/recipients`;
  const create = (path: string, data: Fields) => ({ path, updateTime: undefined, data });
  const saved = new FirestoreRest(apps, PROJECT_ID).save([
    choiceOf(apps),
    create(campaign, {
      name: 'May sale',
      status: 'running',
      createdBy: 'owner@example.com',
      createdAt: now,
      confirmedBy: 'owner@example.com',
      confirmedAt: now,
      attemptId: 'b'.repeat(32),
      template: {
        ...{ name: 'News', subject: 'Hello {{firstName}}', heading: '', text: 'We have news.' },
        ...{ buttonLabel: '', buttonUrl: '', updatedAt: now },
        fallbacks: { firstName: 'there', lastName: '', fullName: 'there' },
      },
      details: { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' },
      counts: { total: 3, sent: 0, failed: 0, uncertain: 0, skipped: 0 },
      pictureCount: 0,
    }),
    create(`${recipients}/ana`, { ...waiting, email: 'ana@example.com' }),
    create(`${recipients}/bea`, { ...waiting, email: 'bea@example.com' }),
    // No email can be built for this address.
    create(`${recipients}/cleo`, { ...waiting, email: 'cleo' }),
    // EC-028: whoever is no longer a customer gets no email.
    ...['ana', 'bea', 'cleo'].map((id) => create(`customers/${id}`, person)),
  ]);
  expect(saved.status).toBe('saved');

  expect(loadWorker(buildJob(), servicesOf(apps)).runQueue()).toEqual({ sent: 2 });
  expect(apps.emails.map(({ to }) => to)).toEqual(['ana@example.com', 'bea@example.com']);

  await page.goto('/#/campaigns');
  await page.getByLabel('Email address').fill('owner@example.com');
  await page.getByRole('button', { name: 'Sign in for testing' }).click();
  const row = page.getByRole('list', { name: 'Campaigns' }).getByRole('listitem');
  await expect(row).toContainText('Finished');
  await expect(row).toContainText('2 sent');
  await expect(row.getByRole('button')).toHaveCount(0);
  await row.getByRole('link').click();
  const facts = page.locator('dl[aria-label="Campaign"] dd');
  await expect(facts.nth(0)).toHaveText('Finished');
  await expect(facts.nth(1)).toHaveText('2 sent of 3');
  await expect(facts.nth(2)).toHaveText('Hello {{firstName}}');
  const main = page.getByRole('main');
  await expect(main.getByRole('textbox')).toHaveCount(0);
  await expect(main.getByRole('button')).toHaveCount(0);
});

test('EC-029: the built job obeys the limit that the owner saved, and the rest keeps waiting', async ({
  page,
}) => {
  const apps = new FakeAppsScript();
  apps.token = EMULATOR_TOKEN;
  apps.properties = { ...apps.properties, PROJECT_ID };
  apps.UrlFetchApp.fetch = fetchFromEmulator;
  const now = new Date();
  const campaign = `campaigns/${'e'.repeat(32)}`;
  const create = (path: string, data: Fields) => ({ path, updateTime: undefined, data });
  const recipient = (name: string) =>
    create(`${campaign}/recipients/${name}`, {
      ...{ email: `${name}@example.com`, firstName: name, lastName: '' },
      ...{ linkCode: 'a'.repeat(32), status: 'waiting', attempts: 0 },
    });
  const saved = new FirestoreRest(apps, PROJECT_ID).save([
    choiceOf(apps),
    create(campaign, {
      name: 'June sale',
      status: 'running',
      createdBy: 'owner@example.com',
      createdAt: now,
      confirmedBy: 'owner@example.com',
      confirmedAt: now,
      attemptId: 'b'.repeat(32),
      template: {
        ...{ name: 'News', subject: 'Hello', heading: '', text: 'We have news.' },
        ...{ buttonLabel: '', buttonUrl: '', updatedAt: now },
        fallbacks: { firstName: 'there', lastName: '', fullName: 'there' },
      },
      details: { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' },
      counts: { total: 3, sent: 0, failed: 0, uncertain: 0, skipped: 0 },
      pictureCount: 0,
    }),
    ...['ana', 'bea', 'cleo'].flatMap((name) => [
      recipient(name),
      create(`customers/${name}`, { linkCode: 'a'.repeat(32) }),
    ]),
  ]);
  expect(saved.status).toBe('saved');

  await page.goto('/#/settings');
  await page.getByLabel('Email address').fill('owner@example.com');
  await page.getByRole('button', { name: 'Sign in for testing' }).click();
  const setting = page.getByRole('region', { name: 'Daily limit' });
  await setting.getByRole('textbox', { name: 'Emails per day', exact: true }).fill('2');
  await setting.getByRole('button', { name: 'Save limit', exact: true }).click();
  await expect(setting.getByRole('status')).toHaveText('The daily limit was saved.');

  const { runQueue } = loadWorker(buildJob(), servicesOf(apps));
  expect(runQueue()).toEqual({ sent: 2 });
  expect(runQueue()).toEqual({ sent: 0 });
  expect(apps.emails.map(({ to }) => to)).toEqual(['ana@example.com', 'bea@example.com']);

  await page.goto('/#/campaigns');
  const row = page.getByRole('list', { name: 'Campaigns' }).getByRole('listitem');
  await expect(row).toContainText('Sending');
  await expect(row).toContainText('1 waiting');
});

test('EC-028: a customer who unsubscribes after the campaign was confirmed gets no email, and the panel shows it', async ({
  page,
}) => {
  const apps = new FakeAppsScript();
  apps.token = EMULATOR_TOKEN;
  apps.properties = { ...apps.properties, PROJECT_ID };
  apps.UrlFetchApp.fetch = fetchFromEmulator;
  const database = new FirestoreRest(apps, PROJECT_ID);
  const now = new Date();
  const campaign = `campaigns/${'c'.repeat(32)}`;
  const create = (path: string, data: Fields) => ({ path, updateTime: undefined, data });
  const idOf = (name: string) => createHash('sha256').update(`${name}@example.com`).digest('hex');
  const codeOf = (name: string) => idOf(name).slice(0, 32);
  const names = ['ana', 'bea', 'cleo'];
  const saved = database.save([
    choiceOf(apps),
    create(campaign, {
      name: 'July sale',
      status: 'running',
      createdBy: 'owner@example.com',
      createdAt: now,
      confirmedBy: 'owner@example.com',
      confirmedAt: now,
      attemptId: 'b'.repeat(32),
      template: {
        ...{ name: 'News', subject: 'Hello', heading: '', text: 'We have news.' },
        ...{ buttonLabel: '', buttonUrl: '', updatedAt: now },
        fallbacks: { firstName: 'there', lastName: '', fullName: 'there' },
      },
      details: { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' },
      counts: { total: 3, sent: 0, failed: 0, uncertain: 0, skipped: 0 },
      pictureCount: 0,
    }),
    ...names.flatMap((name) => {
      const person = {
        ...{ email: `${name}@example.com`, firstName: name, lastName: '' },
        linkCode: codeOf(name),
      };
      const search = { firstNameLower: name, lastNameLower: '', createdAt: now };
      return [
        create(`customers/${idOf(name)}`, { ...person, ...search }),
        create(`unsubscribeLinks/${codeOf(name)}`, { customerIds: [idOf(name)] }),
        create(`${campaign}/recipients/${idOf(name)}`, {
          ...person,
          ...{ status: 'waiting', attempts: 0 },
        }),
      ];
    }),
  ]);
  expect(saved.status).toBe('saved');

  await page.goto(`/unsubscribe#${codeOf('bea')}`);
  await page.getByRole('button', { name: 'Unsubscribe', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('You are unsubscribed.');

  expect(loadWorker(buildJob(), servicesOf(apps)).runQueue()).toEqual({ sent: 2 });
  const sentTo = apps.emails.map(({ to }) => to).sort();
  expect(sentTo).toEqual(['ana@example.com', 'cleo@example.com']);
  const [bea] = database.read([`${campaign}/recipients/${idOf('bea')}`]);
  expect(bea?.data).toMatchObject({ status: 'skipped', reason: 'unsubscribed', attempts: 0 });

  await page.goto(`/#/customers/${idOf('bea')}`);
  await page.getByLabel('Email address').fill('owner@example.com');
  await page.getByRole('button', { name: 'Sign in for testing' }).click();
  const labels = page.getByRole('main').getByRole('status').getByRole('paragraph');
  const blocked = 'This address does not receive campaigns.';
  await expect(labels).toHaveText([/^Unsubscribed on /, blocked]);
  // The rules must accept these changes of an entry that the job saved.
  await page.getByRole('button', { name: 'Mark as bounced', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Mark as bounced', exact: true }).click();
  await expect(labels).toHaveText([/^Unsubscribed on /, /^Bounced on /, blocked]);
  await page.getByRole('button', { name: 'Undo bounced', exact: true }).click();
  await expect(labels).toHaveText([/^Unsubscribed on /, blocked]);

  await page.goto('/#/campaigns');
  const row = page.getByRole('list', { name: 'Campaigns' }).getByRole('listitem');
  await expect(row).toContainText('Finished');
  await expect(row).toContainText('2 sent');
});

test('EC-043: a connected account appears in Settings by itself, and sends only after the owner chose it', async ({
  page,
}) => {
  const token = 'made-up-secret-token';
  /** A copy of the job in its own Google account. Its token opens the local Firestore. */
  const connect = (address: string) => {
    const apps = new FakeAppsScript();
    apps.token = token;
    apps.ownAddress = address;
    apps.properties = { ...apps.properties, PROJECT_ID };
    apps.UrlFetchApp.fetch = (url, options) => {
      expect(options.headers['Authorization']).toBe(`Bearer ${token}`);
      const headers = { ...options.headers, Authorization: `Bearer ${EMULATOR_TOKEN}` };
      return fetchFromEmulator(url, { ...options, headers });
    };
    return apps;
  };
  const shop = connect('Shop@Example.com');
  const other = connect('other@example.com');
  const local = new FakeAppsScript();
  local.token = EMULATOR_TOKEN;
  local.UrlFetchApp.fetch = fetchFromEmulator;
  const database = new FirestoreRest(local, PROJECT_ID);
  const now = new Date();
  const campaign = `campaigns/${'9'.repeat(32)}`;
  const create = (path: string, data: Fields) => ({ path, updateTime: undefined, data });
  const saved = database.save([
    create(campaign, {
      name: 'September sale',
      status: 'running',
      createdBy: 'owner@example.com',
      createdAt: now,
      confirmedBy: 'owner@example.com',
      confirmedAt: now,
      attemptId: 'b'.repeat(32),
      template: {
        ...{ name: 'News', subject: 'Hello', heading: '', text: 'We have news.' },
        ...{ buttonLabel: '', buttonUrl: '', updatedAt: now },
        fallbacks: { firstName: 'there', lastName: '', fullName: 'there' },
      },
      details: { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' },
      counts: { total: 2, sent: 0, failed: 0, uncertain: 0, skipped: 0 },
      pictureCount: 0,
    }),
    ...['ana', 'bea'].flatMap((name) => {
      const person = { firstName: name, lastName: '', linkCode: 'a'.repeat(32) };
      const waiting = { ...person, status: 'waiting', attempts: 0 };
      return [
        create(`${campaign}/recipients/${name}`, { ...waiting, email: `${name}@example.com` }),
        create(`customers/${name}`, person),
      ];
    }),
  ]);
  expect(saved.status).toBe('saved');

  await page.goto('/#/settings');
  await page.getByLabel('Email address').fill('owner@example.com');
  await page.getByRole('button', { name: 'Sign in for testing' }).click();
  const section = page.getByRole('region', { name: 'Sending account' });
  await expect(section).toContainText('No Gmail account is connected');

  const code = buildJob();
  const fromShop = loadWorker(code, servicesOf(shop));
  const fromOther = loadWorker(code, servicesOf(other));
  expect(fromShop.runQueue()).toEqual({ sent: 0 });
  expect(fromOther.runQueue()).toEqual({ sent: 0 });
  expect([...shop.emails, ...other.emails]).toEqual([]);

  await page.reload();
  const accounts = section
    .getByRole('list', { name: 'Connected Gmail accounts' })
    .getByRole('listitem');
  await expect(accounts).toHaveCount(2);
  await expect(accounts.nth(0)).toContainText('other@example.com');
  await expect(accounts.nth(1)).toContainText('shop@example.com');
  await expect(section).toContainText('No sending account is chosen');
  await expect(section).not.toContainText('Not responding');
  // Neither the page nor the entry that it reads holds a token.
  expect(await page.content()).not.toContain(token);
  const [entry] = database.read([`senders/${accountId('shop@example.com')}`]);
  expect(Object.keys(entry!.data).sort()).toEqual(['email', 'emailsLeft', 'lastRunAt']);
  expect(JSON.stringify(entry)).not.toContain(token);

  await section.getByRole('button', { name: 'Choose shop@example.com', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Send from this account?' });
  await expect(dialog).toContainText('2 emails are still waiting to be sent.');
  await dialog.getByRole('button', { name: 'Send from this account', exact: true }).click();
  await expect(accounts.nth(1)).toContainText('Sends your emails');
  await expect(accounts.nth(0)).not.toContainText('Sends your emails');

  expect(fromOther.runQueue()).toEqual({ sent: 0 });
  expect(fromShop.runQueue()).toEqual({ sent: 2 });
  expect(fromShop.runQueue()).toEqual({ sent: 0 });
  expect(fromOther.runQueue()).toEqual({ sent: 0 });
  expect(shop.emails.map(({ to }) => to)).toEqual(['ana@example.com', 'bea@example.com']);
  expect(other.emails).toEqual([]);

  await page.goto('/#/campaigns');
  const row = page.getByRole('list', { name: 'Campaigns' }).getByRole('listitem');
  await expect(row).toContainText('Finished');
  await expect(row).toContainText('2 sent');
});

/** Adds a picture to a template in the panel, and confirms a campaign for Ana and Bea with it. */
const confirmWithPicture = async (page: Page) => {
  const apps = new FakeAppsScript();
  apps.token = EMULATOR_TOKEN;
  apps.properties = { ...apps.properties, PROJECT_ID };
  apps.UrlFetchApp.fetch = fetchFromEmulator;
  const documents = `http://${FIRESTORE.host}:${FIRESTORE.port}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
  /** Reads or changes the database itself, past the security rules. */
  const request = async (path: string, change?: { method: string; body?: string }) => {
    const headers = { Authorization: `Bearer ${EMULATOR_TOKEN}` };
    const response = await fetch(`${documents}/${path}`, { ...change, headers });
    expect(response.status).toBe(200);
    return (await response.json()) as { fields?: Record<string, { bytesValue?: string }> };
  };
  const now = new Date();
  const templateId = 'a'.repeat(32);
  const template = `templates/${templateId}`;
  const campaign = `campaigns/${'f'.repeat(32)}`;
  const create = (path: string, data: Fields) => ({ path, updateTime: undefined, data });
  const saved = new FirestoreRest(apps, PROJECT_ID).save([
    create(template, {
      ...{ name: 'Spring news', subject: 'Hello', heading: '', text: 'We have news.' },
      ...{ buttonLabel: '', buttonUrl: '', updatedAt: now },
      fallbacks: { firstName: 'there', lastName: '', fullName: 'there' },
    }),
    create('settings/business', {
      ...{ name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' },
    }),
    create(`senders/${accountId(apps.ownAddress)}`, {
      ...{ email: apps.ownAddress, lastRunAt: now, emailsLeft: 100 },
    }),
    choiceOf(apps),
    ...['ana', 'bea'].map((name) => {
      const id = createHash('sha256').update(`${name}@example.com`).digest('hex');
      return create(`customers/${id}`, {
        ...{ email: `${name}@example.com`, firstName: name, lastName: '' },
        ...{ firstNameLower: name, lastNameLower: '', linkCode: id.slice(0, 32), createdAt: now },
      });
    }),
    create(campaign, {
      ...{ name: 'August sale', status: 'draft', templateId },
      audience: {
        everyone: true,
        ...{ groupIds: [], customerIds: [], linkCodes: [], excludedGroupIds: [] },
      },
      ...{ createdBy: 'owner@example.com', createdAt: now },
    }),
  ]);
  expect(saved.status).toBe('saved');

  await page.goto(`/#/${template}`);
  await page.getByLabel('Email address').fill('owner@example.com');
  await page.getByRole('button', { name: 'Sign in for testing' }).click();
  // Noise needs many different bytes.
  const buffer = await draw(page, 'jpeg', 400, 300, 'noise');
  await page
    .getByLabel(/^New picture \(/)
    .setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer });
  await page.getByRole('textbox', { name: 'What the new picture shows' }).fill('Red roses');
  await page.getByRole('button', { name: 'Add picture', exact: true }).click();
  const pictures = page.getByRole('list', { name: 'Pictures', exact: true }).getByRole('img');
  await expect(pictures).toHaveCount(1, { timeout: 20_000 });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Templates');
  const original = (await request(`${template}/pictures/1`)).fields!['data']!.bytesValue!;
  expect(Buffer.from(original, 'base64').length).toBeGreaterThan(10_000);

  await page.goto(`/#/${campaign}/review`);
  const confirm = page.getByRole('button', { name: 'Confirm and send', exact: true });
  await expect(confirm).toHaveAttribute('aria-disabled', 'false');
  await confirm.click();
  const facts = page.locator('dl[aria-label="Campaign"] dd');
  await expect(facts.nth(0)).toHaveText('Sending');
  await expect(facts.nth(1)).toHaveText('2 waiting of 2');

  const { runQueue } = loadWorker(buildJob(), servicesOf(apps));
  /** Both customers got the picture exactly as the template had it when she confirmed. */
  const expectPictureInEmails = () => {
    const sentTo = apps.emails.map(({ to }) => to).sort();
    expect(sentTo).toEqual(['ana@example.com', 'bea@example.com']);
    for (const { htmlBody, inlineImages } of apps.emails) {
      expect(htmlBody.match(/<img src="[^"]*"/g)).toEqual(['<img src="cid:picture1"']);
      expect(Object.keys(inlineImages!)).toEqual(['picture1']);
      const picture = inlineImages!['picture1']!;
      expect(picture.getContentType()).toBe('image/jpeg');
      expect(Buffer.from(picture.getBytes()).toString('base64')).toBe(original);
    }
  };
  return { apps, runQueue, request, template, campaign, facts, expectPictureInEmails };
};

test('EC-044: AC-7 the built job sends the picture with the same bytes as in the template', async ({
  page,
}) => {
  const sending = await confirmWithPicture(page);
  const { runQueue, request, template, facts, expectPictureInEmails } = sending;
  // The campaign has its own copy, so this no longer matters.
  await request(`${template}/pictures/1`, { method: 'DELETE' });
  await request(template, { method: 'DELETE' });

  expect(runQueue()).toEqual({ sent: 2 });
  expectPictureInEmails();
  await page.reload();
  await expect(facts.nth(0)).toHaveText('Finished');
  await expect(facts.nth(1)).toHaveText('2 sent of 2');
});

test('EC-044: AC-6 nothing is sent while a picture is damaged, and the campaign page says why', async ({
  page,
}) => {
  const sending = await confirmWithPicture(page);
  const { apps, runQueue, request, campaign, facts, expectPictureInEmails } = sending;
  const picture = `${campaign}/pictures/1`;
  const { fields } = await request(picture);
  const save = (changed: object) =>
    request(picture, { method: 'PATCH', body: JSON.stringify({ fields: changed }) });
  await save({ ...fields, data: { bytesValue: '' } });

  expect(runQueue).toThrow('A picture of a running campaign is missing or damaged.');
  expect(apps.emails).toEqual([]);
  await page.reload();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('a picture of this campaign is missing or damaged');
  await expect(alert).toContainText('the remaining customers keep waiting');
  await expect(facts.nth(0)).toHaveText('Sending');
  await expect(facts.nth(1)).toHaveText('2 waiting of 2');
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);

  // Nobody was forgotten, and the message goes away.
  await save(fields!);
  expect(runQueue()).toEqual({ sent: 2 });
  expectPictureInEmails();
  await page.reload();
  await expect(facts.nth(0)).toHaveText('Finished');
  await expect(alert).toHaveCount(0);
});

test('EC-030: AC-3, AC-4 a test that is asked for in the panel reaches only the owner, and the open preview shows "Sent"', async ({
  page,
}) => {
  const apps = new FakeAppsScript();
  apps.token = EMULATOR_TOKEN;
  apps.properties = { ...apps.properties, PROJECT_ID };
  apps.UrlFetchApp.fetch = fetchFromEmulator;
  const database = new FirestoreRest(apps, PROJECT_ID);
  const now = new Date();
  const template = `templates/${'a'.repeat(32)}`;
  const anaId = accountId('ana@example.com');
  // Not a part of her ID, which the test may hold.
  const linkCode = 'c0de'.repeat(8);
  const create = (path: string, data: Fields) => ({ path, updateTime: undefined, data });
  const saved = database.save([
    create(template, {
      ...{ name: 'Spring news', subject: 'News for {{firstName}}', heading: '' },
      ...{ text: 'Hi {{fullName}}', buttonLabel: '', buttonUrl: '', updatedAt: now },
      fallbacks: { firstName: 'there', lastName: '', fullName: 'there' },
    }),
    create('settings/business', {
      ...{ name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' },
    }),
    create(`senders/${accountId(apps.ownAddress)}`, {
      ...{ email: apps.ownAddress, lastRunAt: now, emailsLeft: 100 },
    }),
    choiceOf(apps),
    create(`customers/${anaId}`, {
      ...{ email: 'ana@example.com', firstName: 'Ana', lastName: 'Lopez' },
      ...{ firstNameLower: 'ana', lastNameLower: 'lopez', linkCode, createdAt: now },
    }),
  ]);
  expect(saved.status).toBe('saved');

  await page.goto(`/#/${template}`);
  await page.getByLabel('Email address').fill('owner@example.com');
  await page.getByRole('button', { name: 'Sign in for testing' }).click();
  const buffer = await draw(page, 'jpeg', 400, 300, 'noise');
  await page
    .getByLabel(/^New picture \(/)
    .setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer });
  await page.getByRole('textbox', { name: 'What the new picture shows' }).fill('Red roses');
  await page.getByRole('button', { name: 'Add picture', exact: true }).click();
  const pictures = page.getByRole('list', { name: 'Pictures', exact: true }).getByRole('img');
  await expect(pictures).toHaveCount(1, { timeout: 20_000 });
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(page.getByText('Shown for Ana Lopez ana@example.com')).toBeVisible();
  await page.getByRole('button', { name: 'Send me a test', exact: true }).click();
  const status = page.getByRole('region', { name: 'Test email' }).getByRole('status');
  await expect(status).toContainText('Waiting');

  const find = () =>
    database.find({ collection: 'testEmails', field: 'to', is: 'owner@example.com', limit: 9 });
  const [test] = find();
  const [picture] = database.read([`${test!.path}/pictures/1`]);
  const original = picture!.data['data'] as Uint8Array;
  expect(original.length).toBeGreaterThan(10_000);
  expect(JSON.stringify(test)).not.toContain(linkCode);
  // The test is still sent after the template was deleted.
  expect(database.save([], [template, `${template}/pictures/1`]).status).toBe('saved');

  const { runQueue } = loadWorker(buildJob(), servicesOf(apps));
  expect(runQueue()).toEqual({ sent: 1 });
  await expect(status).toContainText('Sent');
  await expect(status).toContainText('The test was sent to owner@example.com.');
  expect(runQueue()).toEqual({ sent: 0 });

  expect(apps.emails).toHaveLength(1);
  const [email] = apps.emails;
  expect(email).toMatchObject({
    ...{ to: 'owner@example.com', name: 'Shop', subject: '[Test] News for Ana' },
  });
  expect(email!.body).toContain('Hi Ana Lopez');
  expect(email!.htmlBody).toContain('Hi Ana Lopez');
  const links = /https:\/\/[^\s"]*unsubscribe[^\s"]*/g;
  const link = 'https://shop.example.com/unsubscribe#test';
  expect(email!.body.match(links)).toEqual([link]);
  expect(email!.htmlBody.match(links)).toEqual([link]);
  expect(JSON.stringify(email)).not.toContain(linkCode);
  expect(email!.htmlBody.match(/<img src="[^"]*"/g)).toEqual(['<img src="cid:picture1"']);
  expect(Object.keys(email!.inlineImages!)).toEqual(['picture1']);
  const bytes = Buffer.from(email!.inlineImages!['picture1']!.getBytes());
  expect(bytes.equals(Buffer.from(original))).toBe(true);

  // Its pictures are gone, and it counts toward the daily limit.
  expect(find().map(({ data }) => [data['status'], data['needsJob']])).toEqual([['sent', false]]);
  const [left, state] = database.read([`${test!.path}/pictures/1`, 'worker/state']);
  expect(left).toBeUndefined();
  expect(state!.data['sentAt']).toHaveLength(1);
});

test('EC-026: AC-7 the built job contains nothing that Apps Script does not have', () => {
  const code = buildJob();
  // `UrlFetchApp.fetch()` is allowed, and `fetch()` alone is not.
  const missing =
    /\b(?:Buffer|atob|btoa|async|await|Promise|setTimeout|setInterval|queueMicrotask|XMLHttpRequest|URL|URLSearchParams|TextEncoder|TextDecoder|crypto|require|process|window|localStorage)\b|(?<![.\w])fetch\b|firebase\/|@firebase/g;
  expect(code.match(missing)).toBeNull();
  expect(code).toMatch(/^function runQueue\(\) \{/m);
});
