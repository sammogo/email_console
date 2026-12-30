import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { toRestFields } from '../../src/adapters/apps-script/firestore-values.ts';
import type { Fields } from '../../src/modules/sending/job-database.ts';
import { FIRESTORE, PROJECT_ID, resetEmulators } from '../support/emulators.ts';
import { draw } from './support/photos.ts';
import { expect, test } from './support/test.ts';

const DATABASE = `http://${FIRESTORE.host}:${FIRESTORE.port}`;
const DOCUMENTS = `${DATABASE}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const ADMIN = { Authorization: 'Bearer owner' };
const OWNER = 'owner@example.com';
const SHOP = 'shop@example.com';
const DATE = new Date('2026-05-04T10:20:30.123Z');
const MAY = 'a'.repeat(32);
const SPRING = 'b'.repeat(32);
const RESTORED = 'The backup was restored.';
const NOTHING_ELSE = 'Everything else in this backup is already here. There is nothing to restore.';
const ONE_LEFT_OUT =
  '1 deleted customer is left out. If you deleted somebody by mistake, add her again by hand.';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const emailOf = (name: string) => `${name.toLowerCase()}@example.com`;
const idOf = (name: string) => sha256(emailOf(name));
const codeOf = (name: string) => sha256(`code of ${name}`).slice(0, 32);

/** Writes a whole entry, past the security rules. */
const write = async (path: string, fields: object) => {
  const response = await fetch(`${DOCUMENTS}/${path}`, {
    method: 'PATCH',
    headers: { ...ADMIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields }),
  });
  expect(response.status).toBe(200);
};
const put = (path: string, fields: Fields) => write(path, toRestFields(fields));
const putPicture = (owner: string, number: number, jpeg: Buffer, more: Fields = {}) =>
  write(`${owner}/pictures/${number}`, {
    ...toRestFields({ type: 'image/jpeg', width: 40, height: 40, alt: 'A rose' }),
    ...toRestFields({ position: 'above', ...more }),
    data: { bytesValue: jpeg.toString('base64') },
  });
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

const putCustomer = async (name: string) => {
  await put(`customers/${idOf(name)}`, {
    ...{ email: emailOf(name), firstName: name, lastName: 'Lopez', createdAt: DATE },
    ...{ firstNameLower: name.toLowerCase(), lastNameLower: 'lopez', linkCode: codeOf(name) },
  });
  await put(`unsubscribeLinks/${codeOf(name)}`, { customerIds: [idOf(name)] });
};
const TEMPLATE = {
  ...{ name: 'Spring news', subject: 'Roses', heading: '', text: 'Fresh roses today' },
  ...{ buttonLabel: '', buttonUrl: '', updatedAt: DATE },
  fallbacks: { firstName: 'there', lastName: '', fullName: 'there' },
};
const putCampaign = async (names: string[], pictureCount = 0) => {
  await put(`campaigns/${MAY}`, {
    ...{ name: 'May sale', status: 'finished', templateId: SPRING, createdBy: OWNER },
    ...{ createdAt: DATE, confirmedAt: DATE, confirmedBy: OWNER, attemptId: 'c'.repeat(32) },
    audience: {
      ...{ everyone: true, groupIds: [], customerIds: [], linkCodes: [] },
      excludedGroupIds: [],
    },
    ...{ template: TEMPLATE, pictureCount },
    details: { name: 'Sunny Shop', address: '1 Main Street', email: '', phone: '555' },
    // The page lists the names of these, and not of those who got the email.
    counts: { total: names.length, sent: 0, failed: names.length, uncertain: 0, skipped: 0 },
  });
  for (const name of names) {
    await put(`campaigns/${MAY}/recipients/${idOf(name)}`, {
      ...{ email: emailOf(name), firstName: name, lastName: 'Lopez', linkCode: codeOf(name) },
      ...{ status: 'failed', attempts: 1, attemptId: 'c'.repeat(32) },
    });
  }
};

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const section = (page: Page) => page.getByRole('region', { name: 'Restore from backup' });
const changes = (page: Page) => section(page).getByRole('region', { name: 'What will change' });
const leftOut = (page: Page) => changes(page).getByText(/left out/);
const row = (page: Page, name: string) =>
  changes(page)
    .getByRole('listitem')
    .filter({ hasText: new RegExp(`^${name}:`) });
const customers = (page: Page) =>
  page.getByRole('list', { name: 'Customers' }).getByRole('listitem');
const signIn = async (page: Page, address = '/#/settings') => {
  await page.goto(address);
  await page.getByLabel('Email address').fill(OWNER);
  await button(page, 'Sign in for testing').click();
  await expect(button(page, 'Sign in for testing')).toHaveCount(0);
};
const download = async (page: Page): Promise<string> => {
  const started = page.waitForEvent('download');
  await button(page, 'Download backup').click();
  return readFile(await (await started).path(), 'utf8');
};
/** The whole database is lost, and the owner signs in again. */
const loseEverything = async (page: Page) => {
  await resetEmulators();
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await signIn(page);
};
const choose = async (page: Page, text: string) => {
  await page.goto('/#/settings');
  await section(page)
    .getByLabel('Backup file')
    .setInputFiles({
      ...{ name: 'email-console-backup-2026-05-04.json', mimeType: 'application/json' },
      buffer: Buffer.from(text),
    });
  await expect(changes(page)).toBeVisible();
};
const restore = async (page: Page) => {
  await button(page, 'Restore this backup').click();
  await expect(section(page).getByText(RESTORED)).toBeVisible();
};
/** Deletes her in the panel, as the owner does. */
const deleteCustomer = async (page: Page, name: string) => {
  await page.goto(`/#/customers/${idOf(name)}/edit`);
  await button(page, 'Delete customer').click();
  await page
    .getByRole('dialog', { name: 'Delete customer?' })
    .getByRole('button', { name: 'Delete', exact: true })
    .click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Customers');
};
const expectNoSidewaysScroll = async (page: Page) => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
};

test('EC-046: AC-7 a customer who was deleted after the backup is left out, and the summary says so', async ({
  page,
}) => {
  for (const name of ['Dora', 'Bea']) await putCustomer(name);
  await put(`senders/${sha256(SHOP)}`, { email: SHOP, lastRunAt: DATE, emailsLeft: 100 });
  await put('settings/sender', { senderId: sha256(SHOP) });
  await signIn(page);
  const text = await download(page);
  expect(text).toContain(emailOf('Dora'));
  await deleteCustomer(page, 'Dora');
  // The file has another name for Bea, so there is something to restore.
  const { email, linkCode } = { email: emailOf('Bea'), linkCode: codeOf('Bea') };
  await put(`customers/${idOf('Bea')}`, {
    ...{ email, linkCode, firstName: 'Beatrix', lastName: 'Lopez', createdAt: DATE },
    ...{ firstNameLower: 'beatrix', lastNameLower: 'lopez' },
  });
  const accounts = [await stored('senders'), (await stored('settings'))['sender']];

  await choose(page, text);
  await expect(leftOut(page)).toHaveText(ONE_LEFT_OUT);
  await expect(row(page, 'Customers')).toHaveText(
    'Customers: 0 to add, 1 to change, 0 stay as they are',
  );
  await restore(page);
  await page.goto('/#/customers');
  await expect(customers(page)).toHaveText(['Bea Lopezbea@example.com']);
  await page.reload();
  await expect(customers(page)).toHaveText(['Bea Lopezbea@example.com']);
  expect(Object.keys(await stored('customers'))).toEqual([idOf('Bea')]);
  // AC-6: a restore never changes who sends.
  expect([await stored('senders'), (await stored('settings'))['sender']]).toEqual(accounts);

  // It stays true when the same file is opened again.
  await choose(page, text);
  await expect(changes(page).getByRole('status')).toHaveText(NOTHING_ELSE);
  await expect(leftOut(page)).toHaveText(ONE_LEFT_OUT);
  await expect(button(page, 'Restore this backup')).toHaveCount(0);
});

test('EC-046: AC-3 a customer who was deleted and added again keeps her new record', async ({
  page,
}) => {
  for (const name of ['Dora', 'Bea']) await putCustomer(name);
  await signIn(page);
  const text = await download(page);
  await deleteCustomer(page, 'Dora');
  await page.getByLabel('First name (optional)').fill('Dorothy');
  await page.getByLabel('Email address').fill(emailOf('Dora'));
  await button(page, 'Add customer').click();
  await expect(page.getByText('Dorothy was added.', { exact: true })).toBeVisible();
  const before = await stored('customers');
  await choose(page, text);
  await expect(changes(page).getByRole('status')).toBeVisible();
  await expect(leftOut(page)).toHaveCount(0);
  expect(await stored('customers')).toEqual(before);
});

test('EC-046: AC-1 a deleted customer stays away when she was added by hand after everything was lost', async ({
  page,
}) => {
  for (const name of ['Dora', 'Bea']) await putCustomer(name);
  await signIn(page);
  const text = await download(page);
  await loseEverything(page);
  // The owner starts again with her list, and Dora asks to be removed.
  await page.goto('/#/customers');
  await page.getByLabel('First name (optional)').fill('Dora');
  await page.getByLabel('Email address').fill(emailOf('Dora'));
  await button(page, 'Add customer').click();
  await expect(page.getByRole('status')).toHaveText('Dora was added.');
  await deleteCustomer(page, 'Dora');
  // Then she finds the backup.
  await choose(page, text);
  await restore(page);
  await page.goto('/#/customers');
  await expect(customers(page).filter({ hasText: emailOf('Bea') })).toHaveCount(1);
  await expect(customers(page).filter({ hasText: emailOf('Dora') })).toHaveCount(0);
  expect(Object.keys(await stored('customers'))).toEqual([idOf('Bea')]);
});

test('EC-046: AC-2, AC-4 pictures are visible again in a template and in the email of a campaign', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await signIn(page);
  const photos = [
    { data: await draw(page, 'jpeg', 100, 50), width: 100, height: 50, position: 'above' },
    { data: await draw(page, 'jpeg', 60, 60), width: 60, height: 60, position: 'below' },
  ];
  const alts = ['Été: "roses" & <b>tulips</b> 🌷', 'Two tulips'];
  for (const name of ['Dora', 'Bea']) await putCustomer(name);
  await put(`templates/${SPRING}`, TEMPLATE);
  await putCampaign(['Dora', 'Bea'], 2);
  const owners = [`templates/${SPRING}`, `campaigns/${MAY}`];
  for (const owner of owners) {
    for (const [index, { data, ...photo }] of photos.entries()) {
      await putPicture(owner, index + 1, data, { ...photo, alt: alts[index]! });
    }
  }
  const readPictures = () => Promise.all(owners.map((owner) => stored(`${owner}/pictures`)));
  const before = await readPictures();
  expect(before.map((all) => Object.keys(all))).toEqual([
    ['1', '2'],
    ['1', '2'],
  ]);

  // Dora is deleted, a later backup knows it, and then everything is lost.
  await deleteCustomer(page, 'Dora');
  await page.goto('/#/settings');
  const text = await download(page);
  await loseEverything(page);
  await choose(page, text);
  await expect(row(page, 'Pictures')).toHaveText(
    'Pictures: 4 to add, 0 to change, 0 stay as they are',
  );
  await expect(row(page, 'Notes about deleted customers')).toContainText('1 to add');
  await restore(page);
  expect(await readPictures()).toEqual(before);

  await page.goto('/#/templates');
  await page.getByRole('list', { name: 'Templates' }).getByRole('link').click();
  const thumbnails = page.getByRole('list', { name: 'Pictures', exact: true }).getByRole('img');
  const mail = page.frameLocator('iframe[title="Email preview"]').locator('img');
  const widthOf = (image: HTMLImageElement) => image.naturalWidth;
  const expectBoth = async (images: typeof mail) => {
    await expect(images).toHaveCount(2);
    for (const [index, { width }] of photos.entries()) {
      await expect(images.nth(index)).toHaveAttribute('alt', alts[index]!);
      await expect.poll(() => images.nth(index).evaluate(widthOf)).toBe(width);
    }
  };
  await expectBoth(thumbnails);
  await page.goto(`/#/campaigns/${MAY}`);
  await expect(page.getByRole('region', { name: 'Email of this campaign' })).toBeVisible();
  await expectBoth(mail);
  // In the email, the first one is above the text and the second one below it.
  const words = page.frameLocator('iframe[title="Email preview"]').getByText('Fresh roses today');
  const topOf = async (one: typeof words) => (await one.boundingBox())!.y;
  expect(await topOf(mail.nth(0))).toBeLessThan(await topOf(words));
  expect(await topOf(mail.nth(1))).toBeGreaterThan(await topOf(words));

  // AC-2: the campaign has the same numbers, and does not name her.
  const progress = page.getByRole('list', { name: 'Progress', exact: true });
  const numbers = ['0 sent', '2 failed', '0 uncertain', '0 skipped', '0 remaining'];
  await expect(progress.locator(':scope > li')).toHaveText(numbers);
  await page.getByText('2 failed', { exact: true }).click();
  const people = page.getByRole('list', { name: 'Customers: failed' }).getByRole('listitem');
  await expect(people).toHaveCount(2);
  await expect(people.filter({ hasText: 'Deleted customer' })).toHaveCount(1);
  await expect(people.filter({ hasText: 'Bea Lopez' })).toHaveCount(1);
  expect(JSON.stringify(await stored(`campaigns/${MAY}/recipients`))).not.toContain('Dora');
});

test('EC-046: AC-5 a backup with a wrong picture is refused, and nothing changes', async ({
  page,
}) => {
  await putCustomer('Bea');
  await signIn(page);
  await put(`templates/${SPRING}`, TEMPLATE);
  const data = await draw(page, 'jpeg', 40, 40);
  await putPicture(`templates/${SPRING}`, 1, data);
  const text = await download(page);
  await loseEverything(page);
  const right = data.toString('base64');
  expect(text).toContain(right);
  const large = Buffer.concat([data, Buffer.alloc(100 * 1024 + 1 - data.length)]);
  const png = await draw(page, 'png', 40, 40);
  for (const wrong of [large, png]) {
    await section(page)
      .getByLabel('Backup file')
      .setInputFiles({
        ...{ name: 'backup.json', mimeType: 'application/json' },
        buffer: Buffer.from(text.replace(right, wrong.toString('base64'))),
      });
    await expect(section(page).getByRole('alert')).toHaveText(
      /^This backup is damaged .+ Nothing was changed\.$/,
    );
    await expect(button(page, 'Restore this backup')).toHaveCount(0);
  }
  expect([await stored('customers'), await stored('templates')]).toEqual([{}, {}]);
});

test('EC-046: the summary fits a phone of 320 pixels with text of 200%', async ({ page }) => {
  for (const name of ['Dora', 'Bea', 'Cleo']) await putCustomer(name);
  await signIn(page);
  await put(`templates/${SPRING}`, TEMPLATE);
  await putPicture(`templates/${SPRING}`, 1, await draw(page, 'jpeg', 40, 40));
  const old = await download(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  await choose(page, old);
  await expect(leftOut(page)).toHaveCount(0);
  await deleteCustomer(page, 'Dora');
  await deleteCustomer(page, 'Cleo');
  await put(`templates/${SPRING}`, { ...TEMPLATE, name: 'Other' });
  await choose(page, old);
  await expect(leftOut(page)).toHaveText(/^2 deleted customers are left out\. /);
  await expect(changes(page).getByText('Names, groups, business details')).toBeVisible();
  await expect(row(page, 'Notes about deleted customers')).toBeVisible();
  await expectNoSidewaysScroll(page);
  await restore(page);
  await choose(page, old);
  await expect(changes(page).getByRole('status')).toHaveText(NOTHING_ELSE);
  await expectNoSidewaysScroll(page);
});
