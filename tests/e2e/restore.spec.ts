import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readFileSync, rmSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { loadWorker } from '../../harness/lib/worker-simulator.ts';
import { toRestFields } from '../../src/adapters/apps-script/firestore-values.ts';
import { FakeAppsScript } from '../../src/adapters/fakes/fake-apps-script.ts';
import type { BackupFile } from '../../src/modules/backup/backup.ts';
import type { Fields } from '../../src/modules/sending/job-database.ts';
import { EMULATOR_TOKEN, fetchFromEmulator } from '../rules/apps-script-emulator.ts';
import { FIRESTORE, PROJECT_ID, resetEmulators } from '../support/emulators.ts';
import { hold, SAVING } from './support/slow.ts';
import { expect, test } from './support/test.ts';

const DATABASE = `http://${FIRESTORE.host}:${FIRESTORE.port}`;
const DOCUMENTS = `${DATABASE}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const ADMIN = { Authorization: 'Bearer owner' };
const OWNER = 'owner@example.com';
const SHOP = 'shop@example.com';
const DATE = new Date('2026-05-04T10:20:30.123Z');
const MAY = 'a'.repeat(32);
const DETAILS = { name: 'Sunny Shop', address: '1 Main Street', email: '', phone: '555' };
const RESTORED = 'The backup was restored.';
const NOTHING = 'Everything in this backup is already here. There is nothing to restore.';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const idOf = (name: string) => sha256(`${name}@example.com`);
const codeOf = (name: string) => sha256(`code of ${name}`).slice(0, 32);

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
/** Reads the database itself, so that a wrong screen cannot hide a wrong change. */
const stored = async (collection: string): Promise<Record<string, unknown>> => {
  const response = await fetch(`${DOCUMENTS}/${collection}?pageSize=300`, { headers: ADMIN });
  expect(response.status).toBe(200);
  const { documents = [] } = (await response.json()) as {
    documents?: { name: string; fields?: unknown }[];
  };
  const byId = documents.map(({ name, fields }) => [name.split('/').at(-1)!, fields] as const);
  return Object.fromEntries<unknown>(byId);
};
const SAME = ['customers', 'groups', 'templates', 'settings', 'suppressions', 'unsubscribeLinks'];
const everything = async () =>
  Object.fromEntries(
    await Promise.all(SAME.map(async (name) => [name, await stored(name)] as const)),
  ) as Record<string, Record<string, unknown>>;

const putCustomer = async (name: string, change: Fields = {}) => {
  await put(`customers/${idOf(name)}`, {
    ...{ email: `${name}@example.com`, firstName: name, lastName: '', createdAt: DATE },
    ...{ firstNameLower: name.toLowerCase(), lastNameLower: '', linkCode: codeOf(name) },
    ...change,
  });
  await put(`unsubscribeLinks/${codeOf(name)}`, { customerIds: [idOf(name)] });
};
const template = {
  ...{
    name: 'Spring <b>news</b>',
    subject: 'Hello {{firstName}}',
    heading: 'Été',
    text: 'A\nB 🌷',
  },
  ...{ buttonLabel: 'Shop', buttonUrl: 'https://example.com/?a=1&b=2', updatedAt: DATE },
  fallbacks: { firstName: 'there', lastName: '', fullName: 'there' },
};
const fill = async () => {
  await putCustomer('ana', {
    ...{ firstName: 'Ana', lastName: 'Ñandú "Nani"', lastNameLower: 'ñandú "nani"' },
    ...{ groupIds: ['loyal'], neutralGreeting: true },
  });
  await putCustomer('zoe', { firstName: 'Zoë', firstNameLower: 'zoë' });
  await put('groups/loyal', { name: 'Loyal' });
  await put('templates/spring', template);
  await put('settings/business', DETAILS);
  await put('settings/sending', { dailyLimit: 170 });
  await put(`suppressions/${idOf('zoe')}`, { unsubscribedAt: DATE, unsubscribedVia: 'owner' });
};
/** A campaign that was being sent when the backup was made. */
const putCampaign = async () => {
  await put(`campaigns/${MAY}`, {
    ...{ name: 'May sale', status: 'running', templateId: 'spring', createdBy: OWNER },
    ...{ createdAt: DATE, confirmedAt: DATE, confirmedBy: OWNER, attemptId: 'c'.repeat(32) },
    audience: {
      ...{ everyone: true, groupIds: [], customerIds: [], linkCodes: [] },
      excludedGroupIds: [],
    },
    ...{ template, details: DETAILS, pictureCount: 0 },
    counts: { total: 3, sent: 1, failed: 0, uncertain: 0, skipped: 0 },
  });
  for (const [name, status] of Object.entries({ ana: 'waiting', zoe: 'sent', cleo: 'waiting' })) {
    await put(`campaigns/${MAY}/recipients/${idOf(name)}`, {
      ...{ email: `${name}@example.com`, firstName: name, lastName: '', linkCode: codeOf(name) },
      ...{ status, attempts: 0, attemptId: 'c'.repeat(32) },
    });
  }
};

const section = (page: Page) => page.getByRole('region', { name: 'Restore from backup' });
const input = (page: Page) => section(page).getByLabel('Backup file');
const changes = (page: Page) => section(page).getByRole('region', { name: 'What will change' });
const restoreButton = (page: Page) =>
  section(page).getByRole('button', { name: 'Restore this backup', exact: true });
const signIn = async (page: Page, address = '/#/settings') => {
  await page.goto(address);
  await page.getByLabel('Email address').fill(OWNER);
  await page.getByRole('button', { name: 'Sign in for testing' }).click();
  await expect(page.getByRole('button', { name: 'Sign in for testing' })).toHaveCount(0);
};
const download = async (page: Page): Promise<string> => {
  const started = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download backup', exact: true }).click();
  return readFile(await (await started).path(), 'utf8');
};
/** The whole database is lost, and the owner signs in again. */
const loseEverything = async (page: Page) => {
  await resetEmulators();
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await signIn(page);
};
const choose = (page: Page, text: string, name = 'email-console-backup-2026-05-04.json') =>
  input(page).setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(text) });
const row = (page: Page, name: string) =>
  changes(page)
    .getByRole('listitem')
    .filter({ hasText: new RegExp(`^${name}:`) });
const watchSaves = (page: Page) => {
  const saves: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('documents:commit')) saves.push(request.url());
  });
  return saves;
};
const expectNoSidewaysScroll = async (page: Page) => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
};

test('EC-035: AC-1 a downloaded backup brings everything back into an empty database', async ({
  page,
}) => {
  await fill();
  const before = await everything();
  await signIn(page);
  const text = await download(page);
  await loseEverything(page);
  expect(await everything()).toEqual(Object.fromEntries(SAME.map((name) => [name, {}])));

  const saves = watchSaves(page);
  await choose(page, text);
  await expect(row(page, 'Customers')).toHaveText(
    'Customers: 2 to add, 0 to change, 0 stay as they are',
  );
  await expect(row(page, 'Settings')).toContainText('2 to add');
  // The database is empty, so nobody knows who unsubscribed after the backup.
  const madeOn = new Date((JSON.parse(text) as BackupFile).createdAt.$date);
  const day = madeOn.toLocaleDateString('en-US', { dateStyle: 'long' });
  const warning = changes(page).getByText('There are no customers here now.');
  await expect(warning).toContainText(`cannot know who unsubscribed after ${day}`);
  // Nothing changes before she confirms it.
  expect(saves).toEqual([]);
  expect((await everything())['customers']).toEqual({});

  await restoreButton(page).click();
  await expect(section(page).getByText(RESTORED)).toBeVisible();
  expect(await everything()).toEqual(before);
  // The page shows the restored settings without a reload.
  await expect(page.getByLabel('Business name')).toHaveValue('Sunny Shop');
  await expect(page.getByLabel('Emails per day')).toHaveValue('170');

  await page.goto('/#/customers');
  await expect(page.getByRole('main')).toContainText('Ana Ñandú "Nani"');
  await page.goto('/#/groups');
  await expect(page.getByRole('main')).toContainText('Loyal');
  await page.goto('/#/templates');
  await expect(page.getByRole('main')).toContainText('Spring <b>news</b>');
});

test('EC-035: AC-7 restoring the same file twice adds nothing twice', async ({ page }) => {
  await fill();
  await signIn(page);
  const text = await download(page);
  await loseEverything(page);
  await choose(page, text);
  await restoreButton(page).click();
  await expect(section(page).getByText(RESTORED)).toBeVisible();
  const after = await everything();
  const saves = watchSaves(page);
  await choose(page, text);
  await expect(changes(page).getByText(NOTHING)).toBeVisible();
  await expect(section(page).getByText(RESTORED)).toHaveCount(0);
  await expect(restoreButton(page)).toHaveCount(0);
  expect(saves).toEqual([]);
  expect(await everything()).toEqual(after);
});

test('EC-035: AC-6 a wrong, newer or damaged file is refused, and nothing changes', async ({
  page,
}) => {
  await fill();
  await signIn(page);
  const text = await download(page);
  const before = await everything();
  const saves = watchSaves(page);
  const alert = section(page).getByRole('alert');
  const refused = async (content: string, message: RegExp) => {
    await choose(page, content);
    await expect(alert).toHaveText(message);
    await expect(restoreButton(page)).toHaveCount(0);
  };
  await refused('<script>alert(1)</script>', /^This is not a backup .+ Nothing was changed\.$/);
  await refused(text.replace('"email-console"', '"other"'), /^This is not a backup/);
  await refused(text.replace('"formatVersion":1', '"formatVersion":2'), /newer version/);
  await refused(text.slice(0, -100), /^This backup is damaged .+ Nothing was changed\.$/);
  await refused(text.replace('"customers":2', '"customers":3'), /^This backup is damaged/);
  await refused(text.replace('groups/loyal', 'allowedUsers/me'), /^This backup is damaged/);
  expect(saves).toEqual([]);
  expect(await everything()).toEqual(before);

  await choose(page, text);
  await expect(changes(page).getByText(NOTHING)).toBeVisible();
  await expect(alert).toHaveCount(0);
});

test('EC-035: AC-7 leaving asks first, stops the restore, and the same file adds the rest', async ({
  page,
}) => {
  await fill();
  const before = await everything();
  await signIn(page);
  const text = await download(page);
  await loseEverything(page);
  await choose(page, text);
  await expect(restoreButton(page)).toBeVisible();
  const held = await hold(page, SAVING);
  await restoreButton(page).click();
  await held.started();
  await expect(section(page).getByRole('status')).toContainText('Keep this page open.');
  await page.goto('/#/groups');
  const question = page.getByRole('dialog', { name: 'Stop restoring?' });
  await expect(question).toContainText('Your backup is not completely restored yet.');
  await question.getByRole('button', { name: 'Keep restoring' }).click();
  await expect(question).toHaveCount(0);
  await expect(section(page)).toBeVisible();
  // The dialog closes a moment before the address is back. Until then, the next line goes nowhere.
  await expect(page).toHaveURL(/#\/settings$/);
  await page.goto('/#/groups');
  await question.getByRole('button', { name: 'Stop and leave' }).click();
  await expect(section(page)).toHaveCount(0);
  await held.finish();
  const stopped = await everything();
  // Only the step that had begun can be there, and nobody comes back before the blocks.
  expect(stopped['customers']).toEqual({});
  expect(stopped['groups']).toEqual({});

  await page.goto('/#/settings');
  await choose(page, text);
  await restoreButton(page).click();
  await expect(section(page).getByText(RESTORED)).toBeVisible();
  expect(await everything()).toEqual(before);
});

test('EC-035: AC-7 after a complete loss, a stopped restore still warns when it is opened again', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await fill();
  await putCampaign();
  // Her request is still open, so the restore saves a block that the backup does not have.
  await put(`unsubscribes/${codeOf('ana')}`, { at: DATE, applied: false });
  await signIn(page);
  const text = await download(page);
  await loseEverything(page);
  const lost = changes(page).getByText('the Email Console cannot know who unsubscribed after');
  const pause = changes(page).getByText('sending can pause once for up to 24 hours');
  await choose(page, text);
  await expect(lost).toContainText('There are no customers here now.');
  await expect(pause).toBeVisible();

  // The connection is lost as soon as the do-not-send list is saved.
  let isLost = false;
  await page.route(SAVING, async (route) => {
    if (isLost) return route.abort('internetdisconnected');
    const isBlock =
      route.request().url().includes(':commit') &&
      (route.request().postData() ?? '').includes('/suppressions/');
    const response = await route.fetch();
    isLost ||= isBlock;
    return route.fulfill({ response });
  });
  await restoreButton(page).click();
  const stopped = section(page).getByText('The restore stopped before the end.');
  await expect(stopped).toBeVisible({ timeout: 60_000 });
  const saved = await everything();
  expect(Object.keys(saved['suppressions']!).sort()).toEqual([idOf('ana'), idOf('zoe')].sort());
  expect(saved['customers']).toEqual({});

  await page.unroute(SAVING);
  await choose(page, text);
  await expect(lost).toContainText('There is nobody here now whom this backup does not know.');
  await expect(lost).toHaveClass('warning');
  await expect(pause).toBeVisible();
  await restoreButton(page).click();
  await expect(section(page).getByText(RESTORED)).toBeVisible();
  expect(Object.keys(await stored('customers'))).toHaveLength(2);
});

test('EC-035: a customer whose address changed is there twice, and the summary says so', async ({
  page,
}) => {
  await fill();
  await signIn(page);
  const text = await download(page);
  // Ana gets another address, as the panel saves it.
  await remove(`customers/${idOf('ana')}`);
  await putCustomer('ann', { linkCode: codeOf('ana') });
  await put(`unsubscribeLinks/${codeOf('ana')}`, { customerIds: [idOf('ana'), idOf('ann')] });
  await put(`movedAddresses/${idOf('ana')}`, { linkCode: codeOf('ana') });
  await page.reload();
  const twice = changes(page).getByText('Customers who will be there twice');
  const TWICE =
    'Customers who will be there twice, because their address changed at some time: 1. Do not delete the old address for now, because that would also remove the customer from your earlier campaigns.';
  await choose(page, text);
  await expect(twice).toHaveText(TWICE);
  await expect(twice).toHaveClass('warning');
  await page.setViewportSize({ width: 320, height: 640 });
  await expectNoSidewaysScroll(page);
  await restoreButton(page).click();
  await expect(section(page).getByText(RESTORED)).toBeVisible();
  const customers = Object.keys(await stored('customers'));
  expect(customers.sort()).toEqual([idOf('ana'), idOf('ann'), idOf('zoe')].sort());

  // The same file again, when one name changed since.
  await put('groups/loyal', { name: 'Other' });
  await choose(page, text);
  await expect(row(page, 'Customers')).toContainText('0 to add, 0 to change, 2 stay');
  await expect(twice).toHaveText(TWICE);

  // Nothing is left to restore. Only what stays true is on the screen.
  const expectNothingLeft = async () => {
    await expect(changes(page).getByText(NOTHING)).toBeVisible();
    const sentences = changes(page).locator('p:not([role=status])');
    await expect(sentences).toHaveText([/^This backup was made on /, TWICE]);
    await expect(changes(page).getByRole('list')).toHaveCount(1);
    await expect(restoreButton(page)).toHaveCount(0);
  };
  await put('groups/loyal', { name: 'Loyal' });
  await choose(page, text);
  await expectNothingLeft();

  // A later backup has both addresses, and then everything is lost.
  await page.reload();
  const later = await download(page);
  await loseEverything(page);
  await choose(page, later);
  await expect(row(page, 'Customers')).toContainText('3 to add, 0 to change, 0 stay');
  await expect(twice).toHaveText(TWICE);
  await expect(changes(page).getByText('There are no customers here now.')).toBeVisible();
  await restoreButton(page).click();
  await expect(section(page).getByText(RESTORED)).toBeVisible();
  expect(Object.keys(await stored('customers')).sort()).toEqual(customers);
  await choose(page, later);
  await expectNothingLeft();
});

test('EC-035: groups come back with other names, other capitals and a name that is in use', async ({
  page,
}) => {
  const groups = async (names: Record<string, string>) => {
    for (const [id, name] of Object.entries(names)) {
      await put(`groups/${id}`, { name });
      await put(`groupNames/${sha256(name.toLowerCase())}`, { groupId: id });
    }
  };
  await groups({ a: 'Loyal', b: 'Best', c: 'Summer', d: 'Winter' });
  await signIn(page);
  const text = await download(page);
  await loseEverything(page);
  // Another name, only other capitals, a deleted one and one whose name two others use now.
  await groups({ a: 'Old', b: 'BEST', d: 'Snow', x: 'SUMMER', y: 'winter' });
  await choose(page, text);
  await expect(row(page, 'Groups')).toContainText('1 to add, 2 to change, 1 stay');
  await expect(changes(page).getByRole('list', { name: 'Groups with a new name' })).toHaveText(
    '“Summer” comes back as “Summer (2)”',
  );
  const kept = changes(page).getByRole('list', { name: 'Groups that keep their name' });
  await expect(kept).toHaveText('Snow');
  await restoreButton(page).click();
  await expect(section(page).getByText(RESTORED)).toBeVisible();
  const names = { a: 'Loyal', b: 'Best', c: 'Summer (2)', d: 'Snow', x: 'SUMMER', y: 'winter' };
  const all = Object.entries(names);
  const expected = all.map(([id, name]) => [id, { name: { stringValue: name } }]);
  expect(await stored('groups')).toEqual(Object.fromEntries(expected));
  const entries = all.map(([id, name]) => [
    sha256(name.toLowerCase()),
    { groupId: { stringValue: id } },
  ]);
  expect(await stored('groupNames')).toEqual(Object.fromEntries(entries));
  await choose(page, text);
  await expect(changes(page).getByText(NOTHING)).toBeVisible();
  await expect(kept).toHaveText('Summer (2)Snow');
});

test('EC-035: works with the keyboard, on a narrow phone with large text', async ({ page }) => {
  await fill();
  await putCampaign();
  await put('templates/spring', { ...template, name: 'W'.repeat(100) });
  await signIn(page);
  const text = await download(page);
  await loseEverything(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  await choose(page, text);
  await expect(changes(page).getByRole('list', { name: 'Cancelled campaigns' })).toHaveText(
    'May sale',
  );
  await expectNoSidewaysScroll(page);
  await input(page).focus();
  await page.keyboard.press('Tab');
  await expect(section(page).getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(restoreButton(page)).toBeFocused();
  await page.keyboard.press('Enter');
  const done = section(page).getByText(RESTORED);
  await expect(done).toBeVisible();
  // The pressed button is gone, so the message has the focus.
  await expect(done.locator('..')).toBeFocused();
  await expectNoSidewaysScroll(page);
});

/** Builds the job now, for the copy in the account of the shop. */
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

test('EC-035: AC-4 a campaign that was being sent comes back as cancelled, and the built job sends nothing', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await fill();
  await putCampaign();
  await signIn(page);
  const text = await download(page);
  await loseEverything(page);
  await put(`senders/${sha256(SHOP)}`, { email: SHOP, lastRunAt: new Date(), emailsLeft: 100 });
  await put('settings/sender', { senderId: sha256(SHOP) });
  await put('worker/state', { sentAt: [] });
  await choose(page, text);
  await restoreButton(page).click();
  await expect(section(page).getByText(RESTORED)).toBeVisible();

  const { sentTo, runQueue } = buildJob();
  expect(runQueue()).toEqual({ sent: 0 });
  await page.goto(`/#/campaigns/${MAY}`);
  const progress = page.getByRole('list', { name: 'Progress', exact: true });
  const numbers = progress.locator(':scope > li');
  const shown = ['1 sent', '0 failed', '0 uncertain', '0 skipped', '2 cancelled'];
  await expect(numbers).toHaveText(shown);
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Resume|Pause/ })).toHaveCount(0);

  // Ana is deleted. The job erases her there too, and the numbers stay.
  await remove(`customers/${idOf('ana')}`);
  const request = { customerId: idOf('ana'), requestedAt: new Date(), done: false };
  await put(`erasures/${codeOf('ana')}`, request);
  expect(runQueue()).toEqual({ sent: 0 });
  expect(JSON.stringify(await stored(`campaigns/${MAY}/recipients`))).not.toContain('ana@');
  await expect(numbers).toHaveText(shown);
  await page.goto('/#/campaigns/history');
  await expect(page.getByRole('list', { name: 'Campaign history' })).toContainText(
    '1 sent of 3, 2 cancelled',
  );
  expect(sentTo()).toEqual([]);
});
