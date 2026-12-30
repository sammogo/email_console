import type { Page } from '@playwright/test';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { expect, test } from './support/test.ts';

const OWNER = 'owner@example.com';
const DATABASE = `http://${FIRESTORE.host}:${FIRESTORE.port}`;
const DOCUMENTS = `${DATABASE}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

interface Saved {
  name: string;
  fields: Record<string, { stringValue?: string; arrayValue?: { values: object[] } }>;
}
/** Reads the database itself, so that a wrong screen cannot hide a wrong record. */
const saved = async (name: string): Promise<Saved[]> => {
  const response = await fetch(`${DOCUMENTS}/${name}`, {
    headers: { Authorization: 'Bearer owner' },
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { documents?: Saved[] }).documents ?? [];
};
/** One customer, and one link entry that has her link code and leads only to her. */
const expectOnlyAna = async () => {
  const customers = await saved('customers');
  expect(customers).toHaveLength(1);
  expect(customers[0]!.fields).toMatchObject({
    email: { stringValue: 'ana@example.com' },
    firstName: { stringValue: 'Ana' },
  });
  const links = await saved('unsubscribeLinks');
  expect(links).toHaveLength(1);
  expect(links[0]!.name.split('/').at(-1)).toBe(customers[0]!.fields['linkCode']!.stringValue);
  expect(links[0]!.fields['customerIds']!.arrayValue!.values).toEqual([
    { stringValue: customers[0]!.name.split('/').at(-1) },
  ]);
};

const signIn = async (page: Page) => {
  await page.goto('/#/customers');
  await page.getByLabel('Email address').fill(OWNER);
  await page.getByRole('button', { name: 'Sign in for testing' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Customers');
  await expect(addButton(page)).toBeVisible();
};
const addButton = (page: Page) => page.getByRole('button', { name: 'Add customer' });
const rows = (page: Page) => page.getByRole('list', { name: 'Customers' }).getByRole('listitem');
const fill = async (page: Page, email: string, firstName = '', lastName = '') => {
  await page.getByLabel('First name (optional)').fill(firstName);
  await page.getByLabel('Last name (optional)').fill(lastName);
  await page.getByLabel('Email address').fill(email);
};
const add = async (page: Page, email: string, firstName = '', lastName = '') => {
  await fill(page, email, firstName, lastName);
  await addButton(page).click();
};
const expectNoSidewaysScroll = async (page: Page) => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
};

test('EC-004 AC-6: a second customer with the same address is refused with a link', async ({
  page,
}) => {
  await signIn(page);
  await expect(page.getByText(/^There are no customers yet/)).toBeVisible();
  await add(page, 'ana@example.com', 'Ana', 'Lopez');
  await expect(page.getByRole('status')).toHaveText('Ana Lopez was added.');
  await expect(rows(page)).toHaveText(['Ana Lopezana@example.com']);

  await add(page, 'ANA@example.com', 'Other');
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('already exists');
  await expect(rows(page)).toHaveText(['Ana Lopezana@example.com']);
  const customers = await saved('customers');
  expect(customers).toHaveLength(1);
  expect(customers[0]!.fields).toMatchObject({
    email: { stringValue: 'ana@example.com' },
    firstName: { stringValue: 'Ana' },
  });
  const links = await saved('unsubscribeLinks');
  expect(links).toHaveLength(1);
  expect(links[0]!.name.split('/').at(-1)).toBe(customers[0]!.fields['linkCode']!.stringValue);
  expect(links[0]!.fields['customerIds']!.arrayValue!.values).toEqual([
    { stringValue: customers[0]!.name.split('/').at(-1) },
  ]);

  await alert.getByRole('link').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Customer');
  await expect(page.getByRole('definition')).toHaveText(['Ana Lopez', 'ana@example.com']);
  await page.getByRole('link', { name: 'Back to Customers' }).click();
  await page.reload();
  await expect(page.getByText('1 customer', { exact: true })).toBeVisible();
  await expect(rows(page)).toHaveText(['Ana Lopezana@example.com']);
});

test('EC-004 AC-6: an address that another device added meanwhile is also refused', async ({
  page,
  context,
}) => {
  await signIn(page);
  const other = await context.newPage();
  await other.goto('/#/customers');
  await expect(addButton(other)).toBeVisible();
  await add(other, 'ana@example.com', 'Ana');
  await expect(other.getByRole('status')).toHaveText('Ana was added.');

  await add(page, 'ANA@example.com', 'Other');
  await page.getByRole('alert').getByRole('link').click();
  await expect(page.getByRole('definition')).toHaveText(['Ana', 'ana@example.com']);
  expect(await saved('customers')).toHaveLength(1);
});

test('EC-004: names stay as typed after a reload, and a quick double press adds once', async ({
  page,
}) => {
  await signIn(page);
  const name = `Zoë <img src=x onerror="document.title='hacked'">`;
  await fill(page, 'zoe@example.com', name, "O'Neil & Söhne");
  await addButton(page).dblclick();
  const row = `${name} O'Neil & Söhnezoe@example.com`;
  await expect(page.getByRole('status')).toContainText('was added.');
  await expect(rows(page)).toHaveText([row]);
  await page.reload();
  await expect(rows(page)).toHaveText([row]);
  await expect(page).toHaveTitle(/Customers/);
  expect(await saved('customers')).toHaveLength(1);
});

test('EC-004: the longest names and address fit a narrow phone with large text', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page);
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  await expectNoSidewaysScroll(page);
  const email = 'a'.repeat(242) + '@example.com';
  await add(page, email, 'W'.repeat(100), 'M'.repeat(100));
  await expect(rows(page)).toHaveCount(1);
  await expectNoSidewaysScroll(page);
  await add(page, email);
  await page.getByRole('alert').getByRole('link').click();
  await expect(page.getByRole('definition').last()).toHaveText(email);
  await expectNoSidewaysScroll(page);
});

test('EC-004: a lost connection saves nothing now or later, and trying again works', async ({
  page,
  outsideRequests,
}) => {
  test.setTimeout(90_000);
  await signIn(page);
  const lines: string[] = [];
  page.on('console', (line) => lines.push(line.text()));
  await page.route(`${DATABASE}/**`, (route) => route.abort('internetdisconnected'));
  await add(page, 'ana@example.com', 'Ana');
  await expect(page.getByRole('alert')).toContainText('internet connection', { timeout: 40_000 });
  await expect(page.getByLabel('Email address')).toHaveValue('ana@example.com');
  expect(lines.join('\n')).not.toContain('ana@example.com');

  await page.unroute(`${DATABASE}/**`);
  await page.waitForTimeout(2000);
  expect(await saved('customers')).toEqual([]);
  await addButton(page).click();
  await expect(page.getByRole('status')).toHaveText('Ana was added.', { timeout: 40_000 });
  expect(await saved('customers')).toHaveLength(1);

  // The Firestore library itself asks for this picture after a lost connection. It stays blocked.
  const others = outsideRequests
    .splice(0)
    .filter((url) => !url.startsWith('https://www.google.com/images/cleardot.gif?'));
  expect(others).toEqual([]);
});

test('EC-004: when the reply to a save is lost, she is still saved only once', async ({ page }) => {
  await signIn(page);
  let lost = 0;
  await page.route(/documents:commit/, async (route) => {
    if (route.request().method() !== 'POST' || lost > 0) return route.continue();
    lost += 1;
    await route.fetch();
    await route.abort('connectionreset');
  });
  await add(page, 'ana@example.com', 'Ana');
  // The library tries again and finds her with the same link code, so she was saved (EC-010).
  await expect(page.getByRole('status')).toHaveText('Ana was added.', { timeout: 20_000 });
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByText('1 customer', { exact: true })).toBeVisible();
  await expect(rows(page)).toHaveText(['Anaana@example.com']);
  expect(lost).toBe(1);
  await expectOnlyAna();

  await page.reload();
  await expect(rows(page)).toHaveText(['Anaana@example.com']);
  // Adding her once more is a real duplicate.
  await add(page, 'ANA@example.com', 'Other');
  await page.getByRole('alert').getByRole('link').click();
  await expect(page.getByRole('definition')).toHaveText(['Ana', 'ana@example.com']);
  await expectOnlyAna();
});

test('EC-004 AC-6: when a reply is lost and another device was first, nobody is called added', async ({
  page,
  context,
}) => {
  await signIn(page);
  const other = await context.newPage();
  await other.goto('/#/customers');
  await expect(addButton(other)).toBeVisible();
  const statuses: number[] = [];
  await page.route(/documents:commit/, async (route) => {
    if (route.request().method() !== 'POST' || statuses.length > 0) return route.continue();
    // This device has already seen that nobody has the address.
    await add(other, 'ana@example.com', 'Ana');
    await expect(other.getByRole('status')).toHaveText('Ana was added.');
    statuses.push((await route.fetch()).status());
    await route.abort('connectionreset');
  });
  await add(page, 'ANA@example.com', 'Other');
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('already exists', { timeout: 20_000 });
  await expect(page.getByRole('status')).toHaveCount(0);
  expect(statuses).toEqual([409]);
  await expectOnlyAna();
  await alert.getByRole('link').click();
  await expect(page.getByRole('definition')).toHaveText(['Ana', 'ana@example.com']);
});

test('EC-004 AC-7: 120 saved customers open in pages of 50', async ({ page }) => {
  const writes = Array.from({ length: 120 }, (_, index) => ({
    update: {
      name: `projects/${PROJECT_ID}/databases/(default)/documents/customers/c${index}`,
      fields: {
        email: { stringValue: `c${index}@example.com` },
        firstName: { stringValue: '' },
        lastName: { stringValue: '' },
        linkCode: { stringValue: 'ab'.repeat(16) },
        // All at the same time, as after an import.
        createdAt: { timestampValue: '2026-01-05T09:00:00Z' },
      },
    },
  }));
  const response = await fetch(`${DOCUMENTS}:commit`, {
    method: 'POST',
    headers: { Authorization: 'Bearer owner' },
    body: JSON.stringify({ writes }),
  });
  expect(response.status).toBe(200);

  await signIn(page);
  await expect(page.getByText('120 customers')).toBeVisible();
  await expect(rows(page)).toHaveCount(50);
  const more = page.getByRole('button', { name: 'Show more' });
  await more.click();
  await expect(rows(page)).toHaveCount(100);
  await more.click();
  await expect(rows(page)).toHaveCount(120);
  await expect(more).toHaveCount(0);
  expect(new Set(await rows(page).allTextContents()).size).toBe(120);
});
