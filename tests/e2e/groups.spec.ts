import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { expect, test } from './support/test.ts';

const OWNER = 'owner@example.com';
const ANA = 'ana@example.com';
const MIA = 'mia@example.com';
const LOYAL = 'Loyal customers';
const SUMMER = 'Summer guests';
const ROOT = `projects/${PROJECT_ID}/databases/(default)/documents`;
const DOCUMENTS = `http://${FIRESTORE.host}:${FIRESTORE.port}/v1/${ROOT}`;
const ADMIN = { Authorization: 'Bearer owner' };

interface Value {
  stringValue?: string;
  arrayValue?: { values?: Value[] };
}
interface Saved {
  name: string;
  fields: Record<string, Value>;
}
/** Reads the database itself, so that a wrong screen cannot hide a wrong record. */
const saved = async (name: string): Promise<Saved[]> => {
  const all: Saved[] = [];
  let next = '';
  do {
    const address = `${DOCUMENTS}/${name}?pageSize=100&pageToken=${encodeURIComponent(next)}`;
    const response = await fetch(address, { headers: ADMIN });
    expect(response.status).toBe(200);
    const page = (await response.json()) as { documents?: Saved[]; nextPageToken?: string };
    all.push(...(page.documents ?? []));
    next = page.nextPageToken ?? '';
  } while (next);
  return all;
};
const savedNames = async () =>
  (await saved('groups')).map(({ fields }) => fields['name']!.stringValue).sort();
/** The group IDs of each customer, by address. */
const memberships = async () =>
  Object.fromEntries(
    (await saved('customers')).map(({ fields }) => [
      fields['email']!.stringValue!,
      (fields['groupIds']?.arrayValue?.values ?? []).map(({ stringValue }) => stringValue),
    ]),
  );

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const groupRows = (page: Page) => page.getByRole('list', { name: 'Groups' }).getByRole('listitem');
const customerRows = (page: Page) =>
  page.getByRole('list', { name: 'Customers' }).getByRole('listitem');
const box = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true });
const menu = (page: Page, name: string) =>
  page.getByRole('navigation').getByRole('link', { name, exact: true }).click();
const confirm = (page: Page, name: string) =>
  page.getByRole('dialog').getByRole('button', { name, exact: true }).click();

const signIn = async (page: Page) => {
  await page.goto('/#/groups');
  await page.getByLabel('Email address').fill(OWNER);
  await button(page, 'Sign in for testing').click();
  await expect(button(page, 'Create group')).toBeVisible();
};
const create = async (page: Page, name: string) => {
  await page.getByLabel('Group name').fill(name);
  await button(page, 'Create group').click();
};
const created = async (page: Page, name: string) => {
  await create(page, name);
  await expect(page.getByRole('status')).toHaveText(`${name} was created.`);
};
const addCustomer = async (page: Page, email: string, firstName: string) => {
  await menu(page, 'Customers');
  await page.getByLabel('First name (optional)').fill(firstName);
  await page.getByLabel('Email address').fill(email);
  await button(page, 'Add customer').click();
  await expect(page.getByRole('status')).toHaveText(`${firstName} was added.`);
};
const openCustomer = async (page: Page, email: string) => {
  await menu(page, 'Customers');
  await customerRows(page).getByRole('link', { name: email }).click();
  await expect(page.getByRole('definition').last()).toHaveText(email);
};
const choose = async (page: Page, name: string) => {
  await box(page, name).click();
  await expect(box(page, name)).toBeChecked();
  await expect(box(page, name)).toHaveAttribute('aria-disabled', 'false');
};
const openGroup = async (page: Page, name: string) => {
  await menu(page, 'Groups');
  await groupRows(page).getByRole('link', { name }).click();
  await expect(page.getByRole('heading', { level: 2, name, exact: true })).toBeVisible();
};
/** Passes on the first save, but never its reply. */
const loseOneReply = async (page: Page) => {
  const state = { lost: 0 };
  await page.route(/documents:commit/, async (route) => {
    if (route.request().method() !== 'POST' || state.lost > 0) return route.continue();
    state.lost += 1;
    await route.fetch();
    await route.abort('connectionreset');
  });
  return state;
};

test('EC-011 AC-1, AC-4: a new group is listed with 0 customers, and its name is then taken', async ({
  page,
}) => {
  await signIn(page);
  await expect(page.getByText('There are no groups yet.')).toBeVisible();
  await created(page, LOYAL);
  await expect(groupRows(page)).toHaveText([`${LOYAL}0 customers`]);
  await page.reload();
  await expect(groupRows(page)).toHaveText([`${LOYAL}0 customers`]);

  await create(page, ' loyal CUSTOMERS ');
  await expect(page.getByRole('alert')).toHaveText('There is already a group with this name.');
  await create(page, '   ');
  await expect(page.getByRole('alert')).toHaveText('Please type a name for the group.');
  await create(page, 'é'.repeat(61));
  await expect(page.getByRole('alert')).toHaveText('A group name can have up to 60 characters.');
  expect(await savedNames()).toEqual([LOYAL]);

  // The database counts the longest accented name the same way as the app.
  await created(page, 'é'.repeat(60));
  const html = `<img src=x onerror="document.title='hacked'">`;
  await created(page, html);
  await page.reload();
  await expect(groupRows(page)).toHaveCount(3);
  await expect(groupRows(page).filter({ hasText: html })).toHaveText(`${html}0 customers`);
  await expect(page).toHaveTitle(/Groups/);
});

test('EC-011 AC-2, AC-3, AC-5: Ana is in two groups, one is renamed, and deleting it keeps the customers', async ({
  page,
}) => {
  await signIn(page);
  await created(page, SUMMER);
  await created(page, LOYAL);
  await addCustomer(page, MIA, 'Mia');
  await addCustomer(page, ANA, 'Ana');

  // AC-2
  await openCustomer(page, ANA);
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await choose(page, LOYAL);
  await choose(page, SUMMER);
  await page.reload();
  await expect(groupRows(page)).toHaveText([LOYAL, SUMMER]);
  await expect(box(page, LOYAL)).toBeChecked();
  await expect(box(page, SUMMER)).toBeChecked();
  await menu(page, 'Groups');
  await expect(groupRows(page)).toHaveText([`${LOYAL}1 customer`, `${SUMMER}1 customer`]);

  // AC-3
  await openGroup(page, LOYAL);
  await expect(customerRows(page)).toHaveText([`Ana${ANA}`]);
  await page.getByLabel('Group name').fill('Zoë’s regulars');
  await button(page, 'Rename').click();
  await expect(page.getByRole('status')).toHaveText('The group is now called Zoë’s regulars.');
  await page.reload();
  await expect(page.getByRole('heading', { level: 2 }).first()).toHaveText('Zoë’s regulars');
  await expect(customerRows(page)).toHaveText([`Ana${ANA}`]);
  await openCustomer(page, ANA);
  await expect(groupRows(page)).toHaveText([SUMMER, 'Zoë’s regulars']);
  await expect(box(page, 'Zoë’s regulars')).toBeChecked();
  await menu(page, 'Groups');
  await expect(groupRows(page)).toHaveText([`${SUMMER}1 customer`, 'Zoë’s regulars1 customer']);

  // AC-5
  await openCustomer(page, MIA);
  await choose(page, 'Zoë’s regulars');
  await openGroup(page, 'Zoë’s regulars');
  await expect(page.getByText('2 customers', { exact: true })).toBeVisible();
  await button(page, 'Delete group').click();
  await expect(page.getByRole('dialog')).toContainText('Its customers are not deleted.');
  await confirm(page, 'Cancel');
  expect(await savedNames()).toEqual([SUMMER, 'Zoë’s regulars']);
  await button(page, 'Delete group').click();
  await confirm(page, 'Delete');
  await expect(groupRows(page)).toHaveText([`${SUMMER}1 customer`]);

  const [summer] = await saved('groups');
  const summerId = summer!.name.split('/').at(-1);
  expect(await memberships()).toEqual({ [ANA]: [summerId], [MIA]: [] });
  await menu(page, 'Customers');
  await expect(customerRows(page)).toHaveText([`Ana${ANA}`, `Mia${MIA}`]);
  await openCustomer(page, ANA);
  await expect(groupRows(page)).toHaveText([SUMMER]);
  await expect(box(page, SUMMER)).toBeChecked();
  await openCustomer(page, MIA);
  await expect(box(page, SUMMER)).not.toBeChecked();
});

test('EC-011 AC-6: a delete that stops halfway can be finished', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  await created(page, LOYAL);
  const groupId = (await saved('groups'))[0]!.name.split('/').at(-1)!;
  const text = (stringValue: string) => ({ stringValue });
  const writes = Array.from({ length: 300 }, (_, number) => {
    const email = `c${number}@example.com`;
    const id = createHash('sha256').update(email).digest('hex');
    return {
      update: {
        name: `${ROOT}/customers/${id}`,
        fields: {
          email: text(email),
          firstName: text(''),
          lastName: text(''),
          firstNameLower: text(''),
          lastNameLower: text(''),
          linkCode: text(number.toString(16).padStart(32, '0')),
          createdAt: { timestampValue: '2026-01-05T09:00:00Z' },
          groupIds: { arrayValue: { values: [text(groupId)] } },
        },
      },
    };
  });
  const response = await fetch(`${DOCUMENTS}:commit`, {
    method: 'POST',
    headers: ADMIN,
    body: JSON.stringify({ writes }),
  });
  expect(response.status).toBe(200);

  await openGroup(page, LOYAL);
  await expect(page.getByText('300 customers', { exact: true })).toBeVisible();
  let commits = 0;
  await page.route(/documents:commit/, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    commits += 1;
    if (commits === 1) return route.continue();
    await route.fulfill({
      status: 403,
      headers: {
        'access-control-allow-origin': new URL(page.url()).origin,
        'access-control-allow-credentials': 'true',
      },
      json: { error: { code: 403, message: 'Refused.', status: 'PERMISSION_DENIED' } },
    });
  });
  await button(page, 'Delete group').click();
  await confirm(page, 'Delete');
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible({ timeout: 20_000 });
  await confirm(page, 'Cancel');
  await expect(page.getByText('50 customers', { exact: true })).toBeVisible();

  await page.unroute(/documents:commit/);
  await button(page, 'Delete group').click();
  await confirm(page, 'Delete');
  await expect(page.getByText('There are no groups yet.')).toBeVisible({ timeout: 20_000 });
  const left = Object.values(await memberships());
  expect(left).toHaveLength(300);
  expect(left.flat()).toEqual([]);
});

test('EC-011: the longest names fit a narrow phone with large text', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page);
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  const overflow = (selector: string) =>
    page.locator(selector).evaluate((element) => element.scrollWidth - element.clientWidth);
  const name = 'W'.repeat(60);
  await created(page, name);
  expect(await overflow('html')).toBeLessThanOrEqual(0);
  await addCustomer(page, ANA, 'Ana');
  await openCustomer(page, ANA);
  await choose(page, name);
  expect(await overflow('html')).toBeLessThanOrEqual(0);
  await openGroup(page, name);
  expect(await overflow('html')).toBeLessThanOrEqual(0);
  await button(page, 'Delete group').click();
  expect(await overflow('dialog')).toBeLessThanOrEqual(0);
});

test('EC-011: a rename and a delete whose replies are lost still succeed', async ({ page }) => {
  await signIn(page);
  await created(page, LOYAL);
  await openGroup(page, LOYAL);
  const rename = await loseOneReply(page);
  await page.getByLabel('Group name').fill('Regulars');
  await button(page, 'Rename').click();
  await expect(page.getByRole('status')).toHaveText('The group is now called Regulars.', {
    timeout: 20_000,
  });
  expect(rename.lost).toBe(1);
  await page.unroute(/documents:commit/);
  const remove = await loseOneReply(page);
  await button(page, 'Delete group').click();
  await confirm(page, 'Delete');
  await expect(page.getByText('There are no groups yet.')).toBeVisible({ timeout: 20_000 });
  expect(remove.lost).toBe(1);
  expect(await saved('groups')).toEqual([]);
  expect(await saved('groupNames')).toEqual([]);
});

test('EC-011 AC-1: a new group is listed when the reply to creating it is lost', async ({
  page,
}) => {
  await signIn(page);
  const reply = await loseOneReply(page);
  await create(page, LOYAL);
  const answer = page.getByRole('main').locator('form [role="status"], form [role="alert"]');
  await expect(answer).toBeVisible({ timeout: 20_000 });
  expect(reply.lost).toBe(1);
  expect(await savedNames()).toEqual([LOYAL]);
  // The library tries again. The name is then in use, but by this very group.
  await expect(answer).toHaveText(`${LOYAL} was created.`);
  await expect(groupRows(page)).toHaveText([`${LOYAL}0 customers`]);
});
