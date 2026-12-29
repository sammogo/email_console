import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { loadWorker } from '../../harness/lib/worker-simulator.ts';
import { FirestoreRest } from '../../src/adapters/apps-script/firestore-rest.ts';
import { FakeAppsScript } from '../../src/adapters/fakes/fake-apps-script.ts';
import type { Fields } from '../../src/modules/sending/job-database.ts';
import { EMULATOR_TOKEN, fetchFromEmulator } from '../rules/apps-script-emulator.ts';
import { PROJECT_ID } from '../support/emulators.ts';
import { expect, test } from './support/test.ts';

const BUILT = 'dist/worker/Code.js';

/** Builds the job now. An old file is removed first, so a failed build cannot go unnoticed. */
const buildJob = () => {
  rmSync(BUILT, { force: true });
  execFileSync(process.execPath, ['harness/bin/build-worker.ts']);
  return readFileSync(BUILT, 'utf8');
};

test('EC-026: AC-7 the built job ends without an error and sends nothing when the queue is empty', () => {
  const apps = new FakeAppsScript();
  apps.token = EMULATOR_TOKEN;
  apps.properties = { ...apps.properties, PROJECT_ID };
  const answers: { url: string; code: number; found: unknown[] }[] = [];
  apps.UrlFetchApp.fetch = (url, options) => {
    const response = fetchFromEmulator(url, options);
    const entries = JSON.parse(response.getContentText()) as { document?: unknown }[];
    const found = entries.filter(({ document }) => document);
    answers.push({ url, code: response.getResponseCode(), found });
    return response;
  };
  const { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp } = apps;
  const services = { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp };

  expect(loadWorker(buildJob(), services).runQueue()).toEqual({ sent: 0 });

  // The local Firestore really answered, and it found no campaign.
  expect(answers).toEqual([
    {
      url: `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents:runQuery`,
      code: 200,
      found: [],
    },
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
  const { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp } = apps;
  const now = new Date();
  const person = { firstName: 'Ana', lastName: '', linkCode: 'a'.repeat(32) };
  const waiting = { ...person, status: 'waiting', attempts: 0 };
  const campaign = `campaigns/${'d'.repeat(32)}`;
  const recipients = `${campaign}/recipients`;
  const create = (path: string, data: Fields) => ({ path, updateTime: undefined, data });
  const saved = new FirestoreRest(apps, PROJECT_ID).save([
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
  ]);
  expect(saved.status).toBe('saved');

  const services = { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp };
  expect(loadWorker(buildJob(), services).runQueue()).toEqual({ sent: 2 });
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
  const { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp } = apps;
  const now = new Date();
  const campaign = `campaigns/${'e'.repeat(32)}`;
  const create = (path: string, data: Fields) => ({ path, updateTime: undefined, data });
  const recipient = (name: string) =>
    create(`${campaign}/recipients/${name}`, {
      ...{ email: `${name}@example.com`, firstName: name, lastName: '' },
      ...{ linkCode: 'a'.repeat(32), status: 'waiting', attempts: 0 },
    });
  const saved = new FirestoreRest(apps, PROJECT_ID).save([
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
    ...['ana', 'bea', 'cleo'].map(recipient),
  ]);
  expect(saved.status).toBe('saved');

  await page.goto('/#/settings');
  await page.getByLabel('Email address').fill('owner@example.com');
  await page.getByRole('button', { name: 'Sign in for testing' }).click();
  const setting = page.getByRole('region', { name: 'Daily limit' });
  await setting.getByRole('textbox', { name: 'Emails per day', exact: true }).fill('2');
  await setting.getByRole('button', { name: 'Save limit', exact: true }).click();
  await expect(setting.getByRole('status')).toHaveText('The daily limit was saved.');

  const services = { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp };
  const { runQueue } = loadWorker(buildJob(), services);
  expect(runQueue()).toEqual({ sent: 2 });
  expect(runQueue()).toEqual({ sent: 0 });
  expect(apps.emails.map(({ to }) => to)).toEqual(['ana@example.com', 'bea@example.com']);

  await page.goto('/#/campaigns');
  const row = page.getByRole('list', { name: 'Campaigns' }).getByRole('listitem');
  await expect(row).toContainText('Sending');
  await expect(row).toContainText('1 waiting');
});

test('EC-026: AC-7 the built job contains nothing that Apps Script does not have', () => {
  const code = buildJob();
  // `UrlFetchApp.fetch()` is allowed, and `fetch()` alone is not.
  const missing =
    /\b(?:async|await|Promise|setTimeout|setInterval|queueMicrotask|XMLHttpRequest|URL|URLSearchParams|TextEncoder|TextDecoder|crypto|require|process|window|localStorage)\b|(?<![.\w])fetch\b|firebase\/|@firebase/g;
  expect(code.match(missing)).toBeNull();
  expect(code).toMatch(/^function runQueue\(\) \{/m);
});
