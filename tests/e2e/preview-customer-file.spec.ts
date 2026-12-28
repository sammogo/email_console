import type { Page } from '@playwright/test';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { expect, test } from './support/test.ts';

const OWNER = 'owner@example.com';
const DOCUMENTS = `http://${FIRESTORE.host}:${FIRESTORE.port}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const HEADINGS = ['Row', 'Email address', 'First name', 'Last name', 'Status'];

/** Reads the database itself, so that a wrong screen cannot hide a wrong record. */
const saved = async (name: string): Promise<unknown[]> => {
  const response = await fetch(`${DOCUMENTS}/${name}`, {
    headers: { Authorization: 'Bearer owner' },
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { documents?: unknown[] }).documents ?? [];
};
const everythingSaved = () =>
  Promise.all(['customers', 'unsubscribeLinks', 'suppressions'].map(saved));

const input = (page: Page) => page.getByLabel('Customer file (CSV)');
const select = (page: Page, name: string) => page.getByRole('combobox', { name, exact: true });
const problems = (page: Page) =>
  page.getByRole('list', { name: 'Rows with a problem' }).getByRole('listitem');
const customers = (page: Page) =>
  page.getByRole('list', { name: 'Customers' }).getByRole('listitem');
const table = (page: Page) =>
  page
    .getByRole('row')
    .evaluateAll((rows) =>
      rows.map((row) => [...row.children].map(({ textContent }) => textContent)),
    );
const signIn = async (page: Page) => {
  await page.goto('/#/customers');
  await page.getByLabel('Email address').fill(OWNER);
  await page.getByRole('button', { name: 'Sign in for testing' }).click();
  await expect(page.getByRole('button', { name: 'Add customer' })).toBeVisible();
};
const openCheck = async (page: Page) => {
  await page.getByRole('link', { name: 'Check a file with customers' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Check a customer file');
};

test('EC-008 AC-5, AC-6: shows 3 ready and 2 problem rows, and leaving saves and sends nothing', async ({
  page,
}) => {
  await signIn(page);
  await page.getByLabel('Email address').fill('first@example.com');
  await page.getByRole('button', { name: 'Add customer' }).click();
  await expect(customers(page)).toHaveText(['first@example.com']);
  const before = await everythingSaved();
  expect(before[0]).toHaveLength(1);

  const logged: string[] = [];
  page.on('console', (message) => logged.push(message.text()));
  const sent: string[] = [];
  page.on('request', (request) => sent.push(`${request.url()} ${request.postData() ?? ''}`));

  await openCheck(page);
  await input(page).setInputFiles('tests/fixtures/customers-with-problems.csv');
  await expect(page.getByRole('status')).toHaveText('3 rows are ready. 2 rows have a problem.');
  await expect(problems(page)).toHaveText([
    'Row 3: There is no email address.',
    'Row 4: “ana@” is not a complete email address.',
  ]);
  expect(await table(page)).toEqual([
    HEADINGS,
    ['2', 'ana@example.com', 'Ana', 'Lopez, "Annie"', 'Subscribed'],
    ['5', 'zoe@example.org', 'Zoë', '<b>Núñez</b>', 'Unsubscribed'],
    ['6', 'mia@shop.test', 'Mia', '', ''],
  ]);

  await page.getByRole('link', { name: 'Back to Customers' }).click();
  await expect(customers(page)).toHaveText(['first@example.com']);
  await expect(page.getByText('1 customer', { exact: true })).toBeVisible();
  await page.reload();
  await expect(customers(page)).toHaveText(['first@example.com']);
  expect(await everythingSaved()).toEqual(before);
  const secrets = /zoe@example\.org|mia@shop\.test/;
  expect(sent.filter((text) => secrets.test(decodeURIComponent(text)))).toEqual([]);
  expect(logged.filter((text) => secrets.test(text))).toEqual([]);

  // The preview is gone as well.
  await openCheck(page);
  await expect(page.getByRole('table')).toHaveCount(0);
});

test('EC-008 AC-4: the preview uses the columns that the owner chooses, also with equal headings', async ({
  page,
}) => {
  await signIn(page);
  await openCheck(page);
  await input(page).setInputFiles('tests/fixtures/unknown-headings.csv');
  await expect(page.getByRole('status')).toHaveText(
    'Choose the column that holds the email addresses.',
  );
  await expect(page.getByRole('table')).toHaveCount(0);

  await select(page, 'Email address').selectOption('Kontakt (column 3)');
  await select(page, 'First name').selectOption('Rufname');
  await select(page, 'Last name').selectOption('Familie');
  await expect(page.getByRole('status')).toHaveText('2 rows are ready. 0 rows have a problem.');
  expect(await table(page)).toEqual([
    HEADINGS,
    ['2', 'ana@example.com', 'Ana', 'Lopez', ''],
    ['3', 'zoe@example.org', 'Zoë', 'Núñez', ''],
  ]);

  await select(page, 'Email address').selectOption('Kontakt (column 2)');
  await expect(page.getByRole('cell', { name: 'old-ana@example.com' })).toBeVisible();
  await select(page, 'Email address').selectOption('Familie');
  await expect(page.getByRole('status')).toHaveText('0 rows are ready. 2 rows have a problem.');
});

test('EC-008: the next file replaces the last message, and very long texts fit a narrow phone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page);
  await openCheck(page);
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  const overflow = () =>
    page.locator('html').evaluate((element) => element.scrollWidth - element.clientWidth);
  const choose = (buffer: Buffer) =>
    input(page).setInputFiles({ name: `${'n'.repeat(150)}.csv`, mimeType: 'text/csv', buffer });

  // "ë" in the older Windows text format.
  await choose(Buffer.from('Email,First name\nzoe@example.org,Zoë\n', 'latin1'));
  await expect(page.getByRole('alert')).toContainText('Some letters in this file could not be');
  await choose(Buffer.from(''));
  await expect(page.getByRole('alert')).toHaveText('This file is empty.');

  const long = `${'a'.repeat(240)}@example.com`;
  await choose(
    Buffer.from(
      `Email,First name,${'H'.repeat(300)}\n${long},${'W'.repeat(100)},x\n${'b'.repeat(300)},,\n`,
    ),
  );
  await expect(page.getByRole('status')).toHaveText('1 row is ready. 1 row has a problem.');
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(await overflow()).toBeLessThanOrEqual(0);
});
