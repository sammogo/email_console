import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Download, Page } from '@playwright/test';
import { toRestFields } from '../../src/adapters/apps-script/firestore-values.ts';
import type { BackupFile, BackupKind } from '../../src/modules/backup/backup.ts';
import type { Fields } from '../../src/modules/sending/job-database.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { expectOnlyConnectionCheck } from './support/slow.ts';
import { expect, test } from './support/test.ts';

const DATABASE = `http://${FIRESTORE.host}:${FIRESTORE.port}`;
const DOCUMENTS = `${DATABASE}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const OWNER = 'owner@example.com';
const SENDER = 'account-of-the-shop';
const CAMPAIGN = 'a'.repeat(32);
const DATE = new Date('2026-05-04T10:20:30.123Z');
const $date = DATE.getTime();
/** Every possible byte. */
const PICTURE = Buffer.from(Array.from({ length: 256 }, (_, byte) => byte)).toString('base64');
const NOTE =
  'The file contains customer data, such as names and email addresses. Keep it in a safe place.';
const NO_FILE = 'No file was made. Your data did not change.';
const OFFLINE =
  'The Email Console could not be reached. Check your internet connection and try again.';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const ANA = { id: hash('ana@example.com'), linkCode: hash('code of Ana').slice(0, 32) };
const ZOE = { id: hash('zoe@example.com'), linkCode: hash('code of Zoe').slice(0, 32) };

/** Writes a whole entry, past the security rules. `picture` becomes bytes in the field "data". */
const put = async (path: string, fields: Fields, picture?: string) => {
  const data = picture !== undefined && { data: { bytesValue: picture } };
  const response = await fetch(`${DOCUMENTS}/${path}`, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { ...toRestFields(fields), ...data } }),
  });
  expect(response.status).toBe(200);
};

const ana = {
  ...{ email: 'ana@example.com', firstName: 'Ana', lastName: 'Ñandú "Nani" 🌷' },
  ...{ firstNameLower: 'ana', lastNameLower: 'ñandú "nani" 🌷', linkCode: ANA.linkCode },
};
const zoe = {
  ...{ email: 'zoe@example.com', firstName: 'Zoë', lastName: "<b>D'Émile</b>" },
  ...{ firstNameLower: 'zoë', lastNameLower: "<b>d'émile</b>", linkCode: ZOE.linkCode },
};
const email = {
  ...{ name: 'Spring', subject: 'Hello {{firstName}}', heading: '', text: 'First line\nSecond' },
  ...{ buttonLabel: '', buttonUrl: '' },
  fallbacks: { firstName: 'there', lastName: '', fullName: 'there' },
};
const image = { type: 'image/jpeg', width: 10, height: 10, alt: 'A "rose"', position: 'above' };
const campaign = {
  ...{ name: 'May sale – “été”', status: 'finished', attemptId: 'c'.repeat(32), pictureCount: 1 },
  audience: {
    ...{ everyone: false, groupIds: ['loyal'], customerIds: [ANA.id], linkCodes: [ANA.linkCode] },
    excludedGroupIds: [],
  },
  counts: { total: 1, sent: 1, failed: 0, uncertain: 0, skipped: 0 },
  details: { name: 'Sunny Shop', address: '1 Main Street', email: '', phone: '555' },
};
const recipient = {
  ...{ email: 'ana@example.com', firstName: 'Ana', lastName: ana.lastName },
  ...{ linkCode: ANA.linkCode, status: 'sent', attempts: 1 },
};

const fill = async () => {
  await put(`customers/${ANA.id}`, { ...ana, groupIds: ['loyal'], createdAt: DATE });
  await put(`customers/${ZOE.id}`, { ...zoe, createdAt: DATE });
  for (const { id, linkCode } of [ANA, ZOE]) {
    await put(`unsubscribeLinks/${linkCode}`, { customerIds: [id] });
  }
  await put('groups/loyal', { name: 'Loyal' });
  await put('templates/spring', { ...email, updatedAt: DATE });
  await put('templates/spring/pictures/1', image, PICTURE);
  const template = { ...email, updatedAt: DATE };
  await put(`campaigns/${CAMPAIGN}`, {
    ...{ ...campaign, template, createdAt: DATE, confirmedAt: DATE, finishedAt: DATE },
  });
  await put(`campaigns/${CAMPAIGN}/recipients/${ANA.id}`, { ...recipient, senderId: SENDER });
  await put(`campaigns/${CAMPAIGN}/pictures/1`, image, PICTURE);
  await put(`suppressions/${ZOE.id}`, { unsubscribedAt: DATE, unsubscribedVia: 'link' });
  await put(`unsubscribes/${ZOE.linkCode}`, { at: DATE, applied: true });
  await put(`movedAddresses/${hash('old@example.com')}`, { linkCode: ANA.linkCode });
  await put('settings/business', campaign.details);
  await put('settings/sending', { dailyLimit: 70 });
  // None of these may be in the file.
  await put(`senders/${SENDER}`, { email: 'account@example.com', lastRunAt: DATE, emailsLeft: 9 });
  await put('settings/sender', { senderId: SENDER });
  await put('allowedUsers/colleague@example.com', {});
};

const section = (page: Page) => page.getByRole('region', { name: 'Backup', exact: true });
const button = (page: Page) =>
  section(page).getByRole('button', { name: 'Download backup', exact: true });
const again = (page: Page) => section(page).getByRole('link', { name: 'Save the file again' });
const signIn = async (page: Page) => {
  await page.goto('/#/settings');
  await page.getByLabel('Email address').fill(OWNER);
  await page.getByRole('button', { name: 'Sign in for testing' }).click();
  await expect(button(page)).toBeVisible();
};
const watchDownloads = (page: Page) => {
  const downloads: Download[] = [];
  page.on('download', (download) => downloads.push(download));
  return downloads;
};
const textOf = async (download: Download) => readFile(await download.path(), 'utf8');
/** The date on the calendar of this computer. */
const today = () => {
  const now = new Date();
  const two = (part: number) => String(part).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
};
const expectNoSidewaysScroll = async (page: Page) => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
};

test('EC-034: AC-1 one file with today’s date holds the customers, groups, templates and a finished campaign', async ({
  page,
}) => {
  await fill();
  const downloads = watchDownloads(page);
  const saved: string[] = [];
  await signIn(page);
  page.on('request', (request) => {
    if (/:commit|Write\/channel/.test(request.url())) saved.push(request.url());
  });
  const dates = [today()];
  await button(page).focus();
  await page.keyboard.press('Enter');
  await expect(again(page)).toBeVisible();
  // Another day only when the test runs at midnight.
  dates.push(today());
  await expect.poll(() => downloads.length).toBe(1);
  const name = downloads[0]!.suggestedFilename();
  expect(dates.map((date) => `email-console-backup-${date}.json`)).toContain(name);
  await expect(section(page).getByRole('status')).toHaveText(
    `The backup is ready. Look for ${name} in the downloads of this device.`,
  );
  await expect(button(page)).toBeFocused();

  const text = await textOf(downloads[0]!);
  const { records, counts, formatVersion, withoutRecipients } = JSON.parse(text) as BackupFile;
  const byPath = (kind: BackupKind) =>
    Object.fromEntries(records[kind].map(({ path, data }) => [path, data]));
  const picture = { ...image, data: { $bytes: PICTURE } };
  expect(byPath('customers')).toEqual({
    [`customers/${ANA.id}`]: { ...ana, groupIds: ['loyal'], createdAt: { $date } },
    [`customers/${ZOE.id}`]: { ...zoe, createdAt: { $date } },
  });
  expect(byPath('groups')).toEqual({ 'groups/loyal': { name: 'Loyal' } });
  expect(byPath('templates')).toEqual({ 'templates/spring': { ...email, updatedAt: { $date } } });
  expect(byPath('templatePictures')).toEqual({ 'templates/spring/pictures/1': picture });
  expect(byPath('campaigns')).toEqual({
    [`campaigns/${CAMPAIGN}`]: {
      ...{ ...campaign, template: { ...email, updatedAt: { $date } } },
      ...{ createdAt: { $date }, confirmedAt: { $date }, finishedAt: { $date } },
    },
  });
  expect(byPath('campaignRecipients')).toEqual({
    [`campaigns/${CAMPAIGN}/recipients/${ANA.id}`]: recipient,
  });
  expect(byPath('campaignPictures')).toEqual({ [`campaigns/${CAMPAIGN}/pictures/1`]: picture });
  expect(counts).toEqual({
    ...{ customers: 2, groups: 1, templates: 1, templatePictures: 1, campaigns: 1 },
    ...{ campaignRecipients: 1, campaignPictures: 1, settings: 2, suppressions: 1 },
    ...{ unsubscribeLinks: 2, unsubscribes: 1, movedAddresses: 1, erasures: 0 },
  });
  for (const [kind, list] of Object.entries(records)) {
    expect(list).toHaveLength(counts[kind as BackupKind]);
  }
  expect({ formatVersion, withoutRecipients }).toEqual({ formatVersion: 1, withoutRecipients: [] });
  for (const secret of [SENDER, 'account@example.com', 'colleague@example.com', 'senderId']) {
    expect(text).not.toContain(secret);
  }

  // The link gives the same file, and making a backup changes nothing in the database.
  await again(page).click();
  await expect.poll(() => downloads.length).toBe(2);
  expect(downloads[1]!.suggestedFilename()).toBe(name);
  expect(await textOf(downloads[1]!)).toBe(text);
  expect(saved).toEqual([]);
});

test('EC-034: AC-6 a note next to the button says that the file must be kept in a safe place', async ({
  page,
}) => {
  const downloads = watchDownloads(page);
  await signIn(page);
  const note = section(page).getByText(NOTE, { exact: true });
  await button(page).scrollIntoViewIfNeeded();
  await expect(note).toBeInViewport();
  await expect(button(page)).toBeInViewport();
  expect(downloads).toHaveLength(0);

  // It stays, also on a narrow phone with large text. The database is empty here.
  await page.setViewportSize({ width: 320, height: 640 });
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  await button(page).click();
  await expect(again(page)).toBeVisible();
  await expect(note).toBeVisible();
  await expectNoSidewaysScroll(page);
  for (const part of [note, button(page), again(page), section(page).getByRole('status')]) {
    const box = (await part.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
  }
  await expect.poll(() => downloads.length).toBe(1);
  const { counts } = JSON.parse(await textOf(downloads[0]!)) as BackupFile;
  expect(Object.values(counts).every((count) => count === 0)).toBe(true);
});

test('EC-034: AC-4 a connection lost halfway gives no file, and trying again works', async ({
  page,
  outsideRequests,
}) => {
  test.setTimeout(120_000);
  // The Firestore library waits longer after each failure.
  const slowly = { timeout: 40_000 };
  await fill();
  const downloads = watchDownloads(page);
  await signIn(page);
  // The 9 collections are counted first. The connection is lost after that.
  let counted = 0;
  await page.route(`${DATABASE}/**`, (route) => {
    if (counted >= 9) return route.abort('internetdisconnected');
    const request = route.request();
    if (request.method() === 'POST' && request.url().includes(':runAggregationQuery')) counted += 1;
    return route.continue();
  });
  await button(page).click();
  await expect(section(page).getByRole('alert')).toHaveText(OFFLINE, slowly);
  expect(counted).toBe(9);
  await expect(section(page).getByText(NO_FILE)).toBeVisible();
  await expect(again(page)).toHaveCount(0);
  expect(downloads).toHaveLength(0);

  await page.unroute(`${DATABASE}/**`);
  await button(page).click();
  await expect(again(page)).toBeVisible(slowly);
  await expect(section(page).getByRole('alert')).toHaveCount(0);
  await expect.poll(() => downloads.length).toBe(1);
  expectOnlyConnectionCheck(outsideRequests);
});

/** What the panel saves when Ana is deleted, and then the cloud job. */
const request = { customerId: ANA.id, requestedAt: DATE };
const deleteAna = async () => {
  const response = await fetch(`${DOCUMENTS}/customers/${ANA.id}`, {
    method: 'DELETE',
    headers: { Authorization: 'Bearer owner' },
  });
  expect(response.status).toBe(200);
  await put(`erasures/${ANA.linkCode}`, { ...request, done: false });
};
const finishErasing = async () => {
  const nobody = { email: '', firstName: '', lastName: '', isErased: true };
  await put(`campaigns/${CAMPAIGN}/recipients/${ANA.id}`, { ...recipient, ...nobody });
  await put(`erasures/${ANA.linkCode}`, { ...request, done: true });
};
const before = (page: Page) => section(page).getByText(/Wait 10 minutes before you download it\./);
const after = (page: Page) =>
  section(page).getByText(/This file can still contain .+ Wait 10 minutes/);

test('EC-034: advises to wait 10 minutes while a deleted customer is still being erased', async ({
  page,
}) => {
  await fill();
  await deleteAna();
  const downloads = watchDownloads(page);
  await signIn(page);
  await expect(before(page)).toBeVisible();
  await button(page).click();
  await expect(after(page)).toBeVisible();
  await expect(before(page)).toHaveCount(0);

  await finishErasing();
  await button(page).click();
  await expect.poll(() => downloads.length).toBe(2);
  await expect(again(page)).toBeVisible();
  await expect(section(page).getByText(/Wait 10 minutes/)).toHaveCount(0);
  expect(await textOf(downloads[0]!)).toContain('ana@example.com');
  expect(await textOf(downloads[1]!)).not.toContain('ana@example.com');
});

test('EC-034: warns when a deleted customer is erased completely while the file is made', async ({
  page,
}) => {
  await fill();
  const downloads = watchDownloads(page);
  await signIn(page);
  // The requests to erase are read last, when her name is in the file already.
  let isMaking = false;
  let isErased = false;
  await page.route(`${DATABASE}/**`, async (route) => {
    const body = decodeURIComponent(route.request().postData() ?? '');
    // They are also counted, before anything is read.
    const isCount = route.request().url().includes(':runAggregationQuery');
    const isLastRead = !isCount && body.includes('"erasures"');
    if (isMaking && !isErased && isLastRead) {
      isErased = true;
      await deleteAna();
      await finishErasing();
    }
    return route.continue();
  });
  await expect(before(page)).toHaveCount(0);
  isMaking = true;
  await button(page).click();
  await expect(after(page)).toBeVisible();
  expect(isErased).toBe(true);
  await expect.poll(() => downloads.length).toBe(1);
  const first = JSON.parse(await textOf(downloads[0]!)) as BackupFile;
  expect(first.records.customers.map(({ data }) => data['email'])).toContain('ana@example.com');
  expect(first.records.erasures.map(({ data }) => data['done'])).toEqual([true]);

  // The next file does not name her, so nothing is left to say.
  await button(page).click();
  await expect.poll(() => downloads.length).toBe(2);
  await expect(again(page)).toBeVisible();
  await expect(section(page).getByText(/Wait 10 minutes/)).toHaveCount(0);
  expect(await textOf(downloads[1]!)).not.toContain('ana@example.com');
});
