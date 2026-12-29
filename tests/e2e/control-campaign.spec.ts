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
import { hold, SAVING } from './support/slow.ts';
import { expect, test } from './support/test.ts';

const DATABASE = `http://${FIRESTORE.host}:${FIRESTORE.port}`;
const DOCUMENTS = `${DATABASE}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const ADMIN = { Authorization: 'Bearer owner' };
const ID = 'a'.repeat(32);
const SHOP = 'shop@example.com';
const SECOND = 'second@example.com';
const LINK_CODE = 'd'.repeat(32);
const MINUTE = 60_000;
const PAUSED =
  'This campaign is paused. No other email is started until you press “Resume”. If an email was just being sent when you paused, that one can still arrive.';
const NOTHING_LEAVES = /nothing is (being )?sent|no emails? (is|are) being sent|nothing leaves/i;

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
/** Writes a whole entry, past the security rules. */
const put = async (path: string, fields: Fields) => {
  const response = await fetch(`${DOCUMENTS}/${path}`, {
    method: 'PATCH',
    headers: { ...ADMIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: toRestFields(fields) }),
  });
  expect(response.status).toBe(200);
};
/** Reads the database itself, so that a wrong screen cannot hide a wrong change. */
const stored = async (path = `campaigns/${ID}`) => {
  const response = await fetch(`${DOCUMENTS}/${path}`, { headers: ADMIN });
  expect(response.status).toBe(200);
  return ((await response.json()) as { fields: Record<string, unknown> }).fields;
};
const connectAccount = (email = SHOP) =>
  put(`senders/${sha256(email)}`, { email, lastRunAt: new Date(), emailsLeft: 100 });
const chooseAccount = (email = SHOP) => put('settings/sender', { senderId: sha256(email) });

const putCampaign = (counts: Fields, change: Fields = {}, id = ID) =>
  put(`campaigns/${id}`, {
    name: 'May sale',
    status: 'running',
    createdBy: 'owner@example.com',
    createdAt: new Date(),
    confirmedBy: 'owner@example.com',
    confirmedAt: new Date(),
    attemptId: 'c'.repeat(32),
    template: {
      ...{ name: 'News', subject: 'Hello', heading: '', text: 'We have news.' },
      ...{ buttonLabel: '', buttonUrl: '', updatedAt: new Date() },
      fallbacks: { firstName: 'there', lastName: '', fullName: 'there' },
    },
    details: { name: 'Shop', address: '1 Main Street', email: SHOP, phone: '' },
    counts: { sent: 0, failed: 0, uncertain: 0, skipped: 0, ...counts },
    pictureCount: 0,
    ...change,
  });
const putRecipient = async (name: string, change: Fields = {}) => {
  await put(`campaigns/${ID}/recipients/${name}`, {
    ...{ email: `${name}@example.com`, firstName: name, lastName: '', linkCode: LINK_CODE },
    ...{ status: 'waiting', attempts: 0, ...change },
  });
  await put(`customers/${name}`, { linkCode: LINK_CODE });
};

/** Builds the job now, for the copy in this account. */
const buildJob = (account = SHOP) => {
  const built = 'dist/worker/Code.js';
  rmSync(built, { force: true });
  execFileSync(process.execPath, ['harness/bin/build-worker.ts']);
  const apps = new FakeAppsScript();
  apps.token = EMULATOR_TOKEN;
  apps.ownAddress = account;
  apps.properties = { ...apps.properties, PROJECT_ID };
  apps.UrlFetchApp.fetch = fetchFromEmulator;
  const { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp } = apps;
  const { Session, Utilities } = apps;
  const services = { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp };
  const { runQueue } = loadWorker(readFileSync(built, 'utf8'), { ...services, Session, Utilities });
  return { sentTo: () => apps.emails.map(({ to }) => to), runQueue };
};

const main = (page: Page) => page.getByRole('main');
const facts = (page: Page) => page.locator('dl[aria-label="Campaign"] dd');
const alert = (page: Page) => main(page).getByRole('alert');
const controls = (page: Page) => page.getByRole('region', { name: 'Pause or cancel' });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Cancel this campaign?' });
const numbers = (page: Page) =>
  page.getByRole('list', { name: 'Progress', exact: true }).locator(':scope > li');
const signIn = async (page: Page, address: string) => {
  await page.goto(address);
  await page.getByLabel('Email address').fill('owner@example.com');
  await page.getByRole('button', { name: 'Sign in for testing' }).click();
};
const open = async (page: Page) => {
  await signIn(page, `/#/campaigns/${ID}`);
  await expect(page.getByRole('heading', { name: 'May sale' })).toBeVisible();
};
const expectStatus = async (page: Page, shown: string, buttons: string[]) => {
  await expect(facts(page).nth(0)).toHaveText(shown);
  await expect(main(page).getByRole('button')).toHaveText(buttons);
};
const expectNoSidewaysScroll = async (page: Page) => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
};

test.beforeEach(async () => {
  await connectAccount();
  await chooseAccount();
});

test('EC-032: AC-5 "Pause" shows "Paused", and then "Resume" shows "Sending"', async ({ page }) => {
  await putCampaign({ total: 10, sent: 4 });
  const before = await stored();
  await open(page);
  await expectStatus(page, 'Sending', ['Pause', 'Cancel']);
  await button(page, 'Pause').click();
  await expectStatus(page, 'Paused', ['Resume', 'Cancel']);
  await expect(controls(page)).toContainText(PAUSED);
  await expect(main(page)).not.toContainText(NOTHING_LEAVES);
  await expect(numbers(page).last()).toHaveText('6 remaining');
  expect(await stored()).toEqual({ ...before, status: { stringValue: 'paused' } });
  await page.reload();
  await expectStatus(page, 'Paused', ['Resume', 'Cancel']);
  await button(page, 'Resume').click();
  await expectStatus(page, 'Sending', ['Pause', 'Cancel']);
  await expect(controls(page)).not.toContainText('paused');
  expect(await stored()).toEqual(before);
});

test('EC-032: AC-6 "Cancel" says that 6 customers will not get it, and "Keep campaign" changes nothing', async ({
  page,
}) => {
  await putCampaign({ total: 10, sent: 4 });
  const before = await stored();
  await open(page);
  await button(page, 'Cancel').click();
  await expect(dialog(page)).toContainText('6 customers will not get this email.');
  await expect(dialog(page)).toContainText('This cannot be undone.');
  await expect(dialog(page)).toContainText('If an email is being sent right now');
  await expect(dialog(page)).not.toContainText(NOTHING_LEAVES);
  await button(page, 'Keep campaign').click();
  await expect(dialog(page)).toHaveCount(0);
  await expectStatus(page, 'Sending', ['Pause', 'Cancel']);
  expect(await stored()).toEqual(before);
});

test('EC-032: AC-6 the number follows the campaign while the question is open, and cancelling is final', async ({
  page,
}) => {
  await putCampaign({ total: 1410, sent: 4 });
  await open(page);
  await button(page, 'Cancel').click();
  await expect(dialog(page)).toContainText('1,406 customers will not get this email.');
  await putCampaign({ total: 1410, sent: 1408, failed: 1 });
  await expect(dialog(page)).toContainText('1 customer will not get this email.');
  const before = await stored();
  await button(page, 'Cancel campaign').click();
  await expect(dialog(page)).toHaveCount(0);
  await expectStatus(page, 'Cancelled', []);
  await expect(controls(page)).toContainText('was cancelled, which cannot be undone.');
  await expect(controls(page)).toContainText('1 customer will not get this email.');
  await expect(main(page)).not.toContainText(NOTHING_LEAVES);
  await expect(numbers(page).last()).toHaveText('1 cancelled');
  expect(await stored()).toEqual({ ...before, status: { stringValue: 'cancelled' } });
  await page.reload();
  await expectStatus(page, 'Cancelled', []);
});

test('EC-032: AC-1, AC-2 the built job sends nothing while it is paused, and everything once after that', async ({
  page,
}) => {
  await putCampaign({ total: 3, sent: 1 });
  // As the job saved it before EC-032, without the list of those who were started.
  await put('worker/state', { sentAt: [new Date(Date.now() - 20 * MINUTE)] });
  await putRecipient('ana', { status: 'sent', attempts: 1 });
  await putRecipient('bea');
  await putRecipient('cleo');
  await open(page);
  const { sentTo, runQueue } = buildJob();
  await button(page, 'Pause').click();
  await expectStatus(page, 'Paused', ['Resume', 'Cancel']);
  expect(runQueue()).toEqual({ sent: 0 });
  await button(page, 'Resume').click();
  await expectStatus(page, 'Sending', ['Pause', 'Cancel']);
  expect(runQueue()).toEqual({ sent: 2 });
  expect(sentTo()).toEqual(['bea@example.com', 'cleo@example.com']);
  await expectStatus(page, 'Finished', []);
  await expect(controls(page)).toHaveCount(0);
  await expect(main(page)).toContainText('All emails were sent.');
});

test('EC-032: AC-3 after "Cancel", the built job only closes whom a crash left behind, and the numbers follow', async ({
  page,
}) => {
  await putCampaign({ total: 3 });
  await putRecipient('ana', {
    ...{ status: 'sending', attempts: 1, senderId: sha256(SHOP) },
    sendingAt: new Date(Date.now() - 11 * MINUTE),
  });
  await putRecipient('bea');
  await putRecipient('cleo');
  const path = `campaigns/${ID}/recipients/ana`;
  await put('worker/state', {
    sentAt: [new Date(Date.now() - 5 * MINUTE)],
    started: [{ path, updateTime: '2026-01-05T09:00:00.123456Z' }],
  });
  await open(page);
  await button(page, 'Cancel').click();
  await button(page, 'Cancel campaign').click();
  await expectStatus(page, 'Cancelled', []);
  await expect(controls(page)).toContainText('3 customers will not get this email.');
  await expect(controls(page)).toContainText('the numbers then change');
  const { sentTo, runQueue } = buildJob();
  expect(runQueue()).toEqual({ sent: 0 });
  await expect(numbers(page)).toHaveText([
    ...['0 sent', '0 failed', '1 uncertain', '0 skipped', '2 cancelled'],
  ]);
  await expect(controls(page)).toContainText('2 customers will not get this email.');
  await expectStatus(page, 'Cancelled', []);
  expect(runQueue()).toEqual({ sent: 0 });
  expect(sentTo()).toEqual([]);
});

test('EC-032: another device cancels while "Pause" is on its way, and both show "Cancelled"', async ({
  page,
  context,
}) => {
  await putCampaign({ total: 10, sent: 4 });
  await open(page);
  const other = await context.newPage();
  await other.goto(`/#/campaigns/${ID}`);
  const address = other.getByLabel('Email address');
  await expect(address.or(button(other, 'Pause'))).toBeVisible();
  if (await address.isVisible()) await signIn(other, `/#/campaigns/${ID}`);
  await expectStatus(other, 'Sending', ['Pause', 'Cancel']);

  const saving = await hold(page, SAVING);
  await button(page, 'Pause').click();
  await saving.started();
  await button(other, 'Cancel').click();
  await button(other, 'Cancel campaign').click();
  await expectStatus(other, 'Cancelled', []);
  await saving.finish();
  await expectStatus(page, 'Cancelled', []);
  await expect(alert(page)).toHaveText(
    'The campaign was not paused, because it was cancelled, perhaps on another device.',
  );
  expect((await stored())['status']).toEqual({ stringValue: 'cancelled' });
});

test('EC-032: the last email is sent while she presses "Pause", and the page shows "Finished"', async ({
  page,
}) => {
  await putCampaign({ total: 10, sent: 9 });
  await open(page);
  const saving = await hold(page, SAVING);
  await button(page, 'Pause').click();
  await saving.started();
  await putCampaign({ total: 10, sent: 10 }, { status: 'finished' });
  await saving.finish();
  await expectStatus(page, 'Finished', []);
  await expect(alert(page)).toHaveText(
    'The campaign was not paused, because it is already finished.',
  );
  await expect(main(page)).toContainText('All emails were sent.');
  expect((await stored())['status']).toEqual({ stringValue: 'finished' });
});

test('EC-032: works with the keyboard alone, and the focus is never lost', async ({ page }) => {
  await putCampaign({ total: 10, sent: 4 });
  await open(page);
  const tabTo = async (name: string) => {
    await page.keyboard.press('Tab');
    await expect(button(page, name)).toBeFocused();
  };
  await expect(async () => {
    await page.keyboard.press('Tab');
    await expect(button(page, 'Pause')).toBeFocused({ timeout: 100 });
  }).toPass();
  await page.keyboard.press('Enter');
  await expectStatus(page, 'Paused', ['Resume', 'Cancel']);
  await expect(controls(page)).toBeFocused();
  await tabTo('Resume');
  await page.keyboard.press('Space');
  await expectStatus(page, 'Sending', ['Pause', 'Cancel']);
  await expect(controls(page)).toBeFocused();
  await tabTo('Pause');
  await tabTo('Cancel');
  await page.keyboard.press('Enter');
  // The harmless button has the focus.
  await expect(button(page, 'Keep campaign')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(button(page, 'Cancel')).toBeFocused();
  expect((await stored())['status']).toEqual({ stringValue: 'running' });
  await page.keyboard.press('Enter');
  await expect(button(page, 'Keep campaign')).toBeFocused();
  await tabTo('Cancel campaign');
  await page.keyboard.press('Enter');
  await expectStatus(page, 'Cancelled', []);
  await expect(controls(page)).toBeFocused();
});

test('EC-032: a double click pauses only, and never cancels', async ({ page }) => {
  await putCampaign({ total: 10, sent: 4 });
  await open(page);
  await button(page, 'Pause').dblclick();
  await expectStatus(page, 'Paused', ['Resume', 'Cancel']);
  await button(page, 'Cancel').dblclick();
  // Long enough for a wrong change to arrive.
  await page.waitForTimeout(1500);
  await expect(facts(page).nth(0)).toHaveText('Paused');
  expect((await stored())['status']).toEqual({ stringValue: 'paused' });
});

test('EC-032: the list shows paused and cancelled campaigns with their numbers', async ({
  page,
}) => {
  const at = (minutes: number) => ({ createdAt: new Date(Date.now() - minutes * MINUTE) });
  await putCampaign({ total: 10, sent: 4 }, { status: 'paused', ...at(1) });
  await putCampaign(
    { total: 1400, sent: 1200, uncertain: 1 },
    { name: 'June sale', status: 'cancelled', ...at(2) },
    'b'.repeat(32),
  );
  await signIn(page, '/#/campaigns');
  const rows = page.getByRole('list', { name: 'Campaigns' }).getByRole('listitem');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('May sale');
  await expect(rows.nth(0)).toContainText('Paused');
  await expect(rows.nth(0)).toContainText('6 waiting');
  await expect(rows.nth(1)).toContainText('June sale');
  await expect(rows.nth(1)).toContainText('Cancelled');
  await expect(rows.nth(1)).toContainText('1,200 sent of 1,400, 1 uncertain');
  await expect(rows.nth(1)).not.toContainText('waiting');
  await rows.nth(1).getByRole('link').click();
  await expectStatus(page, 'Cancelled', []);
  await expect(controls(page)).toContainText('199 customers will not get this email.');
});

test('EC-032: another account that is chosen during a pause sends the rest', async ({ page }) => {
  await connectAccount(SECOND);
  await putCampaign({ total: 2 }, { status: 'paused' });
  await putRecipient('ana');
  await putRecipient('bea');
  await signIn(page, '/#/settings');
  await button(page, `Choose ${SECOND}`).click();
  const question = page.getByRole('dialog', { name: 'Send from this account?' });
  await expect(question).toContainText(
    `2 emails belong to paused campaigns. If you resume them, these emails will also come from ${SECOND}.`,
  );
  await expect(question).not.toContainText('still waiting to be sent');
  await button(page, 'Send from this account').click();
  await expect(question).toHaveCount(0);

  const second = buildJob(SECOND);
  expect(second.runQueue()).toEqual({ sent: 0 });
  await page.goto(`/#/campaigns/${ID}`);
  await button(page, 'Resume').click();
  await expectStatus(page, 'Sending', ['Pause', 'Cancel']);
  const first = buildJob(SHOP);
  expect(first.runQueue()).toEqual({ sent: 0 });
  expect(second.runQueue()).toEqual({ sent: 2 });
  expect([first.sentTo(), second.sentTo()]).toEqual([[], ['ana@example.com', 'bea@example.com']]);
  await expectStatus(page, 'Finished', []);
});

test('EC-032: a lost connection changes nothing, and she can try again', async ({ page }) => {
  await putCampaign({ total: 10, sent: 4 });
  await open(page);
  const saving = await hold(page, SAVING);
  await button(page, 'Cancel').click();
  await button(page, 'Cancel campaign').click();
  await saving.started();
  saving.fail();
  await expect(dialog(page).getByRole('alert')).toContainText('Check your internet connection', {
    timeout: 90_000,
  });
  expect((await stored())['status']).toEqual({ stringValue: 'running' });
  await saving.repair();
  await button(page, 'Cancel campaign').click();
  await expectStatus(page, 'Cancelled', []);
});

test('EC-032: fits a phone of 320 pixels with text of 200%', async ({ page }) => {
  await putCampaign({ total: 1400, sent: 4 }, { name: `May sale ${'n'.repeat(90)}` });
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page, `/#/campaigns/${ID}`);
  await expect(button(page, 'Pause')).toBeVisible();
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  await button(page, 'Pause').click();
  await expectStatus(page, 'Paused', ['Resume', 'Cancel']);
  await expectNoSidewaysScroll(page);
  for (const name of ['Resume', 'Cancel']) {
    expect((await button(page, name).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await button(page, 'Cancel').click();
  await expect(dialog(page)).toContainText('1,396 customers will not get this email.');
  const overflow = await dialog(page).evaluate((one) => one.scrollWidth - one.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await button(page, 'Cancel campaign').click();
  await expectStatus(page, 'Cancelled', []);
  await expectNoSidewaysScroll(page);
});
