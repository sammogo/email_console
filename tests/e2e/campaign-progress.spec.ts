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
import { expectOnlyConnectionCheck } from './support/slow.ts';
import { expect, test } from './support/test.ts';

const DATABASE = `http://${FIRESTORE.host}:${FIRESTORE.port}`;
const DOCUMENTS = `${DATABASE}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const ADMIN = { Authorization: 'Bearer owner' };
const ID = 'a'.repeat(32);
const OTHER_ID = 'b'.repeat(32);
const ACCOUNT = 'shop@example.com';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const LONG = { timeout: 90_000 };

const LIMIT_REACHED =
  'The daily limit is reached, so no emails are being sent right now. Sending continues by itself within 24 hours.';
const LOST = 'The Email Console cannot be reached right now, so this page may be out of date.';
const MAY_HAVE_ARRIVED = 'It may have arrived, and it will not be sent again automatically.';
const NOT_SAVED = 'The reason was not saved, or this page does not know it.';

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
const remove = async (path: string) => {
  const response = await fetch(`${DOCUMENTS}/${path}`, { method: 'DELETE', headers: ADMIN });
  expect(response.status).toBe(200);
};

/** An account that ran this many milliseconds ago. */
const connectAccount = (age = 0) =>
  put(`senders/${sha256(ACCOUNT)}`, {
    ...{ email: ACCOUNT, lastRunAt: new Date(Date.now() - age), emailsLeft: 100 },
  });
const chooseAccount = () => put('settings/sender', { senderId: sha256(ACCOUNT) });

interface Numbers {
  total: number;
  sent?: number;
  failed?: number;
  uncertain?: number;
  skipped?: number;
}
const putCampaign = (counts: Numbers, change: Fields = {}, id = ID) =>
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
    details: { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' },
    counts: { sent: 0, failed: 0, uncertain: 0, skipped: 0, ...counts },
    pictureCount: 0,
    ...change,
  });
const putRecipient = (name: string, status: string, reason?: string, firstName = name) =>
  put(`campaigns/${ID}/recipients/${name}`, {
    ...{ email: `${name}@example.com`, firstName, lastName: 'Example' },
    ...{ linkCode: 'd'.repeat(32), status, attempts: 0 },
    ...(reason !== undefined && { reason }),
  });
/** Somebody who can still get the email. */
const putWaiting = async (name: string) => {
  await putRecipient(name, 'waiting');
  await put(`customers/${name}`, { linkCode: 'd'.repeat(32) });
};

/** Builds the job now. An old file is removed first, so a failed build cannot go unnoticed. */
const buildJob = () => {
  const built = 'dist/worker/Code.js';
  rmSync(built, { force: true });
  execFileSync(process.execPath, ['harness/bin/build-worker.ts']);
  const apps = new FakeAppsScript();
  apps.token = EMULATOR_TOKEN;
  apps.ownAddress = ACCOUNT;
  apps.properties = { ...apps.properties, PROJECT_ID };
  apps.UrlFetchApp.fetch = fetchFromEmulator;
  const { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp } = apps;
  const { Session, Utilities } = apps;
  const services = { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp };
  const { runQueue } = loadWorker(readFileSync(built, 'utf8'), { ...services, Session, Utilities });
  return { apps, runQueue };
};

const main = (page: Page) => page.getByRole('main');
const numbers = (page: Page) =>
  page.getByRole('list', { name: 'Progress', exact: true }).locator(':scope > li');
const summary = (page: Page, text: string) => page.locator('summary', { hasText: text });
const customers = (page: Page, status: string) =>
  page.getByRole('list', { name: `Customers: ${status}`, exact: true }).getByRole('listitem');
const facts = (page: Page) => page.locator('dl[aria-label="Campaign"] dd');
const alert = (page: Page) => main(page).getByRole('alert');
const signIn = async (page: Page, address: string) => {
  await page.goto(address);
  await page.getByLabel('Email address').fill('owner@example.com');
  await page.getByRole('button', { name: 'Sign in for testing' }).click();
};
const open = async (page: Page) => {
  await signIn(page, `/#/campaigns/${ID}`);
  await expect(page.getByRole('heading', { name: 'May sale' })).toBeVisible();
};
const expectNumbers = (page: Page, ...texts: string[]) => expect(numbers(page)).toHaveText(texts);
/** A reload would remove the mark. */
const mark = (page: Page) => page.evaluate(() => document.body.setAttribute('data-mark', 'yes'));
const expectNotReloaded = (page: Page) =>
  expect(page.locator('body')).toHaveAttribute('data-mark', 'yes');
const expectNoSidewaysScroll = async (page: Page) => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
};
const longDate = (time: number) =>
  new Date(time).toLocaleDateString('en-US', { dateStyle: 'full' });

test('EC-031: AC-1 shows 4 sent, 1 failed, 1 uncertain, 1 skipped and 3 remaining', async ({
  page,
}) => {
  await connectAccount();
  await chooseAccount();
  await putCampaign({ total: 10, sent: 4, failed: 1, uncertain: 1, skipped: 1 });
  await signIn(page, '/#/campaigns');
  await page.getByRole('list', { name: 'Campaigns' }).getByRole('link').click();
  await expectNumbers(page, '4 sent', '1 failed', '1 uncertain', '1 skipped', '3 remaining');
  await expect(facts(page).nth(0)).toHaveText('Sending');
  await expect(alert(page)).toHaveCount(0);
  await expect(main(page)).not.toContainText(/daily limit|All emails were sent/);
});

test('EC-031: AC-2 the numbers change without a reload, until the campaign is finished', async ({
  page,
}) => {
  await connectAccount();
  await chooseAccount();
  await putCampaign({ total: 10, sent: 4 });
  await open(page);
  await expectNumbers(page, '4 sent', '0 failed', '0 uncertain', '0 skipped', '6 remaining');
  await mark(page);
  await putCampaign({ total: 10, sent: 5, failed: 1 });
  await expectNumbers(page, '5 sent', '1 failed', '0 uncertain', '0 skipped', '4 remaining');
  await putCampaign({ total: 10, sent: 9, failed: 1 }, { status: 'finished' });
  await expectNumbers(page, '9 sent', '1 failed', '0 uncertain', '0 skipped', '0 remaining');
  await expect(facts(page).nth(0)).toHaveText('Finished');
  await expect(main(page)).toContainText('Finished, but not every email was certainly sent.');
  await expectNotReloaded(page);
});

test('EC-031: AC-2 the numbers change without a reload when the built job sends an email', async ({
  page,
}) => {
  await chooseAccount();
  await putCampaign({ total: 2 });
  await putWaiting('ana');
  // No email can be built for this address.
  await putRecipient('bea', 'waiting');
  await put(`campaigns/${ID}/recipients/bea`, {
    ...{ email: 'bea', firstName: 'Bea', lastName: '' },
    ...{ linkCode: 'd'.repeat(32), status: 'waiting', attempts: 0 },
  });
  await open(page);
  await expectNumbers(page, '0 sent', '0 failed', '0 uncertain', '0 skipped', '2 remaining');
  // The account did not report itself yet.
  await expect(alert(page)).toContainText('The chosen sending account is not connected');
  await mark(page);
  const { apps, runQueue } = buildJob();
  expect(runQueue()).toEqual({ sent: 1 });
  expect(apps.emails.map(({ to }) => to)).toEqual(['ana@example.com']);
  await expectNumbers(page, '1 sent', '1 failed', '0 uncertain', '0 skipped', '0 remaining');
  await expect(alert(page)).toHaveCount(0);
  await expectNotReloaded(page);
  await summary(page, '1 failed').click();
  await expect(customers(page, 'failed')).toHaveText([/The email could not be made/]);
});

test('EC-031: AC-3 and AC-4 the numbers open the customers with their reasons', async ({
  page,
}) => {
  await connectAccount();
  await chooseAccount();
  await putCampaign({ total: 20, sent: 4, failed: 3, uncertain: 2, skipped: 5 });
  const saved = [
    ['f1', 'failed', 'cannot-be-built'],
    ['f2', 'failed', 'refused-by-gmail'],
    ['f3', 'failed', 'tried-3-times'],
    ['u1', 'uncertain', 'run-stopped'],
    ['u2', 'uncertain', 'unknown-answer'],
    ['s1', 'skipped', 'unsubscribed'],
    ['s2', 'skipped', 'bounced'],
    ['s3', 'skipped', 'customer-gone'],
    // Before EC-028, no reason was saved.
    ['s4', 'skipped', undefined],
    ['s5', 'skipped', 'made-up-code'],
    ['w1', 'waiting', undefined],
  ] as const;
  for (const [name, status, reason] of saved) await putRecipient(name, status, reason);
  await open(page);
  await expect(main(page)).not.toContainText('@example.com:');

  await summary(page, '3 failed').click();
  await expect(customers(page, 'failed')).toHaveText([
    /^f1 Example.*f1@example\.com.*could not be made/,
    /^f2 Example.*f2@example\.com.*Gmail refused the email/,
    /^f3 Example.*f3@example\.com.*temporary problem each of the 3 times/,
  ]);
  await expect(main(page)).toContainText('These customers did not get the email.');

  await summary(page, '5 skipped').click();
  await expect(customers(page, 'skipped')).toHaveText([
    /s1@example\.com.*Unsubscribed before this email was sent\./,
    /s2@example\.com.*marked as bounced/,
    /s3@example\.com.*Deleted from your customers/,
    new RegExp(`s4@example\\.com.*${NOT_SAVED}`),
    new RegExp(`s5@example\\.com.*${NOT_SAVED}`),
  ]);

  await expect(main(page)).not.toContainText(MAY_HAVE_ARRIVED);
  await summary(page, '2 uncertain').click();
  await expect(main(page)).toContainText(MAY_HAVE_ARRIVED);
  await expect(customers(page, 'uncertain')).toHaveText([
    /u1@example\.com.*Sending was interrupted/,
    /u2@example\.com.*Gmail did not clearly say/,
  ]);
  // No code is shown, and nobody who is still waiting.
  await expect(main(page)).not.toContainText(
    /cannot-be|refused-by|tried-3|run-stopped|unknown-answer|customer-gone|made-up|w1@/,
  );
});

test('EC-031: AC-3 more than 50 customers come in pages, also with the keyboard', async ({
  page,
}) => {
  await connectAccount();
  await chooseAccount();
  await putCampaign({ total: 80, failed: 53 });
  const names = Array.from({ length: 53 }, (_, index) => `c${100 + index}`);
  await Promise.all(names.map((name) => putRecipient(name, 'failed', 'refused-by-gmail')));
  await open(page);
  const failed = summary(page, '53 failed');
  // The Tab key reaches it.
  await expect(async () => {
    await page.keyboard.press('Tab');
    await expect(failed).toBeFocused({ timeout: 100 });
  }).toPass();
  await page.keyboard.press('Enter');
  await expect(customers(page, 'failed')).toHaveCount(50);
  await expect(failed).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Show more', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(customers(page, 'failed')).toHaveCount(53);
  await expect(customers(page, 'failed')).toContainText(names.map((name) => `${name}@example.com`));
  await expect(page.getByRole('button', { name: 'Show more', exact: true })).toHaveCount(0);
  await failed.press('Space');
  await expect(customers(page, 'failed')).toHaveCount(0);
});

test('EC-031: an open list says when its number changed, and is updated on request', async ({
  page,
}) => {
  await connectAccount();
  await chooseAccount();
  await putCampaign({ total: 10, failed: 1 });
  await putRecipient('ana', 'failed', 'refused-by-gmail');
  await open(page);
  await summary(page, '1 failed').click();
  await expect(customers(page, 'failed')).toHaveCount(1);
  await putRecipient('bea', 'failed', 'tried-3-times');
  await putCampaign({ total: 10, failed: 2 });
  await expect(main(page)).toContainText('The number has changed since this list was read.');
  await expect(customers(page, 'failed')).toHaveCount(1);
  await page.getByRole('button', { name: 'Update the list', exact: true }).click();
  await expect(customers(page, 'failed')).toHaveCount(2);
});

test('EC-031: warns without a chosen account and with a silent one, until it runs again', async ({
  page,
}) => {
  await connectAccount(61 * MINUTE);
  await putCampaign({ total: 10, sent: 4 });
  await open(page);
  await expect(alert(page)).toContainText('Sending has stopped. No sending account is chosen');
  await expect(alert(page)).toContainText('Choose the account that sends your emails');
  await chooseAccount();
  await expect(alert(page)).toContainText(
    'Sending has stopped. The chosen sending account is not responding',
  );
  await expect(alert(page)).toContainText('look again in an hour');
  await connectAccount();
  await expect(alert(page)).toHaveCount(0);
  await connectAccount(61 * MINUTE);
  await alert(page).getByRole('link').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Settings');
});

test('EC-031: the built job reaches the daily limit, and the page says when it continues', async ({
  page,
}) => {
  await chooseAccount();
  await put('settings/sending', { dailyLimit: 2 });
  await putCampaign({ total: 5 });
  for (const name of ['ana', 'bea', 'cleo', 'dora', 'emma']) await putWaiting(name);
  await open(page);
  await mark(page);
  const before = Date.now();
  expect(buildJob().runQueue()).toEqual({ sent: 2 });
  await expect(main(page)).toContainText(LIMIT_REACHED);
  await expectNumbers(page, '2 sent', '0 failed', '0 uncertain', '0 skipped', '3 remaining');
  // 3 emails with 2 a day, from tomorrow on, need 2 days.
  const finish = `Expected finish: ${longDate(before + 2 * DAY)}.`;
  await expect(main(page)).toContainText(finish);
  await expect(main(page)).toContainText('at most 2 emails per day');
  await expect(alert(page)).toHaveCount(0);
  await expectNotReloaded(page);

  // Another campaign that was confirmed later waits for this one.
  await putCampaign({ total: 1 }, { name: 'June sale' }, OTHER_ID);
  await page.goto(`/#/campaigns/${OTHER_ID}`);
  await expect(main(page)).toContainText('June sale');
  await expect(main(page)).toContainText('It includes 3 emails of other campaigns');
  await expect(main(page)).toContainText(finish);
});

test('EC-031: does not say that nothing is being sent while the job sends after a higher limit', async ({
  page,
}) => {
  await chooseAccount();
  await put('settings/sending', { dailyLimit: 1 });
  await putCampaign({ total: 5 });
  for (const name of ['ana', 'bea', 'cleo', 'dora', 'emma']) await putWaiting(name);
  await open(page);
  const { apps, runQueue } = buildJob();
  expect(runQueue()).toEqual({ sent: 1 });
  await expect(main(page)).toContainText(LIMIT_REACHED);

  await put('settings/sending', { dailyLimit: 100 });
  // Google stops this run while it hands over its third email. So the database stays exactly as it
  // is in the middle of a run, and the page shows what the owner sees at that moment.
  const { sendEmail } = apps.MailApp;
  let started = 0;
  apps.MailApp.sendEmail = (options) => {
    started += 1;
    if (started === 3) {
      apps.UrlFetchApp.fetch = () => {
        throw new Error('This run was stopped.');
      };
    }
    sendEmail(options);
  };
  expect(runQueue).toThrow();
  await expectNumbers(page, '3 sent', '0 failed', '0 uncertain', '0 skipped', '2 remaining');
  await expect(main(page)).not.toContainText('no emails are being sent right now');
});

for (const [cause, dailyLimit] of [
  ['the daily limit, which is then raised', 1],
  ["Gmail's own limit", 100],
] as const) {
  test(`EC-031: after ${cause}, a test email that leaves ends the claim that nothing is sent`, async ({
    page,
    context,
  }) => {
    const template = `templates/${'e'.repeat(32)}`;
    await chooseAccount();
    await put('settings/sending', { dailyLimit });
    await put('settings/business', {
      ...{ name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' },
    });
    await put(template, {
      ...{ name: 'Spring news', subject: 'News', heading: '', text: 'We have more news.' },
      ...{ buttonLabel: '', buttonUrl: '', updatedAt: new Date() },
      fallbacks: { firstName: 'there', lastName: '', fullName: 'there' },
    });
    await putCampaign({ total: 5 });
    for (const name of ['ana', 'bea', 'cleo', 'dora', 'emma']) await putWaiting(name);
    await open(page);
    const { apps, runQueue } = buildJob();
    const { sendEmail } = apps.MailApp;
    const { fetch: fetchReally } = apps.UrlFetchApp;
    let started = 0;
    apps.MailApp.sendEmail = (options) => {
      started += 1;
      if (started > 1) throw new Error('Service invoked too many times for one day: email.');
      sendEmail(options);
    };
    // The first email leaves, and then one of the two limits stops the run.
    expect(runQueue()).toEqual({ sent: 1 });
    await expect(main(page)).toContainText(LIMIT_REACHED);
    await expectNumbers(page, '1 sent', '0 failed', '0 uncertain', '0 skipped', '4 remaining');

    // The campaign stays open while she asks for a test in another tab.
    await put('settings/sending', { dailyLimit: 100 });
    const other = await context.newPage();
    await other.goto(`/#/${template}`);
    const address = other.getByLabel('Email address');
    const preview = other.getByRole('button', { name: 'Preview', exact: true });
    await expect(address.or(preview)).toBeVisible();
    if (await address.isVisible()) await signIn(other, `/#/${template}`);
    await preview.click();
    await other.getByRole('button', { name: 'Send me a test', exact: true }).click();
    const status = other.getByRole('region', { name: 'Test email' }).getByRole('status');
    await expect(status).toContainText('It arrives in about 10 minutes.');

    // Google stops the run right after the test left, so nothing else is saved.
    apps.MailApp.sendEmail = (options) => {
      sendEmail(options);
      apps.UrlFetchApp.fetch = () => {
        throw new Error('This run was stopped.');
      };
    };
    expect(runQueue).toThrow();
    const sentTo = () => apps.emails.map(({ to }) => to);
    expect(sentTo().slice(1)).toEqual(['owner@example.com']);
    await expect(main(page)).not.toContainText('no emails are being sent right now');
    await expectNumbers(page, '1 sent', '0 failed', '0 uncertain', '0 skipped', '4 remaining');
    // The report itself is gone, so no other page can show it either.
    const response = await fetch(`${DOCUMENTS}/senders/${sha256(ACCOUNT)}`, { headers: ADMIN });
    const { fields } = (await response.json()) as { fields: Record<string, unknown> };
    expect(fields['limitReached']).toEqual({ nullValue: null });

    // The next run finishes the campaign, and does not send the test again.
    apps.UrlFetchApp.fetch = fetchReally;
    apps.MailApp.sendEmail = sendEmail;
    expect(runQueue()).toEqual({ sent: 4 });
    expect(sentTo().filter((to) => to === 'owner@example.com')).toHaveLength(1);
    expect(new Set(sentTo()).size).toBe(6);
    await expect(main(page)).toContainText('All emails were sent.');
  });
}

test('EC-031: a finished campaign with uncertain emails or 0 sent is no complete success', async ({
  page,
}) => {
  const finished = { status: 'finished' };
  await putCampaign({ total: 10, sent: 9, uncertain: 1 }, finished);
  await open(page);
  await expect(main(page)).toContainText('Finished, but not every email was certainly sent.');
  await expect(main(page)).not.toContainText('All emails were sent');
  await putCampaign({ total: 10, failed: 4, skipped: 6 }, finished);
  await expect(main(page)).toContainText('Finished, but no email was sent.');
  await expectNumbers(page, '0 sent', '4 failed', '0 uncertain', '6 skipped', '0 remaining');
  await putCampaign({ total: 10, uncertain: 1, skipped: 9 }, finished);
  await expect(main(page)).toContainText('it is not certain that any email was sent');
  await expect(main(page)).not.toContainText('no email was sent');
  await putCampaign({ total: 10, sent: 10 }, finished);
  await expect(main(page)).toContainText('All emails were sent.');
  // Which account is chosen no longer matters.
  await expect(alert(page)).toHaveCount(0);

  await putCampaign({ total: 1400, sent: 1398, uncertain: 2 }, finished);
  await page.goto('/#/campaigns');
  const row = page.getByRole('list', { name: 'Campaigns' }).getByRole('listitem');
  await expect(row).toContainText('1,398 sent of 1,400');
});

test('EC-031: a lost connection is shown, and the numbers are right when it is back', async ({
  page,
  context,
  outsideRequests,
}) => {
  test.setTimeout(240_000);
  await connectAccount();
  await chooseAccount();
  await putCampaign({ total: 10, sent: 4 });
  await open(page);
  await expectNumbers(page, '4 sent', '0 failed', '0 uncertain', '0 skipped', '6 remaining');
  await mark(page);
  await context.setOffline(true);
  await page.route(`${DATABASE}/**`, (route) => route.abort('internetdisconnected'));
  await expect(main(page)).toContainText(LOST, LONG);
  await expect(numbers(page).first()).toHaveText('4 sent');
  await expect(alert(page)).toHaveCount(0);
  await putCampaign({ total: 10, sent: 7 });
  await page.unroute(`${DATABASE}/**`);
  await context.setOffline(false);
  await expect(numbers(page).first()).toHaveText('7 sent', LONG);
  await expect(main(page)).not.toContainText(LOST);
  await expect(alert(page)).toHaveCount(0);
  await expectNotReloaded(page);
  expectOnlyConnectionCheck(outsideRequests);
});

test('EC-031: a page that is opened without a connection claims nothing, and can try again', async ({
  page,
  outsideRequests,
}) => {
  test.setTimeout(240_000);
  await connectAccount();
  await chooseAccount();
  await putCampaign({ total: 10, sent: 4 });
  await signIn(page, '/#/campaigns');
  const link = page.getByRole('list', { name: 'Campaigns' }).getByRole('link');
  await expect(link).toBeVisible();
  await page.route(`${DATABASE}/**`, (route) => route.abort('internetdisconnected'));
  await link.click();
  await expect(alert(page)).toContainText('Check your internet connection', LONG);
  await expect(main(page)).not.toContainText(/does not exist|sent|remaining/);
  await page.unroute(`${DATABASE}/**`);
  await expect(async () => {
    const again = page.getByRole('button', { name: 'Try again', exact: true });
    if (await again.isVisible()) await again.click();
    await expect(numbers(page).first()).toHaveText('4 sent', { timeout: 10_000 });
  }).toPass(LONG);
  await expect(alert(page)).toHaveCount(0, LONG);
  expectOnlyConnectionCheck(outsideRequests);
});

test('EC-031: another campaign replaces the first one, and a deleted one is noticed', async ({
  page,
}) => {
  await connectAccount();
  await chooseAccount();
  await putCampaign({ total: 10, sent: 4 });
  await putCampaign({ total: 20, sent: 11 }, { name: 'June sale' }, OTHER_ID);
  await open(page);
  await expect(numbers(page).first()).toHaveText('4 sent');
  await page.goto(`/#/campaigns/${OTHER_ID}`);
  await expect(page.getByRole('heading', { name: 'June sale' })).toBeVisible();
  await expect(numbers(page).first()).toHaveText('11 sent');
  await putCampaign({ total: 10, sent: 5 });
  await putCampaign({ total: 20, sent: 12 }, { name: 'June sale' }, OTHER_ID);
  await expect(numbers(page).first()).toHaveText('12 sent');
  await expect(page.getByRole('heading', { name: 'May sale' })).toHaveCount(0);

  await putCampaign({ total: 20 }, { counts: { total: 'many' } }, OTHER_ID);
  await expect(alert(page)).toContainText('The saved numbers of this campaign are damaged');
  await remove(`campaigns/${OTHER_ID}`);
  await expect(alert(page)).toContainText('The status of this campaign has changed');
  await expect(numbers(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Check again', exact: true }).click();
  await expect(main(page)).toContainText('does not exist');
});

test('EC-031: fits a phone of 320 pixels with text of 200%, and shows HTML as text', async ({
  page,
}) => {
  const long = `${'w'.repeat(200)}`;
  await put(`senders/${sha256(ACCOUNT)}`, {
    ...{ email: ACCOUNT, lastRunAt: new Date(), emailsLeft: 0 },
    limitReached: {
      until: new Date(Date.now() + DAY),
      queue: [
        { campaignId: OTHER_ID, emails: 1200 },
        { campaignId: ID, emails: 1100 },
      ],
    },
  });
  await chooseAccount();
  await putCampaign(
    { total: 1400, sent: 297, failed: 1, uncertain: 1, skipped: 1 },
    { name: `May sale ${'n'.repeat(90)}` },
  );
  await putRecipient(long, 'failed', 'cannot-be-built', '<b>Zoé</b>');
  await putRecipient('ana', 'uncertain', 'run-stopped');
  await putRecipient('bea', 'skipped');
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page, `/#/campaigns/${ID}`);
  await expect(numbers(page)).toHaveCount(5);
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  await expect(main(page)).toContainText('It includes 1,200 emails of other campaigns');
  await expectNoSidewaysScroll(page);
  for (const status of ['failed', 'uncertain', 'skipped']) {
    await summary(page, `1 ${status}`).click();
    await expect(customers(page, status)).toHaveCount(1);
  }
  await expect(customers(page, 'failed')).toContainText('<b>Zoé</b>');
  await expect(main(page).locator('b')).toHaveCount(0);
  await expectNoSidewaysScroll(page);
  const heights = await page
    .locator('summary')
    .evaluateAll((all) => all.map((one) => one.getBoundingClientRect().height));
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
});
