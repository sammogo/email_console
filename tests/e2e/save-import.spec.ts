import type { Page } from '@playwright/test';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { expect, test } from './support/test.ts';

const BLOCKED = 'This address does not receive campaigns.';
const DATABASE = `http://${FIRESTORE.host}:${FIRESTORE.port}`;
const DOCUMENTS = `${DATABASE}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

interface Saved {
  name: string;
  fields: Record<string, { stringValue?: string }>;
}
/** Reads the database itself, so that a wrong screen cannot hide a wrong record. */
const saved = async (name: string): Promise<Saved[]> => {
  const all: Saved[] = [];
  let next: string | undefined = '';
  while (next !== undefined) {
    const response = await fetch(`${DOCUMENTS}/${name}?pageSize=100&pageToken=${next}`, {
      headers: { Authorization: 'Bearer owner' },
    });
    expect(response.status).toBe(200);
    const part = (await response.json()) as { documents?: Saved[]; nextPageToken?: string };
    all.push(...(part.documents ?? []));
    next = part.nextPageToken;
  }
  return all;
};
const everythingSaved = () =>
  Promise.all(['customers', 'unsubscribeLinks', 'suppressions'].map(saved));
const savedAddresses = async () =>
  (await saved('customers')).map(({ fields }) => fields['email']?.stringValue).sort();

const input = (page: Page) => page.getByLabel('Customer file (CSV)');
const importButton = (page: Page) => page.getByRole('button', { name: 'Import customers' });
const result = (page: Page) => page.getByRole('status').filter({ hasText: /import/i });
const customers = (page: Page) =>
  page.getByRole('list', { name: 'Customers' }).getByRole('listitem');
const labels = (page: Page) => page.getByRole('main').getByRole('status').getByRole('paragraph');
const today = () => new Date().toLocaleDateString('en-US', { dateStyle: 'long' });

const signIn = async (page: Page) => {
  await page.goto('/#/customers');
  await page.getByLabel('Email address').fill('owner@example.com');
  await page.getByRole('button', { name: 'Sign in for testing' }).click();
  await expect(page.getByRole('button', { name: 'Add customer' })).toBeVisible();
};
const add = async (page: Page, email: string) => {
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Add customer' }).click();
  await expect(page.getByRole('status')).toHaveText(`${email} was added.`);
};
const openImport = async (page: Page) => {
  await page.getByRole('link', { name: 'Check a file with customers' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Check a customer file');
};
const choose = (page: Page, rows: string[]) =>
  input(page).setInputFiles({
    name: 'customers.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(rows.join('\n')),
  });
const openCustomer = async (page: Page, email: string) => {
  await page.goto('/#/customers');
  await customers(page).getByRole('link', { name: email }).click();
  await expect(page.getByRole('definition').last()).toHaveText(email);
};
const many = ['Email,Status', ...Array.from({ length: 200 }, (_, i) => `c${i}@example.com,`)];

test('EC-010 AC-1, AC-2: a file adds 3 customers to the list, and the same file again changes nothing', async ({
  page,
}) => {
  await signIn(page);
  await add(page, 'first@example.com');
  await expect(page.getByText('1 customer', { exact: true })).toBeVisible();
  await openImport(page);
  const file = [
    'Email,First name,Last name,Status',
    'ana@example.com,Ana,Lopez,Subscribed',
    'zoe@example.org,Zoë,<b>Núñez</b>,Never subscribed',
    'mia@shop.test,,,',
  ];
  await choose(page, file);
  await expect(importButton(page)).toHaveAccessibleDescription(
    'Nothing is saved until you press “Import customers”.',
  );
  expect(await savedAddresses()).toEqual(['first@example.com']);
  await importButton(page).click();
  await expect(result(page)).toHaveText('Import finished: 3 added, 0 updated, 0 unchanged.');
  await expect(result(page)).toBeInViewport();

  await page.getByRole('link', { name: 'Back to Customers' }).click();
  await expect(page.getByText('4 customers', { exact: true })).toBeVisible();
  await expect(customers(page)).toHaveCount(4);
  for (const text of ['Ana Lopez', 'Zoë <b>Núñez</b>', 'mia@shop.test', 'first@example.com']) {
    await expect(customers(page).filter({ hasText: text })).toHaveCount(1);
  }
  const before = await everythingSaved();
  expect(before.map(({ length }) => length)).toEqual([4, 4, 0]);

  await openImport(page);
  await choose(page, file);
  await importButton(page).click();
  await expect(result(page)).toHaveText('Import finished: 0 added, 0 updated, 3 unchanged.');
  expect(await everythingSaved()).toEqual(before);
});

test('EC-010 AC-3, AC-5: "Unsubscribed" blocks an address, also in a row with a problem, and a later file never unblocks it', async ({
  page,
}) => {
  await signIn(page);
  await openImport(page);
  await choose(page, [
    'Email,First name,Last name,Status',
    'ana@example.com,Ana,,Subscribed',
    'ANA@example.com,Ana,, UNSUBSCRIBED ',
    'mia@example.com,Mia,,Subscribed',
    // An extra comma moves the status to a column without a heading.
    'zoe@example.com,Lee,Jr,Zoe,Unsubscribed',
  ]);
  await expect(page.getByText('2 addresses in this file have the status')).toBeVisible();
  await importButton(page).click();
  await expect(result(page)).toHaveText('Import finished: 2 added, 0 updated, 0 unchanged.');
  expect(await savedAddresses()).toEqual(['ana@example.com', 'mia@example.com']);
  const blocks = await saved('suppressions');
  expect(blocks).toHaveLength(2);

  await choose(page, [
    'Email,First name,Last name,Status',
    'ana@example.com,Ana,,Subscribed',
    'mia@example.com,Mia,,Subscribed',
    'zoe@example.com,Zoe,,Subscribed',
  ]);
  await expect(result(page)).toHaveCount(0);
  await importButton(page).click();
  await expect(result(page)).toHaveText('Import finished: 1 added, 0 updated, 2 unchanged.');
  expect(await saved('suppressions')).toEqual(blocks);

  for (const email of ['ana@example.com', 'zoe@example.com']) {
    await openCustomer(page, email);
    await expect(labels(page)).toHaveText([`Unsubscribed on ${today()}`, BLOCKED]);
  }
  await openCustomer(page, 'mia@example.com');
  await expect(page.getByRole('button', { name: 'Unsubscribe', exact: true })).toBeVisible();
  await expect(labels(page)).toHaveCount(0);
});

test('EC-010 AC-7: an import that loses its connection halfway is completed by importing again', async ({
  page,
  outsideRequests,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  await openImport(page);
  await choose(page, many);
  let commits = 0;
  await page.route(/documents:commit/, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    commits += 1;
    // The first step is saved, but its answer is lost. The app then asks again.
    if (commits === 1) await route.fetch();
    if (commits === 2) return route.continue();
    await route.abort('connectionreset');
  });
  await importButton(page).click();
  await expect(result(page)).toHaveText(
    'The import stopped. 125 of 200 addresses were saved: 125 added, 0 updated, 0 unchanged. You can import the same file again to save the rest. Nobody will be added twice.',
    { timeout: 60_000 },
  );
  await expect(page.getByRole('alert')).toContainText('Check your internet connection');
  expect(commits).toBeGreaterThan(2);
  expect(await savedAddresses()).toHaveLength(125);

  await page.unroute(/documents:commit/);
  await importButton(page).click();
  await expect(result(page)).toHaveText('Import finished: 75 added, 0 updated, 125 unchanged.', {
    timeout: 40_000,
  });
  await expect(page.getByRole('alert')).toHaveCount(0);
  const addresses = await savedAddresses();
  expect(addresses).toHaveLength(200);
  expect(new Set(addresses).size).toBe(200);
  expect(await saved('unsubscribeLinks')).toHaveLength(200);

  // The Firestore library itself asks for this picture after a lost connection. It stays blocked.
  const others = outsideRequests
    .splice(0)
    .filter((url) => !url.startsWith('https://www.google.com/images/cleardot.gif?'));
  expect(others).toEqual([]);
});

test('EC-010 AC-2, AC-3: the same file after a new address and an unsubscribe adds nobody, and she stays blocked', async ({
  page,
}) => {
  await signIn(page);
  await openImport(page);
  const file = ['Email,First name,Status', 'ana@example.com,Ana,Subscribed'];
  await choose(page, file);
  await importButton(page).click();
  await expect(result(page)).toHaveText('Import finished: 1 added, 0 updated, 0 unchanged.');

  await openCustomer(page, 'ana@example.com');
  await page.getByRole('link', { name: 'Edit or delete' }).click();
  await page.getByLabel('Email address').fill('ana.new@example.com');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('definition').last()).toHaveText('ana.new@example.com');
  await page.getByRole('button', { name: 'Unsubscribe', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Unsubscribe' }).click();
  await expect(labels(page)).toHaveText([`Unsubscribed on ${today()}`, BLOCKED]);
  const before = await everythingSaved();
  // One customer with one link, and a block for each of her two addresses.
  expect(before.map(({ length }) => length)).toEqual([1, 1, 2]);

  await page.getByRole('link', { name: 'Back to Customers' }).click();
  await openImport(page);
  await choose(page, file);
  await importButton(page).click();
  await expect(result(page)).toHaveText('Import finished: 0 added, 0 updated, 1 unchanged.');
  expect(await everythingSaved()).toEqual(before);
  expect(await savedAddresses()).toEqual(['ana.new@example.com']);

  await page.getByRole('link', { name: 'Back to Customers' }).click();
  await expect(customers(page)).toHaveCount(1);
  await openCustomer(page, 'ana.new@example.com');
  await expect(labels(page)).toHaveText([`Unsubscribed on ${today()}`, BLOCKED]);
});

test('EC-010 AC-5: a warning about "Unsubscribed" in another column fits a narrow phone, and choosing that column blocks her', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page);
  await openImport(page);
  const long = 'SMS'.repeat(40);
  await choose(page, [
    `Email,Status,${long},<b>Notes</b>`,
    'ana@example.com,Subscribed,Unsubscribed,',
    'mia@example.com,Subscribed,, UNSUBSCRIBED ',
    'zoe@example.com,Subscribed,Subscribed,',
  ]);
  const warning = page.getByText('in a column that is not chosen as the status');
  await expect(warning).toHaveText(
    `2 rows say “Unsubscribed” in a column that is not chosen as the status: “${long}”, “<b>Notes</b>”. This does not block anyone. If it is about emails, choose that column as the status or correct the file.`,
  );
  await expect(importButton(page)).toHaveAccessibleDescription(/^2 rows say “Unsubscribed”/);
  const overflow = () =>
    page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
  expect(await overflow()).toBeLessThanOrEqual(0);
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  expect(await overflow()).toBeLessThanOrEqual(0);

  await importButton(page).click();
  await expect(result(page)).toHaveText('Import finished: 3 added, 0 updated, 0 unchanged.');
  expect(await saved('suppressions')).toEqual([]);

  await page.getByRole('combobox', { name: 'Status', exact: true }).selectOption(long);
  await expect(warning).toContainText('1 row says “Unsubscribed”');
  await expect(warning).toContainText('status: “<b>Notes</b>”.');
  await importButton(page).click();
  await expect(result(page)).toHaveText('Import finished: 0 added, 1 updated, 2 unchanged.');
  expect(await saved('suppressions')).toHaveLength(1);
  await openCustomer(page, 'ana@example.com');
  await expect(labels(page)).toHaveText([`Unsubscribed on ${today()}`, BLOCKED]);
});

test('EC-010: closing the page during the import asks first, and afterwards it does not', async ({
  page,
}) => {
  await signIn(page);
  await openImport(page);
  await choose(page, many);
  const release = Promise.withResolvers<void>();
  await page.route(/documents:commit/, async (route) => {
    await release.promise;
    await route.continue();
  });
  await importButton(page).click();
  await expect(result(page)).toHaveText(
    'Importing… 0 of 200 addresses are done. Keep this page open.',
  );
  await expect(input(page)).toBeDisabled();

  const question = page.waitForEvent('dialog');
  await page.close({ runBeforeUnload: true });
  const dialog = await question;
  expect(dialog.type()).toBe('beforeunload');
  await dialog.dismiss();

  // She stayed, so the import continues.
  release.resolve();
  await expect(result(page)).toHaveText('Import finished: 200 added, 0 updated, 0 unchanged.', {
    timeout: 20_000,
  });
  expect(await savedAddresses()).toHaveLength(200);
  await expect(input(page)).toBeEnabled();

  let questions = 0;
  page.on('dialog', async (another) => {
    questions += 1;
    await another.accept();
  });
  const closed = page.waitForEvent('close');
  await page.close({ runBeforeUnload: true });
  await closed;
  expect(questions).toBe(0);
});
