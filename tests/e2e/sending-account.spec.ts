import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { expect, test } from './support/test.ts';

const DATABASE = `http://${FIRESTORE.host}:${FIRESTORE.port}`;
const DOCUMENTS = `${DATABASE}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const ADMIN = { Authorization: 'Bearer owner' };
const FIRST = 'ana@example.com';
const SECOND = 'shop@example.com';
const MARK = 'Sends your emails';
const CONFIRM = 'Send from this account';
const LIMIT =
  'The daily limit does not start again, because it counts the emails of all accounts together.';
const OFFLINE =
  'The Email Console could not be reached. Check your internet connection and try again.';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const idOf = (email: string) => createHash('sha256').update(email).digest('hex');
/** Writes an entry as the cloud job does, past the security rules. */
const put = async (path: string, fields: object) => {
  const response = await fetch(`${DOCUMENTS}/${path}`, {
    method: 'PATCH',
    headers: { ...ADMIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields }),
  });
  expect(response.status).toBe(200);
};
/** An account that ran this many milliseconds ago. */
const connect = (email: string, age = 0) =>
  put(`senders/${idOf(email)}`, {
    email: { stringValue: email },
    lastRunAt: { timestampValue: new Date(Date.now() - age).toISOString() },
    emailsLeft: { integerValue: '100' },
  });
const preselect = (email: string) =>
  put('settings/sender', { senderId: { stringValue: idOf(email) } });
/** A campaign of which 4 emails are done in different ways. */
const campaign = (id: string, status: string, total: number) => {
  const counts = { total, sent: 1, failed: 1, uncertain: 1, skipped: 1 };
  const fields = Object.fromEntries(
    Object.entries(counts).map(([name, value]) => [name, { integerValue: String(value) }]),
  );
  return put(`campaigns/${id}`, {
    status: { stringValue: status },
    counts: { mapValue: { fields } },
  });
};
/** Reads the database itself, so that a wrong screen cannot hide a wrong choice. */
const storedChoice = async () => {
  const response = await fetch(`${DOCUMENTS}/settings/sender`, { headers: ADMIN });
  if (response.status === 404) return undefined;
  expect(response.status).toBe(200);
  return ((await response.json()) as { fields: unknown }).fields;
};
const choiceOf = (email: string) => ({ senderId: { stringValue: idOf(email) } });

const section = (page: Page) => page.getByRole('region', { name: 'Sending account' });
const rows = (page: Page) =>
  section(page).getByRole('list', { name: 'Connected Gmail accounts' }).getByRole('listitem');
const chooseButton = (page: Page, email: string) =>
  section(page).getByRole('button', { name: `Choose ${email}`, exact: true });
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Send from this account?' });
const confirm = (page: Page) =>
  dialog(page).getByRole('button', { name: CONFIRM, exact: true }).click();
const signIn = async (page: Page) => {
  await page.goto('/#/settings');
  await page.getByLabel('Email address').fill('owner@example.com');
  await page.getByRole('button', { name: 'Sign in for testing' }).click();
  await expect(section(page)).toBeVisible();
};
/** The accounts in their order, and which of them has the mark. */
const expectMarked = async (page: Page, accounts: string[], marked?: string) => {
  await expect(rows(page)).toHaveCount(accounts.length);
  for (const [index, email] of accounts.entries()) {
    await expect(rows(page).nth(index)).toContainText(email);
    await expect(rows(page).nth(index).getByText(MARK, { exact: true })).toHaveCount(
      email === marked ? 1 : 0,
    );
  }
};
const expectNoSidewaysScroll = async (page: Page) => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
};

test('EC-042 AC-1: only the chosen account is marked, also after a reload', async ({ page }) => {
  await connect(FIRST);
  await connect(SECOND);
  await signIn(page);
  // Nothing is chosen by itself.
  await expectMarked(page, [FIRST, SECOND]);
  await expect(section(page)).toContainText('No sending account is chosen');
  expect(await storedChoice()).toBeUndefined();

  for (const email of [FIRST, SECOND]) {
    await chooseButton(page, email).click();
    await expect(dialog(page)).toContainText(`Your emails will come from ${email}.`);
    await confirm(page);
    await expect(dialog(page)).toHaveCount(0);
    await expectMarked(page, [FIRST, SECOND], email);
    await expect(section(page)).not.toContainText('No sending account is chosen');
    expect(await storedChoice()).toEqual(choiceOf(email));
  }
  await page.reload();
  await expectMarked(page, [FIRST, SECOND], SECOND);
  await expect(chooseButton(page, SECOND)).toHaveCount(0);
  await expect(chooseButton(page, FIRST)).toBeVisible();
});

test('EC-042 AC-1: works with the keyboard, and cancelling changes nothing', async ({ page }) => {
  await connect(FIRST);
  await connect(SECOND);
  await preselect(FIRST);
  await signIn(page);
  await chooseButton(page, SECOND).press('Enter');
  await expect(dialog(page).getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(chooseButton(page, SECOND)).toBeFocused();
  await expectMarked(page, [FIRST, SECOND], FIRST);
  expect(await storedChoice()).toEqual(choiceOf(FIRST));

  await page.keyboard.press('Enter');
  await dialog(page).getByRole('button', { name: CONFIRM }).press('Enter');
  const message = section(page).getByRole('status');
  await expect(message).toHaveText(`Your emails now come from ${SECOND}.`);
  // The pressed button is gone, so the keyboard continues at the message.
  await expect(message).toBeFocused();
  await expectMarked(page, [FIRST, SECOND], SECOND);
});

test('EC-042 AC-1: the last choice wins when two screens choose', async ({ page, context }) => {
  await connect(FIRST);
  await connect(SECOND);
  await signIn(page);
  await expectMarked(page, [FIRST, SECOND]);
  const other = await context.newPage();
  await other.goto('/#/settings');
  await expectMarked(other, [FIRST, SECOND]);

  await chooseButton(page, FIRST).click();
  await expect(dialog(page)).toBeVisible();
  await chooseButton(other, SECOND).click();
  await confirm(other);
  await expectMarked(other, [FIRST, SECOND], SECOND);
  await confirm(page);
  await expectMarked(page, [FIRST, SECOND], FIRST);
  expect(await storedChoice()).toEqual(choiceOf(FIRST));
  await other.reload();
  await expectMarked(other, [FIRST, SECOND], FIRST);
});

test('EC-042 AC-1: an account that stops responding while she decides is refused', async ({
  page,
}) => {
  await connect(FIRST);
  await connect(SECOND);
  await preselect(FIRST);
  await signIn(page);
  await chooseButton(page, SECOND).click();
  await expect(dialog(page)).toBeVisible();
  await connect(SECOND, 61 * MINUTE);
  await confirm(page);
  const alert = section(page).getByRole('alert');
  await expect(alert).toHaveText(
    'This account was not chosen, because it is not responding any more.',
  );
  await expect(alert).toBeFocused();
  await expectMarked(page, [FIRST, SECOND], FIRST);
  await expect(rows(page).nth(1)).toContainText('Not responding');
  await expect(chooseButton(page, SECOND)).toHaveCount(0);
  expect(await storedChoice()).toEqual(choiceOf(FIRST));
});

test('EC-042 AC-2: without an account it explains what to do and has no field', async ({
  page,
}) => {
  await signIn(page);
  await expect(section(page)).toContainText(
    'No Gmail account is connected, so nothing can be sent.',
  );
  await expect(section(page)).toContainText('connects an account once, by hand');
  await expect(section(page).locator('input, textarea, select, button')).toHaveCount(0);
  await expect(section(page).locator('[contenteditable]')).toHaveCount(0);
  await expect(page.locator('input[type=password]')).toHaveCount(0);
  await expect(page.getByLabel(/password|token|gmail/i)).toHaveCount(0);
});

for (const [count, text] of [
  [6, `6 emails are still waiting to be sent. These 6 will also come from ${SECOND}.`],
  [1, `1 email is still waiting to be sent. It will also come from ${SECOND}.`],
] as const) {
  test(`EC-042 AC-6: the confirmation explains ${count} remaining`, async ({ page }) => {
    await connect(FIRST);
    await connect(SECOND);
    await preselect(FIRST);
    await campaign('one', 'running', count + 4);
    await campaign('two', 'finished', 104);
    await signIn(page);
    await chooseButton(page, SECOND).click();
    await expect(dialog(page)).toContainText(text);
    await expect(dialog(page)).toContainText(LIMIT);
  });
}

test('EC-042 AC-6: says nothing about 0 remaining, and adds up several campaigns', async ({
  page,
}) => {
  await connect(FIRST);
  await connect(SECOND);
  await preselect(FIRST);
  await campaign('one', 'running', 4);
  await signIn(page);
  await chooseButton(page, SECOND).click();
  await expect(dialog(page)).toContainText(`Your emails will come from ${SECOND}.`);
  await expect(dialog(page)).not.toContainText(/waiting|daily limit/);
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();

  // The number is read again each time she asks.
  await campaign('one', 'running', 10);
  await campaign('two', 'running', 9);
  await chooseButton(page, SECOND).click();
  await expect(dialog(page)).toContainText('These 11 will also come from');
});

test('EC-042: a silent choice stays with a warning, and old accounts are hidden', async ({
  page,
}) => {
  await connect(FIRST, 40 * DAY);
  await connect('old@example.com', 40 * DAY);
  await connect(SECOND);
  await preselect(FIRST);
  await signIn(page);
  await expectMarked(page, [FIRST, SECOND], FIRST);
  await expect(rows(page).nth(0)).toContainText('Not responding');
  await expect(section(page)).toContainText('The chosen sending account is not responding');
  await expect(section(page)).not.toContainText('old@example.com');
});

test('EC-042: a lost connection is explained while loading, asking and confirming', async ({
  page,
  outsideRequests,
}) => {
  test.setTimeout(240_000);
  // The Firestore library waits longer after each failure.
  const slowly = { timeout: 40_000 };
  const block = () => page.route(`${DATABASE}/**`, (route) => route.abort('internetdisconnected'));
  const unblock = () => page.unroute(`${DATABASE}/**`);
  await connect(FIRST);
  await connect(SECOND);
  await preselect(FIRST);
  await signIn(page);
  await expectMarked(page, [FIRST, SECOND], FIRST);

  // Leaving the screen and coming back loads the accounts again.
  await page.getByRole('link', { name: 'Customers', exact: true }).click();
  await expect(section(page)).toHaveCount(0);
  await block();
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('main').getByRole('alert')).toHaveText(OFFLINE, slowly);
  await unblock();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(rows(page)).toHaveCount(2, slowly);

  await block();
  await chooseButton(page, SECOND).click();
  await expect(section(page).getByRole('alert')).toHaveText(OFFLINE, slowly);
  await expect(dialog(page)).toHaveCount(0);
  await unblock();
  await chooseButton(page, SECOND).click();
  await expect(dialog(page)).toBeVisible(slowly);
  await expect(section(page).getByRole('alert')).toHaveCount(0);

  await block();
  await confirm(page);
  await expect(dialog(page).getByRole('alert')).toHaveText(OFFLINE, slowly);
  await unblock();
  expect(await storedChoice()).toEqual(choiceOf(FIRST));
  await confirm(page);
  await expect(dialog(page)).toHaveCount(0, slowly);
  await expectMarked(page, [FIRST, SECOND], SECOND);
  expect(await storedChoice()).toEqual(choiceOf(SECOND));

  // The Firestore library itself asks for this picture after a lost connection. It stays blocked.
  const others = outsideRequests
    .splice(0)
    .filter((url) => !url.startsWith('https://www.google.com/images/cleardot.gif?'));
  expect(others).toEqual([]);
});

test('EC-042: a very long address or HTML does not break the page', async ({ page }) => {
  const long = `${'w'.repeat(242)}@example.com`;
  const html = '<b>ana</b>@example.com';
  await connect(long);
  await connect(html);
  await campaign('one', 'running', 10);
  await signIn(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  await expectMarked(page, [html, long]);
  await expect(section(page).locator('b')).toHaveCount(0);
  await expectNoSidewaysScroll(page);

  await chooseButton(page, long).click();
  await expect(dialog(page)).toContainText(`These 6 will also come from ${long}.`);
  await expectNoSidewaysScroll(page);
  expect(await dialog(page).evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
  await confirm(page);
  await expectMarked(page, [html, long], long);
  await expectNoSidewaysScroll(page);
});
