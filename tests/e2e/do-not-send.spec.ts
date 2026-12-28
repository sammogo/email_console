import type { Page } from '@playwright/test';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { expect, test } from './support/test.ts';

const OWNER = 'owner@example.com';
const ANA = 'ana@example.com';
const BLOCKED = 'This address does not receive campaigns.';
const DATABASE = `http://${FIRESTORE.host}:${FIRESTORE.port}`;
const DOCUMENTS = `${DATABASE}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const ADMIN = { headers: { Authorization: 'Bearer owner' } };

interface Saved {
  name: string;
  fields: Record<string, { stringValue?: string; timestampValue?: string }>;
}
/** Reads the database itself, so that a wrong screen cannot hide a wrong record. */
const saved = async (name: string): Promise<Saved[]> => {
  const response = await fetch(`${DOCUMENTS}/${name}`, ADMIN);
  expect(response.status).toBe(200);
  return ((await response.json()) as { documents?: Saved[] }).documents ?? [];
};
const onlyEntry = async () => {
  const entries = await saved('suppressions');
  expect(entries).toHaveLength(1);
  return entries[0]!;
};
const removeFromDatabase = async (name: string) => {
  const response = await fetch(`${DATABASE}/v1/${name}`, { ...ADMIN, method: 'DELETE' });
  expect(response.status).toBe(200);
};

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const labels = (page: Page) => page.getByRole('main').getByRole('status').getByRole('paragraph');
const today = () => new Date().toLocaleDateString('en-US', { dateStyle: 'long' });

const add = async (page: Page, email: string, firstName: string) => {
  await page.getByLabel('First name (optional)').fill(firstName);
  await page.getByLabel('Email address').fill(email);
  await button(page, 'Add customer').click();
  await expect(page.getByRole('status')).toHaveText(`${firstName} was added.`);
};
const openCustomer = async (page: Page, email: string) => {
  await page.getByRole('list', { name: 'Customers' }).getByRole('link', { name: email }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Customer');
  await expect(page.getByRole('definition').last()).toHaveText(email);
};
const openNew = async (page: Page, email = ANA) => {
  await page.goto('/#/customers');
  await page.getByLabel('Email address').fill(OWNER);
  await button(page, 'Sign in for testing').click();
  await expect(button(page, 'Add customer')).toBeVisible();
  await add(page, email, 'Ana');
  await openCustomer(page, email);
};
const choose = async (page: Page, name: string) => {
  await button(page, name).click();
  await page.getByRole('dialog').getByRole('button', { name, exact: true }).click();
};

test('EC-006 AC-4: marking as bounced shows the date after confirming, and can be undone', async ({
  page,
}) => {
  await openNew(page);
  await expect(labels(page)).toHaveCount(0);

  await button(page, 'Mark as bounced').click();
  const dialog = page.getByRole('dialog', { name: 'Mark as bounced?' });
  await expect(dialog).toContainText('You can undo this later.');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(labels(page)).toHaveCount(0);
  expect(await saved('suppressions')).toEqual([]);

  await choose(page, 'Mark as bounced');
  await expect(labels(page)).toHaveText([`Bounced on ${today()}`, BLOCKED]);
  await page.reload();
  await expect(labels(page)).toHaveText([`Bounced on ${today()}`, BLOCKED]);
  expect(Object.keys((await onlyEntry()).fields)).toEqual(['bouncedAt']);

  await button(page, 'Undo bounced').click();
  await expect(labels(page)).toHaveCount(0);
  await expect(button(page, 'Mark as bounced')).toBeVisible();
  await page.reload();
  await expect(button(page, 'Mark as bounced')).toBeVisible();
  await expect(labels(page)).toHaveCount(0);
  expect(await saved('suppressions')).toEqual([]);
});

test('EC-006 AC-5: unsubscribing warns first, shows the date and offers no way back', async ({
  page,
}) => {
  await openNew(page);
  await button(page, 'Unsubscribe').click();
  await expect(page.getByRole('dialog', { name: 'Unsubscribe?' })).toContainText(
    'This cannot be undone.',
  );
  expect(await saved('suppressions')).toEqual([]);
  await page.getByRole('dialog').getByRole('button', { name: 'Unsubscribe' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  for (const reload of [false, true]) {
    if (reload) await page.reload();
    await expect(labels(page)).toHaveText([`Unsubscribed on ${today()}`, BLOCKED]);
    await expect(page.getByRole('main').getByRole('button')).toHaveText(['Mark as bounced']);
  }

  // Undoing a bounce must not undo the unsubscribe.
  await choose(page, 'Mark as bounced');
  await expect(labels(page)).toHaveText([
    `Unsubscribed on ${today()}`,
    `Bounced on ${today()}`,
    BLOCKED,
  ]);
  await button(page, 'Undo bounced').click();
  await expect(labels(page)).toHaveText([`Unsubscribed on ${today()}`, BLOCKED]);
  const { fields } = await onlyEntry();
  expect(Object.keys(fields).sort()).toEqual(['unsubscribedAt', 'unsubscribedVia']);
  expect(fields['unsubscribedVia']).toEqual({ stringValue: 'owner' });
});

test('EC-006 AC-6: a removed customer who is added again is still unsubscribed', async ({
  page,
}) => {
  await openNew(page);
  await choose(page, 'Unsubscribe');
  await expect(labels(page).first()).toContainText('Unsubscribed');
  const before = await onlyEntry();

  await removeFromDatabase((await saved('customers'))[0]!.name);
  await page.reload();
  await expect(page.getByText('This customer does not exist.')).toBeVisible();
  await page.getByRole('link', { name: 'Back to Customers' }).click();
  await add(page, 'ANA@Example.com', 'Anna');
  await openCustomer(page, ANA);
  await expect(page.getByRole('definition').first()).toHaveText('Anna');
  await expect(labels(page)).toHaveText([`Unsubscribed on ${today()}`, BLOCKED]);
  await expect(page.getByRole('main').getByRole('button')).toHaveText(['Mark as bounced']);
  expect(await onlyEntry()).toEqual(before);
});

test('EC-006: the entry belongs only to the chosen customer', async ({ page }) => {
  await openNew(page);
  await choose(page, 'Unsubscribe');
  await expect(labels(page)).toHaveCount(2);
  await page.getByRole('link', { name: 'Back to Customers' }).click();
  await add(page, 'mia@example.com', 'Mia');
  await openCustomer(page, 'mia@example.com');
  await expect(button(page, 'Unsubscribe')).toBeVisible();
  await expect(labels(page)).toHaveCount(0);
});

test('EC-006: two open pages keep both reasons and the first dates', async ({ page, context }) => {
  await openNew(page);
  const other = await context.newPage();
  await other.goto(page.url());
  await expect(button(other, 'Unsubscribe')).toBeVisible();

  await choose(page, 'Unsubscribe');
  await expect(labels(page)).toHaveCount(2);
  const first = (await onlyEntry()).fields['unsubscribedAt'];

  // The other page still shows the old state.
  await choose(other, 'Unsubscribe');
  await expect(labels(other)).toHaveCount(2);
  expect((await onlyEntry()).fields['unsubscribedAt']).toEqual(first);

  await choose(page, 'Mark as bounced');
  await expect(labels(page)).toHaveCount(3);
  await choose(other, 'Mark as bounced');
  await expect(labels(other)).toHaveCount(3);
  await button(page, 'Undo bounced').click();
  await expect(labels(page)).toHaveText([`Unsubscribed on ${today()}`, BLOCKED]);
  await button(other, 'Undo bounced').click();
  await expect(labels(other)).toHaveText([`Unsubscribed on ${today()}`, BLOCKED]);
  expect((await onlyEntry()).fields['unsubscribedAt']).toEqual(first);
});

test('EC-006: the confirmation works with the keyboard', async ({ page }) => {
  await openNew(page);
  await button(page, 'Mark as bounced').focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(button(page, 'Mark as bounced')).toBeFocused();
  expect(await saved('suppressions')).toEqual([]);

  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(labels(page)).toHaveCount(2);
  await expect(button(page, 'Undo bounced')).toBeFocused();
});

test('EC-006: when the reply to an unsubscribe is lost, she is still unsubscribed once', async ({
  page,
}) => {
  await openNew(page);
  let lost = 0;
  await page.route(/documents:commit/, async (route) => {
    if (route.request().method() !== 'POST' || lost > 0) return route.continue();
    lost += 1;
    await route.fetch();
    await route.abort('connectionreset');
  });
  await choose(page, 'Unsubscribe');
  await expect(labels(page)).toHaveText([`Unsubscribed on ${today()}`, BLOCKED], {
    timeout: 20_000,
  });
  expect(lost).toBe(1);
  await onlyEntry();
});

test('EC-006: without a connection nothing is saved or shown as saved', async ({
  page,
  outsideRequests,
}) => {
  test.setTimeout(90_000);
  await openNew(page);
  await page.route(`${DATABASE}/**`, (route) => route.abort('internetdisconnected'));
  await choose(page, 'Unsubscribe');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('alert')).toContainText('internet connection', {
    timeout: 40_000,
  });
  await expect(labels(page)).toHaveCount(0);

  await page.unroute(`${DATABASE}/**`);
  expect(await saved('suppressions')).toEqual([]);
  await dialog.getByRole('button', { name: 'Unsubscribe' }).click();
  await expect(labels(page)).toHaveText([`Unsubscribed on ${today()}`, BLOCKED], {
    timeout: 40_000,
  });

  // The Firestore library itself asks for this picture after a lost connection. It stays blocked.
  const others = outsideRequests
    .splice(0)
    .filter((url) => !url.startsWith('https://www.google.com/images/cleardot.gif?'));
  expect(others).toEqual([]);
});

test('EC-006 AC-5: a late reply to "Undo bounced" does not hide a newer unsubscribe', async ({
  page,
}) => {
  await openNew(page);
  await choose(page, 'Mark as bounced');
  await expect(labels(page)).toHaveCount(2);
  const undone = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let replies = 0;
  await page.route(/documents:commit/, async (route) => {
    if (route.request().method() !== 'POST' || replies > 0) return route.continue();
    replies += 1;
    const response = await route.fetch();
    undone.resolve();
    await release.promise;
    await route.fulfill({ response });
  });
  await button(page, 'Undo bounced').click();
  await undone.promise;
  expect(await saved('suppressions')).toEqual([]);

  // Firestore saves one change after the other, so the unsubscribe waits until this reply comes.
  // Without that order the label appears earlier, and the late reply must not remove it.
  const latest = setTimeout(release.resolve, 3000);
  await choose(page, 'Unsubscribe');
  await expect(labels(page).first()).toContainText('Unsubscribed', { timeout: 20_000 });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  clearTimeout(latest);
  release.resolve();
  await expect(page.locator('main [aria-disabled="true"]')).toHaveCount(0);
  expect(Object.keys((await onlyEntry()).fields)).toContain('unsubscribedAt');
  await expect(labels(page)).toHaveText([`Unsubscribed on ${today()}`, BLOCKED]);
  await expect(button(page, 'Unsubscribe')).toHaveCount(0);
});

test('EC-006: the longest address fits the page and the question on a narrow phone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openNew(page, 'a'.repeat(242) + '@example.com');
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  await button(page, 'Unsubscribe').click();
  const dialog = page.getByRole('dialog');
  const overflow = (selector: string) =>
    page.locator(selector).evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(await overflow('dialog')).toBeLessThanOrEqual(0);
  await dialog.getByRole('button', { name: 'Unsubscribe' }).click();
  await expect(labels(page)).toHaveCount(2);
  expect(await overflow('html')).toBeLessThanOrEqual(0);
});
