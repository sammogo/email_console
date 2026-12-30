import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { loadWorker } from '../../harness/lib/worker-simulator.ts';
import { toRestFields } from '../../src/adapters/apps-script/firestore-values.ts';
import { FakeAppsScript } from '../../src/adapters/fakes/fake-apps-script.ts';
import type { Fields } from '../../src/modules/sending/job-database.ts';
import { EMULATOR_TOKEN, fetchFromEmulator } from '../rules/apps-script-emulator.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { expect, test } from './support/test.ts';

const DOCUMENTS = `http://${FIRESTORE.host}:${FIRESTORE.port}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const ADMIN = { Authorization: 'Bearer owner' };
const OWNER = 'owner@example.com';
const SHOP = 'shop@example.com';
const PAST = 'a'.repeat(32);
const RUNNING = 'b'.repeat(32);
const DRAFT = 'e'.repeat(32);
const MINUTE = 60_000;
const DIALOG =
  'Her name and address are also removed from past campaigns, usually within 10 minutes. This cannot be undone. Emails in your Gmail and backup files you already downloaded still contain them.';
/** Everything that can hold something of a customer, except the customers themselves. */
const COLLECTIONS = [
  ...['campaigns', ...[PAST, RUNNING, DRAFT].map((id) => `campaigns/${id}/recipients`)],
  ...['testEmails', 'erasures', 'worker', 'senders', 'suppressions', 'unsubscribeLinks'],
  ...['movedAddresses', 'unsubscribes'],
];

const idOf = (email: string) => createHash('sha256').update(email).digest('hex');
const emailOf = (name: string) => `${name.toLowerCase()}@example.com`;
/** Not a part of her ID. */
const codeOf = (name: string) => idOf(`code of ${name}`).slice(0, 32);

/** Writes a whole entry, past the security rules. */
const put = async (path: string, fields: Fields) => {
  const response = await fetch(`${DOCUMENTS}/${path}`, {
    method: 'PATCH',
    headers: { ...ADMIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: toRestFields(fields) }),
  });
  expect(response.status).toBe(200);
};
const read = async (path: string) => {
  const response = await fetch(`${DOCUMENTS}/${path}`, { headers: ADMIN });
  expect(response.status).toBe(200);
  return response.text();
};
/** The whole database without the customers, as one text. */
const readEverything = async () => {
  const all: string[] = [];
  for (const name of COLLECTIONS) all.push(await read(`${name}?pageSize=300`));
  return all.join('\n');
};

const connectAccount = (lastRunAt = new Date()) =>
  put(`senders/${idOf(SHOP)}`, { email: SHOP, lastRunAt, emailsLeft: 100 });
const putCustomer = async (name: string, lastName = 'Lopez') => {
  const id = idOf(emailOf(name));
  await put(`customers/${id}`, {
    ...{ email: emailOf(name), firstName: name, lastName, linkCode: codeOf(name) },
    ...{ firstNameLower: name.toLowerCase(), lastNameLower: lastName.toLowerCase() },
    createdAt: new Date(),
  });
  await put(`unsubscribeLinks/${codeOf(name)}`, { customerIds: [id] });
};
const TEMPLATE = {
  ...{ subject: 'Hello', heading: '', text: 'We have news.', buttonLabel: '', buttonUrl: '' },
  fallbacks: { firstName: 'there', lastName: '', fullName: 'there' },
};
const DETAILS = { name: 'Shop', address: '1 Main Street', email: SHOP, phone: '' };
const putCampaign = async (
  id: string,
  name: string,
  status: string,
  people: Record<string, string>,
) => {
  const statuses = Object.values(people);
  const count = (wanted: string) => statuses.filter((one) => one === wanted).length;
  await put(`campaigns/${id}`, {
    ...{ name, status, createdBy: OWNER, createdAt: new Date() },
    ...{ confirmedBy: OWNER, confirmedAt: new Date(), attemptId: 'c'.repeat(32) },
    template: { ...TEMPLATE, name: 'News', updatedAt: new Date() },
    ...{ details: DETAILS, pictureCount: 0 },
    counts: {
      ...{ total: statuses.length, sent: count('sent'), failed: count('failed') },
      ...{ uncertain: count('uncertain'), skipped: count('skipped') },
    },
  });
  for (const [person, one] of Object.entries(people)) {
    await put(`campaigns/${id}/recipients/${idOf(emailOf(person))}`, {
      ...{ email: emailOf(person), firstName: person, lastName: 'Lopez' },
      ...{ linkCode: codeOf(person), status: one, attempts: one === 'waiting' ? 0 : 1 },
      ...(one === 'failed' && { reason: 'refused-by-gmail' }),
    });
  }
};

/** Builds the job now. An old file is removed first, so a failed build cannot go unnoticed. */
const buildJob = () => {
  const built = 'dist/worker/Code.js';
  rmSync(built, { force: true });
  execFileSync(process.execPath, ['harness/bin/build-worker.ts']);
  const apps = new FakeAppsScript();
  apps.token = EMULATOR_TOKEN;
  apps.ownAddress = SHOP;
  apps.properties = { ...apps.properties, PROJECT_ID };
  apps.UrlFetchApp.fetch = fetchFromEmulator;
  const { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp } = apps;
  const { Session, Utilities } = apps;
  const services = { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp };
  const { runQueue } = loadWorker(readFileSync(built, 'utf8'), { ...services, Session, Utilities });
  return { sentTo: () => apps.emails.map(({ to }) => to), runQueue };
};

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Delete customer?' });
const numbers = (page: Page) =>
  page.getByRole('list', { name: 'Progress', exact: true }).locator(':scope > li');
const people = (page: Page, status: string) =>
  page.getByRole('list', { name: `Customers: ${status}` }).getByRole('listitem');
const notice = (page: Page) => page.getByText(/a customer you deleted may still be/);
const signIn = async (page: Page, address: string) => {
  await page.goto(`/#/${address}`);
  await page.getByLabel('Email address').fill(OWNER);
  await button(page, 'Sign in for testing').click();
};
const askToDelete = async (page: Page, name: string) => {
  await signIn(page, `customers/${idOf(emailOf(name))}/edit`);
  await button(page, 'Delete customer').click();
  await expect(dialog(page)).toContainText(DIALOG);
};
const confirmDelete = async (page: Page) => {
  await dialog(page).getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Customers');
};
const expectNoSidewaysScroll = async (page: Page) => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
};

test('EC-045: AC-8 a finished campaign shows "Deleted customer" and the same totals after the built job ran', async ({
  page,
}) => {
  await connectAccount();
  await put('settings/sender', { senderId: idOf(SHOP) });
  // Not "Ana", because the page of a campaign always names the example customer Ana Example.
  for (const name of ['Dora', 'Bea']) await putCustomer(name);
  await putCampaign(PAST, 'May sale', 'finished', { Dora: 'failed', Bea: 'failed', Cleo: 'sent' });
  await putCampaign(RUNNING, 'June sale', 'paused', { Dora: 'sent', Bea: 'waiting' });
  // A stopped attempt left her in this draft.
  await putCampaign(DRAFT, 'July sale', 'draft', { Dora: 'waiting' });
  await put('testEmails/one', {
    ...{ to: OWNER, template: TEMPLATE, details: DETAILS, customerId: idOf(emailOf('Dora')) },
    ...{ firstName: 'Dora', lastName: 'Lopez', pictureCount: 0, status: 'sent', attempts: 1 },
    ...{ needsJob: false, requestedAt: new Date() },
  });
  expect(await readEverything()).toContain('"Dora"');

  await askToDelete(page, 'Dora');
  await expect(dialog(page)).toContainText(
    'Dora will be deleted. If she unsubscribed, her address stays blocked.',
  );
  await dialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await read('erasures')).not.toContain('customerId');
  await button(page, 'Delete customer').click();
  await confirmDelete(page);
  const request = await read(`erasures/${codeOf('Dora')}`);
  expect(request).toContain(idOf(emailOf('Dora')));
  expect(request).not.toMatch(/"Dora"|Lopez|dora@example\.com/);

  const before = ['1 sent', '2 failed', '0 uncertain', '0 skipped', '0 remaining'];
  await page.goto(`/#/campaigns/${PAST}`);
  await expect(numbers(page)).toHaveText(before);
  const { sentTo, runQueue } = buildJob();
  expect(runQueue()).toEqual({ sent: 0 });
  expect(sentTo()).toEqual([]);

  await page.reload();
  await expect(numbers(page)).toHaveText(before);
  await page.getByText('2 failed', { exact: true }).click();
  await expect(people(page, 'failed')).toHaveCount(2);
  await expect(people(page, 'failed').filter({ hasText: 'Deleted customer' })).toHaveCount(1);
  await expect(people(page, 'failed').filter({ hasText: 'Bea Lopez' })).toHaveCount(1);
  // The email of the campaign is shown below the numbers, and names nobody who was deleted either.
  await expect(page.getByRole('region', { name: 'Email of this campaign' })).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText('Dora');
  await expect(page.getByRole('main')).not.toContainText('dora@example.com');

  // Whatever the screen shows, nothing in the database names her any more.
  const everything = await readEverything();
  expect(everything).toContain('"Bea"');
  expect(everything).not.toMatch(/"Dora"|dora@example\.com/);
});

test('EC-045: AC-8 somebody who was waiting gets no email, and an old link still unsubscribes her', async ({
  page,
}) => {
  await connectAccount();
  await put('settings/sender', { senderId: idOf(SHOP) });
  await put('worker/state', { sentAt: [] });
  for (const name of ['Ana', 'Bea']) await putCustomer(name);
  await putCampaign(RUNNING, 'June sale', 'running', { Ana: 'waiting', Bea: 'waiting' });
  await askToDelete(page, 'Ana');
  await confirmDelete(page);

  const { sentTo, runQueue } = buildJob();
  expect(runQueue()).toEqual({ sent: 1 });
  expect(sentTo()).toEqual([emailOf('Bea')]);
  await page.goto(`/#/campaigns/${RUNNING}`);
  await expect(numbers(page)).toHaveText([
    ...['1 sent', '0 failed', '0 uncertain', '1 skipped', '0 remaining'],
  ]);
  await page.getByText('1 skipped', { exact: true }).click();
  await expect(people(page, 'skipped')).toHaveText([
    'Deleted customerCustomer deleted before this email was sent.',
  ]);

  // She finds an old email.
  await page.goto(`/unsubscribe#${codeOf('Ana')}`);
  await button(page, 'Unsubscribe').click();
  await expect(page.getByRole('status')).toContainText('You are unsubscribed.');
  expect(runQueue()).toEqual({ sent: 0 });
  // The same address can be added again, and stays blocked.
  await page.goto('/#/customers');
  await page.getByLabel('First name (optional)').fill('Anna');
  await page.getByLabel('Email address').fill(emailOf('Ana'));
  await button(page, 'Add customer').click();
  await page
    .getByRole('list', { name: 'Customers' })
    .getByRole('link', { name: emailOf('Ana') })
    .click();
  await expect(page.getByRole('main')).toContainText('This address does not receive campaigns.');
});

test('EC-045: the Customers page says when no account can erase a deleted customer', async ({
  page,
}) => {
  await putCustomer('Ana');
  await signIn(page, 'customers');
  await expect(button(page, 'Add customer')).toBeVisible();
  // Nobody was deleted, so there is nothing to say. Long enough for a wrong text to arrive.
  await page.waitForTimeout(1500);
  await expect(notice(page)).toHaveCount(0);

  await page.goto(`/#/customers/${idOf(emailOf('Ana'))}/edit`);
  await button(page, 'Delete customer').click();
  await confirmDelete(page);
  await expect(notice(page)).toContainText('because no Gmail account is connected.');

  await connectAccount(new Date(Date.now() - 24 * 60 * MINUTE));
  await page.reload();
  await expect(notice(page)).toContainText('because no connected Gmail account is responding.');
  await expectNoSidewaysScroll(page);
  await notice(page).getByRole('link', { name: 'Sending account in Settings' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Settings');

  // One that responds is enough, also when it is not chosen.
  await connectAccount();
  await page.goto('/#/customers');
  await page.reload();
  await expect(button(page, 'Add customer')).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(notice(page)).toHaveCount(0);
});

test('EC-045: the question and the notice fit a phone of 320 pixels with text of 200%', async ({
  page,
}) => {
  await putCustomer('Ana', 'n'.repeat(100));
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page, `customers/${idOf(emailOf('Ana'))}/edit`);
  await expect(button(page, 'Delete customer')).toBeVisible();
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  await button(page, 'Delete customer').click();
  await expect(dialog(page)).toContainText(DIALOG);
  const overflow = await dialog(page).evaluate((one) => one.scrollWidth - one.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await confirmDelete(page);
  await expect(notice(page)).toBeVisible();
  await expectNoSidewaysScroll(page);
});
