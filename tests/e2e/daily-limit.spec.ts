import type { Page } from '@playwright/test';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { expect, test } from './support/test.ts';

const DATABASE = `http://${FIRESTORE.host}:${FIRESTORE.port}`;
const ENTRY = `${DATABASE}/v1/projects/${PROJECT_ID}/databases/(default)/documents/settings/sending`;
const ADMIN = { Authorization: 'Bearer owner' };
const WARNING =
  'Google documents only 100 emails a day for free Gmail accounts. With a higher limit, Google may stop sending earlier.';
const SAVED = 'The daily limit was saved.';
const REFUSED = 'Please type a whole number from 1 to 400, using only the digits 0 to 9.';
const OFFLINE =
  'The Email Console could not be reached. Check your internet connection and try again.';

/** Writes the entry past the security rules, so that it can also be damaged. */
const put = async (fields: object) => {
  const response = await fetch(ENTRY, {
    method: 'PATCH',
    headers: { ...ADMIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields }),
  });
  expect(response.status).toBe(200);
};
const limitOf = (limit: number) => ({ dailyLimit: { integerValue: String(limit) } });
/** Reads the database itself, so that a wrong screen cannot hide a wrong limit. */
const stored = async () => {
  const response = await fetch(ENTRY, { headers: ADMIN });
  if (response.status === 404) return undefined;
  expect(response.status).toBe(200);
  return ((await response.json()) as { fields: unknown }).fields;
};

const section = (page: Page) => page.getByRole('region', { name: 'Daily limit' });
const field = (page: Page) =>
  section(page).getByRole('textbox', { name: 'Emails per day', exact: true });
const messages = (page: Page) => section(page).getByRole('status');
const alert = (page: Page) => section(page).getByRole('alert');
const save = (page: Page) =>
  section(page).getByRole('button', { name: 'Save limit', exact: true }).click();
const signIn = async (page: Page) => {
  await page.goto('/#/settings');
  await page.getByLabel('Email address').fill('owner@example.com');
  await page.getByRole('button', { name: 'Sign in for testing' }).click();
  await expect(section(page)).toBeVisible();
};
const expectNoSidewaysScroll = async (page: Page) => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
};

test('EC-022 AC-4: changing 100 to 150 warns before saving, and 150 stays after a reload', async ({
  page,
}) => {
  await signIn(page);
  await expect(field(page)).toHaveValue('100');
  await expect(section(page)).toContainText('1,000 emails takes 10 days');
  await expect(messages(page)).toHaveCount(0);

  await field(page).fill('150');
  await expect(messages(page)).toHaveText([WARNING]);
  await expect(messages(page)).toBeVisible();
  await expect(section(page)).toContainText('1,000 emails takes 7 days');
  // Typing alone saves nothing.
  expect(await stored()).toBeUndefined();

  await save(page);
  await expect(messages(page)).toHaveText([WARNING, SAVED]);
  expect(await stored()).toEqual(limitOf(150));
  await page.reload();
  await expect(field(page)).toHaveValue('150');
  await expect(messages(page)).toHaveText([WARNING]);
});

test('EC-022 AC-4: there is no warning up to 100', async ({ page }) => {
  await put(limitOf(150));
  await signIn(page);
  await expect(messages(page)).toHaveText([WARNING]);
  await field(page).fill('101');
  await expect(messages(page)).toHaveText([WARNING]);
  await field(page).fill('100');
  await expect(messages(page)).toHaveCount(0);
  await field(page).press('Enter');
  await expect(messages(page)).toHaveText([SAVED]);
  expect(await stored()).toEqual(limitOf(100));
});

test('EC-022 AC-4: a wrong limit is refused and the saved one stays', async ({ page }) => {
  await put(limitOf(70));
  await signIn(page);
  await expect(field(page)).toHaveValue('70');
  for (const wrong of ['401', '0', '-5', '2.5', 'many', 'é', '<b>150</b>', '', '9'.repeat(500)]) {
    await field(page).fill(wrong);
    await expect(alert(page)).toHaveCount(0);
    await save(page);
    await expect(alert(page)).toHaveText(REFUSED);
    await expect(field(page)).toHaveValue(wrong);
    await expect(messages(page).filter({ hasText: SAVED })).toHaveCount(0);
    expect(await stored()).toEqual(limitOf(70));
  }
  await page.reload();
  await expect(field(page)).toHaveValue('70');

  // The app and the database agree on the lowest and the highest limit.
  for (const limit of [1, 400]) {
    await field(page).fill(String(limit));
    await save(page);
    await expect(messages(page).filter({ hasText: SAVED })).toHaveCount(1);
    expect(await stored()).toEqual(limitOf(limit));
  }
});

test('EC-022: a damaged limit is shown as 100', async ({ page }) => {
  await put({ dailyLimit: { stringValue: '150' } });
  await signIn(page);
  await expect(field(page)).toHaveValue('100');
  await expect(messages(page)).toHaveCount(0);
});

test('EC-022: the last limit wins when two screens save', async ({ page, context }) => {
  await signIn(page);
  await expect(field(page)).toHaveValue('100');
  const other = await context.newPage();
  await other.goto('/#/settings');
  await expect(field(other)).toHaveValue('100');

  await field(page).fill('80');
  await field(other).fill('90');
  await save(other);
  await expect(messages(other)).toHaveText([SAVED]);
  await save(page);
  await expect(messages(page)).toHaveText([SAVED]);
  expect(await stored()).toEqual(limitOf(80));
  await other.reload();
  await expect(field(other)).toHaveValue('80');
});

test('EC-022: a lost connection is explained while saving and loading, and never shows 100', async ({
  page,
  outsideRequests,
}) => {
  test.setTimeout(180_000);
  // The Firestore library waits longer after each failure.
  const slowly = { timeout: 40_000 };
  const block = () => page.route(`${DATABASE}/**`, (route) => route.abort('internetdisconnected'));
  const unblock = () => page.unroute(`${DATABASE}/**`);
  await put(limitOf(70));
  await signIn(page);
  await expect(field(page)).toHaveValue('70');

  await field(page).fill('80');
  await block();
  await save(page);
  await expect(alert(page)).toHaveText(OFFLINE, slowly);
  await expect(field(page)).toHaveValue('80');
  await expect(messages(page)).toHaveCount(0);
  expect(await stored()).toEqual(limitOf(70));
  await unblock();
  await save(page);
  await expect(messages(page)).toHaveText([SAVED], slowly);
  await expect(alert(page)).toHaveCount(0);
  expect(await stored()).toEqual(limitOf(80));

  // The business details are read first, so here the whole screen shows the message. The unit tests
  // of DailyLimit.tsx cover a failed read of only the limit.
  await page.getByRole('link', { name: 'Customers', exact: true }).click();
  await expect(section(page)).toHaveCount(0);
  await block();
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  const main = page.getByRole('main');
  await expect(main.getByRole('alert').first()).toHaveText(OFFLINE, slowly);
  await expect(field(page)).toHaveCount(0);
  await expect(main).not.toContainText('100');
  await unblock();
  await page.getByRole('button', { name: 'Try again' }).first().click();
  await expect(field(page)).toHaveValue('80', slowly);

  // The Firestore library itself asks for this picture after a lost connection. It stays blocked.
  const others = outsideRequests
    .splice(0)
    .filter((url) => !url.startsWith('https://www.google.com/images/cleardot.gif?'));
  expect(others).toEqual([]);
});

test('EC-022: nothing scrolls sideways on a narrow screen with large text', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  await field(page).fill('150');
  await save(page);
  await expect(messages(page)).toHaveText([WARNING, SAVED]);
  await expectNoSidewaysScroll(page);
  await field(page).fill('9'.repeat(500));
  await save(page);
  await expect(alert(page)).toHaveText(REFUSED);
  await expectNoSidewaysScroll(page);
  // Nothing is cut off either.
  for (const part of [field(page), messages(page).first(), alert(page)]) {
    const box = (await part.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
  }
});
