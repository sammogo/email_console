import type { Page } from '@playwright/test';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { expect, test } from './support/test.ts';

const OWNER = 'owner@example.com';
const ANA = 'ana@example.com';
const NEW = 'ana.new@example.com';
const BLOCKED = 'This address does not receive campaigns.';
const DOCUMENTS = `http://${FIRESTORE.host}:${FIRESTORE.port}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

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
const idOf = ({ name }: Saved) => name.split('/').at(-1)!;
const savedIds = async (name: string) => (await saved(name)).map(idOf).sort();
const customerWith = async (email: string) =>
  (await saved('customers')).find(({ fields }) => fields['email']?.stringValue === email)!;

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const rows = (page: Page) => page.getByRole('list', { name: 'Customers' }).getByRole('listitem');
const labels = (page: Page) => page.getByRole('main').getByRole('status').getByRole('paragraph');
const details = (page: Page) => page.getByRole('definition');
const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const today = () => new Date().toLocaleDateString('en-US', { dateStyle: 'long' });

const signIn = async (page: Page) => {
  await page.goto('/#/customers');
  await page.getByLabel('Email address').fill(OWNER);
  await button(page, 'Sign in for testing').click();
  await expect(button(page, 'Add customer')).toBeVisible();
};
const add = async (page: Page, email: string, firstName: string, lastName = '') => {
  await page.getByLabel('First name (optional)').fill(firstName);
  await page.getByLabel('Last name (optional)').fill(lastName);
  await page.getByLabel('Email address').fill(email);
  await button(page, 'Add customer').click();
  // EC-045: after a deletion, the page can also say that no account can erase her yet.
  await expect(page.getByRole('status').filter({ hasNotText: 'you deleted' })).toHaveText(
    `${`${firstName} ${lastName}`.trim()} was added.`,
  );
};
const openCustomer = async (page: Page, email: string) => {
  await rows(page).getByRole('link', { name: email }).click();
  await expect(details(page).last()).toHaveText(email);
};
const openEdit = async (page: Page) => {
  await page.getByRole('link', { name: 'Edit or delete' }).click();
  await expect(button(page, 'Save')).toBeVisible();
};
const changeAddress = async (page: Page, email: string) => {
  await openEdit(page);
  await page.getByLabel('Email address').fill(email);
  await button(page, 'Save').click();
};
const confirm = (page: Page, name: string) =>
  page.getByRole('dialog').getByRole('button', { name, exact: true }).click();

test('EC-007 AC-1, AC-3: finds a customer, and the list shows her new name after a reload', async ({
  page,
}) => {
  await signIn(page);
  await add(page, ANA, 'Ana', 'Lopez');
  await add(page, 'mia@example.com', 'Mia', 'Stone');
  await expect(rows(page)).toHaveCount(2);

  const input = page.getByRole('searchbox');
  const search = async (text: string) => {
    await input.fill(text);
    await input.press('Enter');
  };
  for (const text of ['lop', 'ANA', 'ana@']) {
    await search(text);
    await expect(rows(page)).toHaveText([`Ana Lopez${ANA}`]);
    await search('nobody');
    await expect(page.getByText('No customers found')).toBeVisible();
    await expect(rows(page)).toHaveCount(0);
  }
  await button(page, 'Clear search').click();
  await expect(rows(page)).toHaveCount(2);
  await expect(input).toBeFocused();
  await search('lop');
  await expect(rows(page)).toHaveCount(1);
  await search('   ');
  await expect(rows(page)).toHaveCount(2);

  await search('ana');
  await expect(rows(page)).toHaveCount(1);
  await openCustomer(page, ANA);
  await openEdit(page);
  const name = `Zoë <img src=x onerror="document.title='hacked'">`;
  await page.getByLabel('First name (optional)').fill(name);
  await button(page, 'Save').click();
  await expect(details(page)).toHaveText([`${name} Lopez`, ANA]);
  await page.getByRole('link', { name: 'Back to Customers' }).click();
  await page.reload();
  await expect(rows(page)).toHaveText(['Mia Stonemia@example.com', `${name} Lopez${ANA}`]);
  await search('zoË');
  await expect(rows(page)).toHaveText([`${name} Lopez${ANA}`]);
  await expect(page).toHaveTitle(/Customers/);
});

test('EC-007 AC-6, AC-7: a taken address is refused, and an unsubscribe survives a new address, a lost reply and deleting', async ({
  page,
}) => {
  await signIn(page);
  await add(page, 'mia@example.com', 'Mia');
  await add(page, ANA, 'Ana');
  await openCustomer(page, ANA);
  const oldId = idOf(await customerWith(ANA));
  await button(page, 'Unsubscribe').click();
  await confirm(page, 'Unsubscribe');
  await expect(labels(page)).toHaveText([`Unsubscribed on ${today()}`, BLOCKED]);
  // The pressed button is gone, but keyboard users must not start again at the top of the page.
  await expect(page.getByRole('main').getByRole('status')).toBeFocused();

  const before = await saved('customers');
  const linksBefore = await saved('unsubscribeLinks');
  await openEdit(page);
  await page.getByLabel('First name (optional)').fill('Other');
  await page.getByLabel('Email address').fill('MIA@example.com');
  await button(page, 'Save').click();
  await expect(page.getByRole('alert')).toContainText(
    'A customer with this email address already exists.',
  );
  expect(await saved('customers')).toEqual(before);
  expect(await saved('unsubscribeLinks')).toEqual(linksBefore);
  expect(await savedIds('suppressions')).toEqual([oldId]);

  // The address changes, but the first reply is lost.
  let lost = 0;
  await page.route(/documents:commit/, async (route) => {
    if (route.request().method() !== 'POST' || lost > 0) return route.continue();
    lost += 1;
    await route.fetch();
    await route.abort('connectionreset');
  });
  await page.getByLabel('First name (optional)').fill('Ana');
  await page.getByLabel('Email address').fill(NEW);
  await button(page, 'Save').click();
  await expect(details(page)).toHaveText(['Ana', NEW], { timeout: 20_000 });
  expect(lost).toBe(1);
  await expect(labels(page)).toHaveText([`Unsubscribed on ${today()}`, BLOCKED]);
  const moved = await customerWith(NEW);
  expect(await saved('customers')).toHaveLength(2);
  expect(await savedIds('suppressions')).toEqual([oldId, idOf(moved)].sort());
  const link = (await saved('unsubscribeLinks')).find(
    (one) => idOf(one) === moved.fields['linkCode']!.stringValue,
  )!;
  expect(link.fields['customerIds']!.arrayValue!.values).toEqual([
    { stringValue: oldId },
    { stringValue: idOf(moved) },
  ]);

  const links = await saved('unsubscribeLinks');
  await openEdit(page);
  await button(page, 'Delete customer').click();
  await expect(page.getByRole('dialog')).toContainText(
    // EC-045 adds what happens to her in past campaigns.
    'Ana will be deleted. If she unsubscribed, her address stays blocked.',
  );
  await confirm(page, 'Cancel');
  expect(await saved('customers')).toHaveLength(2);
  await button(page, 'Delete customer').click();
  await confirm(page, 'Delete');
  await expect(heading(page)).toHaveText('Customers');
  await expect(rows(page)).toHaveText(['Miamia@example.com']);
  expect(await saved('unsubscribeLinks')).toEqual(links);

  await add(page, NEW.toUpperCase(), 'Anna');
  await openCustomer(page, NEW);
  await expect(details(page).first()).toHaveText('Anna');
  await expect(labels(page)).toHaveText([`Unsubscribed on ${today()}`, BLOCKED]);
});

test('EC-007: a page that is out of date never seems to unsubscribe or delete her', async ({
  page,
  context,
}) => {
  await signIn(page);
  await add(page, ANA, 'Ana');
  await openCustomer(page, ANA);
  const oldId = idOf(await customerWith(ANA));
  const edit = await context.newPage();
  await edit.goto(`${page.url()}/edit`);
  await expect(button(edit, 'Delete customer')).toBeVisible();
  const other = await context.newPage();
  await other.goto(page.url());
  await changeAddress(other, NEW);
  await expect(details(other)).toHaveText(['Ana', NEW]);
  const newId = idOf(await customerWith(NEW));

  const changed = 'Nothing was done, because the email address of this customer was changed';
  await button(page, 'Unsubscribe').click();
  await confirm(page, 'Unsubscribe');
  await expect(page.getByRole('alert')).toContainText(changed);
  await expect(labels(page)).toHaveCount(0);
  await expect(button(page, 'Unsubscribe')).toBeFocused();
  expect(await saved('suppressions')).toEqual([]);

  await button(edit, 'Delete customer').click();
  await confirm(edit, 'Delete');
  await expect(edit.getByRole('alert')).toContainText(changed);
  expect(await savedIds('customers')).toEqual([newId]);

  await button(page, 'Mark as bounced').click();
  await confirm(page, 'Mark as bounced');
  await expect(labels(page)).toHaveText([`Bounced on ${today()}`, BLOCKED]);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(await savedIds('suppressions')).toEqual([oldId]);

  // The link leads to her as she is now, and there it works.
  await edit.getByRole('alert').getByRole('link').click();
  await expect(details(edit)).toHaveText(['Ana', NEW]);
  await expect(labels(edit)).toHaveCount(0);
  await openEdit(edit);
  await openEdit(other);
  await button(edit, 'Delete customer').click();
  await confirm(edit, 'Delete');
  await expect(heading(edit)).toHaveText('Customers');
  expect(await saved('customers')).toEqual([]);

  // She is gone, so the last page must not bring her back.
  await other.getByLabel('Email address').fill('third@example.com');
  await button(other, 'Save').click();
  await expect(other.getByRole('alert')).toContainText(
    'Nothing was saved. This customer was deleted',
  );
  await button(page, 'Unsubscribe').click();
  await confirm(page, 'Unsubscribe');
  await expect(page.getByRole('alert')).toContainText('was deleted on another device');
  expect(await saved('customers')).toEqual([]);
});

test('EC-007: the error of an undo that fails while the question is open goes away after unsubscribing', async ({
  page,
}) => {
  await signIn(page);
  await add(page, ANA, 'Ana');
  await openCustomer(page, ANA);
  await button(page, 'Mark as bounced').click();
  await confirm(page, 'Mark as bounced');
  await expect(labels(page)).toHaveText([`Bounced on ${today()}`, BLOCKED]);

  const release = Promise.withResolvers<void>();
  let refuse = true;
  await page.route(/documents:commit/, async (route) => {
    if (route.request().method() !== 'POST' || !refuse) return route.continue();
    await release.promise;
    await route.fulfill({
      status: 403,
      headers: {
        'access-control-allow-origin': new URL(page.url()).origin,
        'access-control-allow-credentials': 'true',
      },
      json: { error: { code: 403, message: 'Refused.', status: 'PERMISSION_DENIED' } },
    });
  });
  await button(page, 'Undo bounced').click();
  await button(page, 'Unsubscribe').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  release.resolve();
  // The open question hides the rest of the page from screen readers, but not from the eye.
  const error = page.locator('main > [role="alert"]');
  await expect(error).toBeVisible();

  refuse = false;
  await confirm(page, 'Unsubscribe');
  await expect(labels(page)).toHaveText([
    `Unsubscribed on ${today()}`,
    `Bounced on ${today()}`,
    BLOCKED,
  ]);
  await expect(error).toHaveCount(0);
  await expect(page.getByRole('main').getByRole('status')).toBeFocused();
  expect(await savedIds('suppressions')).toHaveLength(1);
});

test('EC-007: searching, editing and deleting the longest names fit a narrow phone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page);
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  const overflow = (selector: string) =>
    page.locator(selector).evaluate((element) => element.scrollWidth - element.clientWidth);
  const email = 'a'.repeat(242) + '@example.com';
  await add(page, email, 'W'.repeat(100), 'M'.repeat(100));
  await page.getByRole('searchbox').fill('w'.repeat(100));
  await page.getByRole('searchbox').press('Enter');
  await expect(page.getByText('1 customer found')).toBeVisible();
  expect(await overflow('html')).toBeLessThanOrEqual(0);
  await openCustomer(page, email);
  await openEdit(page);
  expect(await overflow('html')).toBeLessThanOrEqual(0);
  await button(page, 'Delete customer').click();
  expect(await overflow('dialog')).toBeLessThanOrEqual(0);
});
