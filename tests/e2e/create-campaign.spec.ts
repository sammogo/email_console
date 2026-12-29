import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import {
  expectOnlyConnectionCheck,
  hold,
  pressWithKeyboard,
  READING,
  SAVING,
} from './support/slow.ts';
import { expect, test } from './support/test.ts';

const LIST = '#/campaigns';
const NEW = '#/campaigns/new';
const DRAFT = 'd'.repeat(32);
const SPRING = { id: 'a'.repeat(32), name: 'Spring news' };
const AUTUMN = { id: 'b'.repeat(32), name: 'Autumn news' };
const LOYAL = { id: 'c'.repeat(32), name: 'Loyal customers' };
const SUMMER = { id: 'e'.repeat(32), name: 'Summer guests' };
const ROOT = `projects/${PROJECT_ID}/databases/(default)/documents`;
const DOCUMENTS = `http://${FIRESTORE.host}:${FIRESTORE.port}/v1/${ROOT}`;
const ADMIN = { Authorization: 'Bearer owner' };
const CREATED = '2026-01-05T09:00:00Z';

interface Value {
  stringValue?: string;
  booleanValue?: boolean;
  timestampValue?: string;
  arrayValue?: { values?: Value[] };
  mapValue?: { fields: Record<string, Value> };
}
interface Saved {
  name: string;
  fields: Record<string, Value>;
}
type Write = { update: { name: string; fields: Record<string, Value> } };
interface Person {
  email: string;
  firstName?: string;
  lastName?: string;
  groupIds?: string[];
}
interface Audience {
  everyone?: boolean;
  groupIds?: string[];
  customerIds?: string[];
  linkCodes?: string[];
  excludedGroupIds?: string[];
}

const text = (stringValue: string): Value => ({ stringValue });
const texts = (values: string[] = []): Value => ({ arrayValue: { values: values.map(text) } });
const map = (fields: Record<string, Value>): Value => ({ mapValue: { fields } });
const entry = (path: string, fields: Record<string, Value>): Write => ({
  update: { name: `${ROOT}/${path}`, fields },
});
const idOf = (email: string) => createHash('sha256').update(email).digest('hex');
const codeOf = (index: number) => index.toString(16).padStart(32, '0');

const template = ({ id, name }: { id: string; name: string }) =>
  entry(`templates/${id}`, {
    name: text(name),
    subject: text('Hello'),
    heading: text(''),
    text: text('Hi you'),
    buttonLabel: text(''),
    buttonUrl: text(''),
    fallbacks: map({ firstName: text('there'), lastName: text(''), fullName: text('there') }),
    updatedAt: { timestampValue: CREATED },
  });
const group = ({ id, name }: { id: string; name: string }) =>
  entry(`groups/${id}`, { name: text(name) });
/** The first customer is the newest, so she is listed first. */
const customer = ({ email, firstName = '', lastName = '', groupIds }: Person, index: number) =>
  entry(`customers/${idOf(email)}`, {
    email: text(email),
    firstName: text(firstName),
    lastName: text(lastName),
    firstNameLower: text(firstName.toLowerCase()),
    lastNameLower: text(lastName.toLowerCase()),
    linkCode: text(codeOf(index)),
    createdAt: { timestampValue: new Date(Date.UTC(2026, 0, 5) - index).toISOString() },
    ...(groupIds && { groupIds: texts(groupIds) }),
  });
const unsubscribed = (email: string) =>
  entry(`suppressions/${idOf(email)}`, {
    unsubscribedAt: { timestampValue: CREATED },
    unsubscribedVia: text('owner'),
  });
const draft = (name: string, templateId: string, audience: Audience, id = DRAFT) =>
  entry(`campaigns/${id}`, {
    name: text(name),
    status: text('draft'),
    templateId: text(templateId),
    audience: map({
      everyone: { booleanValue: audience.everyone ?? false },
      groupIds: texts(audience.groupIds),
      customerIds: texts(audience.customerIds),
      linkCodes: texts(audience.linkCodes),
      excludedGroupIds: texts(audience.excludedGroupIds),
    }),
    createdBy: text('owner@example.com'),
    createdAt: { timestampValue: CREATED },
  });

/** Writes to the database directly, as another device would. */
const seed = async (...writes: Write[]) => {
  for (let start = 0; start < writes.length; start += 400) {
    const response = await fetch(`${DOCUMENTS}:commit`, {
      method: 'POST',
      headers: ADMIN,
      body: JSON.stringify({ writes: writes.slice(start, start + 400) }),
    });
    expect(response.status).toBe(200);
  }
};
const removeElsewhere = async (path: string) => {
  const response = await fetch(`${DOCUMENTS}/${path}`, { method: 'DELETE', headers: ADMIN });
  expect(response.status).toBe(200);
};
const listOf = (value: Value | undefined) =>
  (value?.arrayValue?.values ?? []).map(({ stringValue }) => stringValue!);
/** Reads the database itself, so that a wrong screen cannot hide a wrong record. */
const stored = async () => {
  const response = await fetch(`${DOCUMENTS}/campaigns`, { headers: ADMIN });
  expect(response.status).toBe(200);
  const { documents = [] } = (await response.json()) as { documents?: Saved[] };
  return documents.map(({ name, fields }) => {
    const audience = fields['audience']!.mapValue!.fields;
    return {
      id: name.split('/').at(-1)!,
      name: fields['name']!.stringValue!,
      status: fields['status']!.stringValue!,
      templateId: fields['templateId']!.stringValue!,
      everyone: audience['everyone']!.booleanValue!,
      groupIds: listOf(audience['groupIds']),
      customerIds: listOf(audience['customerIds']),
      linkCodes: listOf(audience['linkCodes']),
      excludedGroupIds: listOf(audience['excludedGroupIds']),
    };
  });
};

const ANA = { email: 'ana@example.com', firstName: 'Ana', groupIds: [LOYAL.id] };
const BEA = { email: 'bea@example.com', firstName: 'Bea', groupIds: [LOYAL.id, SUMMER.id] };
const CLEO = { email: 'cleo@example.com', firstName: 'Cleo', groupIds: [SUMMER.id] };
const ZOE = { email: 'zoe@example.com', firstName: 'Zoë' };
const DORA = { email: 'dora@example.com', firstName: 'Dora' };
/**
 * Two templates and groups, and five customers. Bea is in both groups, and Dora unsubscribed.
 * Everyone without the summer guests is Ana and Zoë.
 */
const seedAll = () =>
  seed(
    ...[SPRING, AUTUMN].map(template),
    ...[LOYAL, SUMMER].map(group),
    ...[ANA, BEA, CLEO, ZOE, DORA].map(customer),
    unsubscribed(DORA.email),
  );

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true });
const rows = (page: Page) => page.getByRole('list', { name: 'Campaigns' }).getByRole('listitem');
const nameField = (page: Page) => page.getByRole('textbox', { name: 'Campaign name' });
const templateField = (page: Page) => page.getByRole('combobox', { name: 'Template' });
const option = (page: Page, name: string) => page.getByRole('radio', { name, exact: true });
const box = (page: Page, list: string, name: string) =>
  page.getByRole('list', { name: list }).getByRole('checkbox', { name, exact: true });
const SEND = 'Groups to send to';
const LEAVE_OUT = 'Groups to leave out';
const person = (page: Page, name: string) =>
  page.getByRole('checkbox', { name: new RegExp(`^Select ${name} `) });
const selected = (page: Page) =>
  page.getByRole('region', { name: 'Selected customers' }).getByText(/selected$/);
const numbers = (page: Page) =>
  page.getByRole('region', { name: 'Number of recipients' }).getByRole('status');
const count = (page: Page) => button(page, 'Count recipients').click();
const save = (page: Page) => button(page, 'Save').click();
const question = (page: Page) => page.getByRole('dialog', { name: 'Discard your changes?' });
const answer = (page: Page, name: 'Keep editing' | 'Discard changes') =>
  question(page).getByRole('button', { name, exact: true }).click();
/** The address bar and the shown screen must always agree. */
const expectScreen = async (page: Page, address: string, heading: string) => {
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
  await expect.poll(() => new URL(page.url()).hash).toBe(address);
};
const signIn = async (page: Page, address = LIST) => {
  await page.goto(`/${address}`);
  await page.getByLabel('Email address').fill('owner@example.com');
  await button(page, 'Sign in for testing').click();
  await expect(page.getByRole('navigation')).toBeVisible();
};
const openNew = async (page: Page) => {
  await signIn(page);
  await link(page, 'New campaign').click();
  await expect(nameField(page)).toBeVisible();
};
/** Through the list, so that the Back button has a real target. */
const openDraft = async (page: Page) => {
  await signIn(page);
  await rows(page).getByRole('link').click();
  await expect(nameField(page)).toBeVisible();
};
const EDIT = `#/campaigns/${DRAFT}`;

test('EC-021 AC-1: a campaign for everyone is listed as "Draft" with the same choices after a reload', async ({
  page,
}) => {
  await seedAll();
  await signIn(page);
  await expect(page.getByText('There are no campaigns yet.')).toBeVisible();
  await link(page, 'New campaign').click();
  await expectScreen(page, NEW, 'New campaign');
  await nameField(page).fill('  Spring   sale ');
  await templateField(page).selectOption(SPRING.name);
  await option(page, 'Everyone').check();
  await save(page);
  await expectScreen(page, LIST, 'Campaigns');
  await expect(rows(page).getByRole('link')).toHaveText(['Spring saleDraft']);
  await page.reload();
  await expect(rows(page).getByRole('link')).toHaveText(['Spring saleDraft']);

  const [saved, ...others] = await stored();
  expect(others).toEqual([]);
  expect(saved).toMatchObject({
    name: 'Spring sale',
    status: 'draft',
    templateId: SPRING.id,
    everyone: true,
    groupIds: [],
    customerIds: [],
    excludedGroupIds: [],
  });
  await rows(page).getByRole('link').click();
  for (let time = 0; time < 2; time += 1) {
    await expectScreen(page, `#/campaigns/${saved!.id}`, 'Edit campaign');
    await expect(nameField(page)).toHaveValue('Spring sale');
    await expect(templateField(page)).toHaveValue(SPRING.id);
    await expect(option(page, 'Everyone')).toBeChecked();
    await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(0);
    await expect(button(page, 'Review')).toBeEnabled();
    await page.reload();
  }
});

test('EC-021 AC-1: chosen groups, selected customers and left-out groups are there after a reload', async ({
  page,
}) => {
  await seedAll();
  await openNew(page);
  await option(page, 'Groups').check();
  await box(page, SEND, LOYAL.name).check();
  await box(page, LEAVE_OUT, SUMMER.name).check();
  await save(page);
  await expect(rows(page).getByRole('link')).toHaveText(['Untitled campaignDraft']);
  await page.reload();
  await rows(page).getByRole('link').click();
  await expect(option(page, 'Groups')).toBeChecked();
  await expect(box(page, SEND, LOYAL.name)).toBeChecked();
  await expect(box(page, SEND, SUMMER.name)).not.toBeChecked();
  await expect(box(page, LEAVE_OUT, SUMMER.name)).toBeChecked();
  await expect(box(page, LEAVE_OUT, LOYAL.name)).not.toBeChecked();
  await expect(nameField(page)).toHaveValue('');
  await expect(button(page, 'Review')).toBeDisabled();

  await option(page, 'Selected customers').check();
  await person(page, 'Ana').check();
  await person(page, 'Zoë').check();
  await save(page);
  await expectScreen(page, LIST, 'Campaigns');
  await page.reload();
  await rows(page).getByRole('link').click();
  await expect(option(page, 'Selected customers')).toBeChecked();
  await expect(selected(page)).toHaveText('2 customers selected');
  await expect(person(page, 'Ana')).toBeChecked();
  await expect(person(page, 'Zoë')).toBeChecked();
  await expect(person(page, 'Bea')).not.toBeChecked();
  expect(await stored()).toMatchObject([
    {
      name: '',
      templateId: '',
      everyone: false,
      groupIds: [],
      customerIds: [idOf(ANA.email), idOf(ZOE.email)].sort(),
      excludedGroupIds: [SUMMER.id],
    },
  ]);
});

test('EC-021 AC-2: a customer in both chosen groups is counted once', async ({ page }) => {
  await seedAll();
  await openNew(page);
  await option(page, 'Groups').check();
  await box(page, SEND, LOYAL.name).check();
  await count(page);
  await expect(numbers(page)).toHaveText('2 recipients, 0 skipped');
  await box(page, SEND, SUMMER.name).check();
  await expect(numbers(page)).toHaveText('');
  await count(page);
  await expect(numbers(page)).toHaveText('3 recipients, 0 skipped');
});

test('EC-021 AC-3: "Everyone" without "Summer guests" leaves out that group', async ({ page }) => {
  await seedAll();
  await openNew(page);
  await option(page, 'Everyone').check();
  await count(page);
  await expect(numbers(page)).toHaveText('4 recipients, 1 skippedUnsubscribed: 1');
  await box(page, LEAVE_OUT, SUMMER.name).check();
  await expect(numbers(page)).toHaveText('');
  await count(page);
  await expect(numbers(page).getByRole('strong')).toHaveText('2 recipients');
  await expect(numbers(page).getByRole('listitem')).toHaveText([
    'Unsubscribed: 1',
    'In a group that you left out: 2',
  ]);
});

test('EC-021 AC-4: three people who were searched and ticked are 2 recipients and 1 skipped', async ({
  page,
}) => {
  await seedAll();
  await openNew(page);
  await option(page, 'Selected customers').check();
  for (const [typed, name] of [
    ['ANA', 'Ana'],
    ['zoë', 'Zoë'],
    ['dora@', 'Dora'],
  ] as const) {
    await page.getByRole('searchbox').fill(typed);
    // Enter must search, and not save the campaign.
    await page.getByRole('searchbox').press('Enter');
    await expect(page.getByText('1 customer found')).toBeVisible();
    await person(page, name).check();
  }
  await expectScreen(page, NEW, 'New campaign');
  await expect(selected(page)).toHaveText('3 customers selected');
  await count(page);
  await expect(numbers(page)).toHaveText('2 recipients, 1 skippedUnsubscribed: 1');
});

test('EC-021 AC-5: nothing is preselected, and "Review" waits for name, template and recipients', async ({
  page,
}) => {
  await seedAll();
  await openNew(page);
  await expect(page.getByRole('radio')).toHaveCount(3);
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await expect(templateField(page)).toHaveValue('');
  const review = button(page, 'Review');
  await expect(review).toBeDisabled();
  await nameField(page).fill('Spring sale');
  await expect(review).toBeDisabled();
  await templateField(page).selectOption(SPRING.name);
  await expect(review).toBeDisabled();
  await option(page, 'Selected customers').check();
  await expect(review).toBeDisabled();
  await person(page, 'Ana').check();
  await expect(review).toBeEnabled();
  await person(page, 'Ana').uncheck();
  await expect(review).toBeDisabled();
  await option(page, 'Everyone').check();
  await expect(review).toBeEnabled();
  await nameField(page).fill('   ');
  await expect(review).toBeDisabled();
});

test('EC-021 AC-6: a draft is deleted only after confirming, and stays deleted', async ({
  page,
}) => {
  await seedAll();
  await seed(
    draft('Spring sale', SPRING.id, { everyone: true }),
    draft('Autumn sale', AUTUMN.id, { everyone: true }, 'f'.repeat(32)),
  );
  await signIn(page);
  await expect(rows(page)).toHaveCount(2);
  await button(page, 'Delete Spring sale').click();
  const dialog = page.getByRole('dialog', { name: 'Delete campaign?' });
  await expect(dialog).toContainText('Spring sale will be deleted. This cannot be undone.');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(rows(page)).toHaveCount(2);
  expect(await stored()).toHaveLength(2);
  await button(page, 'Delete Spring sale').click();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(rows(page).getByRole('link')).toHaveText(['Autumn saleDraft']);
  await page.reload();
  await expect(rows(page).getByRole('link')).toHaveText(['Autumn saleDraft']);
  expect((await stored()).map(({ name }) => name)).toEqual(['Autumn sale']);
  await page.goto(`/${EDIT}`);
  await expect(page.getByText('This campaign draft does not exist.')).toBeVisible();
});

test('EC-021: Back, a link and a reload ask before changes are lost, but not after saving', async ({
  page,
}) => {
  const warnings: string[] = [];
  page.on('dialog', async (dialog) => {
    warnings.push(dialog.type());
    await dialog.accept();
  });
  await seedAll();
  await seed(draft('Spring sale', SPRING.id, { everyone: true }));
  await openDraft(page);
  await page.goBack();
  await expectScreen(page, LIST, 'Campaigns');
  await expect(question(page)).toHaveCount(0);

  await rows(page).getByRole('link').click();
  await box(page, LEAVE_OUT, SUMMER.name).check();
  await page.goBack();
  await answer(page, 'Keep editing');
  await expectScreen(page, EDIT, 'Edit campaign');
  await expect(box(page, LEAVE_OUT, SUMMER.name)).toBeChecked();
  await link(page, 'Cancel').click();
  await answer(page, 'Discard changes');
  await expectScreen(page, LIST, 'Campaigns');

  await rows(page).getByRole('link').click();
  await expect(box(page, LEAVE_OUT, SUMMER.name)).not.toBeChecked();
  expect(warnings).toEqual([]);
  await nameField(page).fill('Changed');
  await page.reload();
  await expect(nameField(page)).toHaveValue('Spring sale');
  expect(warnings).toEqual(['beforeunload']);

  await nameField(page).fill('Changed');
  await save(page);
  await expectScreen(page, LIST, 'Campaigns');
  await expect(rows(page).getByRole('link')).toHaveText(['ChangedDraft']);
  await link(page, 'Groups').click();
  await expectScreen(page, '#/groups', 'Groups');
  await expect(question(page)).toHaveCount(0);
  expect(warnings).toEqual(['beforeunload']);
});

test('EC-021: a double click on "Save" makes one draft', async ({ page }) => {
  await seedAll();
  await openNew(page);
  await nameField(page).fill('Spring sale');
  await button(page, 'Save').dblclick();
  await expect(rows(page).getByRole('link')).toHaveText(['Spring saleDraft']);
  await page.waitForTimeout(500);
  expect(await stored()).toHaveLength(1);
});

test('EC-021: without a connection, the choices stay and saving again works', async ({
  page,
  context,
  outsideRequests,
}) => {
  test.setTimeout(180_000);
  await seedAll();
  await openNew(page);
  await nameField(page).fill('Spring sale');
  await option(page, 'Everyone').check();
  await context.setOffline(true);
  await save(page);
  await expect(page.getByRole('alert')).toContainText('internet connection', { timeout: 90_000 });
  await expect(nameField(page)).toHaveValue('Spring sale');
  await expect(option(page, 'Everyone')).toBeChecked();
  expect(await stored()).toEqual([]);
  await context.setOffline(false);
  await expect(async () => {
    if ((await stored()).length === 0) await save(page);
    await expect(rows(page).getByRole('link')).toHaveText(['Spring saleDraft']);
  }).toPass({ timeout: 60_000 });
  expect(await stored()).toHaveLength(1);

  // The Firestore library itself asks for this picture after a lost connection. It stays blocked.
  const others = outsideRequests
    .splice(0)
    .filter((url) => !url.startsWith('https://www.google.com/images/cleardot.gif?'));
  expect(others).toEqual([]);
});

test('EC-021: with one draft on two screens, the last save wins, and a deleted one can be saved as new', async ({
  page,
  context,
}) => {
  await seedAll();
  await seed(draft('Spring sale', SPRING.id, { everyone: true }));
  await openDraft(page);
  const other = await context.newPage();
  await other.goto(`/${EDIT}`);
  await nameField(other).fill('Second');
  await nameField(page).fill('First');
  await save(page);
  await expect(rows(page).getByRole('link')).toHaveText(['FirstDraft']);
  await save(other);
  await expect(rows(other).getByRole('link')).toHaveText(['SecondDraft']);
  expect((await stored()).map(({ name }) => name)).toEqual(['Second']);

  await rows(page).getByRole('link').click();
  await expect(nameField(page)).toHaveValue('Second');
  await button(other, 'Delete Second').click();
  await other.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(rows(other)).toHaveCount(0);
  await nameField(page).fill('Third');
  await save(page);
  await expect(page.getByRole('alert')).toContainText('Nothing was saved');
  await expect(button(page, 'Review')).toBeDisabled();
  expect(await stored()).toEqual([]);
  await button(page, 'Save as a new campaign').click();
  await expect(rows(page).getByRole('link')).toHaveText(['ThirdDraft']);
  const saved = await stored();
  expect(saved).toMatchObject([{ name: 'Third', templateId: SPRING.id, everyone: true }]);
  expect(saved[0]!.id).not.toBe(DRAFT);
});

test('EC-021: a draft says that its template and groups were deleted, and can be repaired', async ({
  page,
}) => {
  await seedAll();
  const choice = { groupIds: [LOYAL.id, SUMMER.id], excludedGroupIds: [SUMMER.id] };
  await seed(draft('Spring sale', SPRING.id, choice));
  await removeElsewhere(`templates/${SPRING.id}`);
  await removeElsewhere(`groups/${SUMMER.id}`);
  await openDraft(page);
  const alerts = page.getByRole('alert');
  await expect(alerts).toHaveCount(2);
  await expect(alerts.nth(0)).toContainText('The template of this campaign was deleted.');
  await expect(alerts.nth(1)).toContainText('A group that you chose for this campaign was deleted');
  await expect(alerts.nth(1)).toContainText('A group that you left out was deleted');
  await expect(button(page, 'Review')).toBeDisabled();
  await templateField(page).selectOption(AUTUMN.name);
  await expect(button(page, 'Review')).toBeDisabled();
  await button(page, 'Remove deleted groups').click();
  await expect(alerts).toHaveCount(0);
  await expect(button(page, 'Review')).toBeEnabled();
  await save(page);
  await expectScreen(page, LIST, 'Campaigns');
  expect(await stored()).toMatchObject([
    { templateId: AUTUMN.id, groupIds: [LOYAL.id], excludedGroupIds: [] },
  ]);
});

test('EC-021: without templates, customers and groups, there are links to those screens', async ({
  page,
}) => {
  await openNew(page);
  await expect(link(page, 'Go to Customers')).toHaveAttribute('href', '#/customers');
  await option(page, 'Groups').check();
  await expect(link(page, 'Go to Groups')).toHaveAttribute('href', '#/groups');
  await option(page, 'Selected customers').check();
  await expect(page.getByRole('searchbox')).toHaveCount(0);
  // Nothing was filled in or chosen, so nothing can be lost and there is no question.
  await link(page, 'Go to Templates').click();
  await expectScreen(page, '#/templates', 'Templates');
});

test('EC-021: a late number for an earlier choice is never shown', async ({ page }) => {
  await seedAll();
  await openNew(page);
  await option(page, 'Everyone').check();
  const held = Promise.withResolvers<void>();
  let waiting = 0;
  await page.route(/Listen\/channel/, async (route) => {
    if (route.request().method() === 'POST') {
      waiting += 1;
      await held.promise;
    }
    await route.continue();
  });
  await count(page);
  await expect(numbers(page)).toHaveText('Counting…');
  await expect.poll(() => waiting).toBeGreaterThan(0);
  await option(page, 'Groups').check();
  await box(page, SEND, LOYAL.name).check();
  await expect(numbers(page)).toHaveText('');
  held.resolve();
  await page.waitForTimeout(2000);
  await expect(numbers(page)).toHaveText('');
  await count(page);
  await expect(numbers(page)).toHaveText('2 recipients, 0 skipped');
});

test('EC-021: 1,500 selected customers fit in one draft, and one more is refused', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const people = Array.from({ length: 1501 }, (_, index) => ({
    email: `c${index}@example.com`,
    firstName: `C${index}`,
  }));
  await seed(template(SPRING), ...people.map(customer));
  await openNew(page);
  await option(page, 'Selected customers').check();
  await button(page, 'Select all customers').click();
  await expect(selected(page)).toHaveText('1,501 customers selected', { timeout: 30_000 });
  await expect(page.getByRole('alert')).toContainText('at most 1,500 customers');
  await save(page);
  await expectScreen(page, NEW, 'New campaign');
  expect(await stored()).toEqual([]);
  await person(page, 'C0').uncheck();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await save(page);
  await expect(rows(page)).toHaveCount(1, { timeout: 30_000 });
  await page.reload();
  await rows(page).getByRole('link').click();
  await expect(selected(page)).toHaveText('1,500 customers selected');
  await expect(person(page, 'C0')).not.toBeChecked();
  await expect(person(page, 'C1')).toBeChecked();
  await count(page);
  await expect(numbers(page)).toHaveText('1,500 recipients, 0 skipped', { timeout: 60_000 });
  const [saved] = await stored();
  expect(new Set(saved!.customerIds).size).toBe(1500);
  expect(saved!.linkCodes).toHaveLength(1500);
});

test('EC-021: HTML in names is shown as text', async ({ page }) => {
  const html = '<img src=x onerror="window.hacked=1">';
  await seed(
    template({ ...SPRING, name: `${html}t` }),
    group({ ...LOYAL, name: `${html}g` }),
    customer({ ...ANA, firstName: `${html}c` }, 0),
    draft(`${html}n`, SPRING.id, { groupIds: [LOYAL.id] }),
  );
  await signIn(page);
  await expect(rows(page).getByRole('link')).toHaveText([`${html}nDraft`]);
  await button(page, `Delete ${html}n`).click();
  await expect(page.getByRole('dialog')).toContainText(`${html}n will be deleted.`);
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await rows(page).getByRole('link').click();
  await expect(nameField(page)).toHaveValue(`${html}n`);
  await expect(templateField(page).locator('option')).toHaveText(['Choose a template', `${html}t`]);
  await expect(page.getByRole('list', { name: SEND })).toHaveText(`${html}g`);
  await option(page, 'Selected customers').check();
  await expect(page.getByRole('list', { name: 'Customers' })).toContainText(`${html}c`);
  await expect(page.locator('main img')).toHaveCount(0);
  expect(await page.evaluate(() => 'hacked' in window)).toBe(false);
});

/** Whether the ID of the new address comes before that of the old one decides the saved order. */
for (const order of ['before', 'after'] as const) {
  test(`EC-021: a customer with a new address who is selected again is counted (sorted ${order} the old one)`, async ({
    page,
    context,
  }) => {
    const email = Array.from({ length: 100 }, (_, index) => `new${index}@example.com`).find(
      (one) => idOf(one) < idOf(ANA.email) === (order === 'before'),
    )!;
    await seedAll();
    await seed(
      entry(`unsubscribeLinks/${codeOf(0)}`, { customerIds: texts([idOf(ANA.email)]) }),
      draft('Spring sale', SPRING.id, {
        customerIds: [idOf(ANA.email)],
        linkCodes: [codeOf(0)],
      }),
    );
    await signIn(page);
    const other = await context.newPage();
    await other.goto(`/#/customers/${idOf(ANA.email)}/edit`);
    await other.getByRole('textbox', { name: 'Email address' }).fill(email);
    await save(other);
    await expect(other.getByText(email)).toBeVisible();
    await expectScreen(other, `#/customers/${idOf(email)}`, 'Customer');

    await rows(page).getByRole('link').click();
    await count(page);
    await expect(numbers(page)).toContainText('0 recipients, 0 skipped');
    // This is what the screen tells her to do.
    await expect(numbers(page)).toContainText(
      'To include somebody with a new address, select her again.',
    );
    await person(page, 'Ana').check();
    await count(page);
    await expect(numbers(page)).toContainText('1 recipient, 0 skipped');
  });
}

test('EC-021: ticking the new owner of an old address keeps the customer who was selected there', async ({
  page,
  context,
}) => {
  const oldId = idOf(ANA.email);
  const newEmail = 'ana.new@example.com';
  await seedAll();
  await seed(
    entry(`unsubscribeLinks/${codeOf(0)}`, { customerIds: texts([oldId]) }),
    draft('Spring sale', SPRING.id, { customerIds: [oldId], linkCodes: [codeOf(0)] }),
  );
  await signIn(page);
  // On another screen, Ana gets a new address, and then Nia gets the old one of Ana.
  const other = await context.newPage();
  await other.goto(`/#/customers/${oldId}/edit`);
  await other.getByRole('textbox', { name: 'Email address' }).fill(newEmail);
  await save(other);
  await expectScreen(other, `#/customers/${idOf(newEmail)}`, 'Customer');
  await other.goto('/#/customers');
  await other.getByLabel('First name (optional)').fill('Nia');
  await other.getByLabel('Email address', { exact: true }).fill(ANA.email);
  await button(other, 'Add customer').click();
  await expect(other.getByText('Nia was added.')).toBeVisible();
  const response = await fetch(`${DOCUMENTS}/customers/${oldId}`, { headers: ADMIN });
  const niaCode = ((await response.json()) as Saved).fields['linkCode']!.stringValue!;
  expect(niaCode).not.toBe(codeOf(0));

  await rows(page).getByRole('link').click();
  const warning = '1 customer that you selected was deleted or got another email address';
  await expect(selected(page)).toHaveText('1 customer selected');
  await expect(person(page, 'Nia')).not.toBeChecked();
  await expect(person(page, 'Ana')).not.toBeChecked();
  await count(page);
  await expect(numbers(page)).toContainText('0 recipients, 0 skipped');
  await expect(numbers(page)).toContainText(warning);

  await person(page, 'Nia').check();
  await expect(selected(page)).toHaveText('2 customers selected');
  await count(page);
  await expect(numbers(page)).toContainText('1 recipient, 0 skipped');
  await expect(numbers(page)).toContainText(warning);
  await save(page);
  await expectScreen(page, LIST, 'Campaigns');
  expect(await stored()).toMatchObject([
    { customerIds: [oldId, oldId], linkCodes: [codeOf(0), niaCode].sort() },
  ]);

  await page.reload();
  await rows(page).getByRole('link').click();
  await expect(selected(page)).toHaveText('2 customers selected');
  await expect(person(page, 'Nia')).toBeChecked();
  await expect(person(page, 'Ana')).not.toBeChecked();
  await person(page, 'Ana').check();
  await expect(selected(page)).toHaveText('2 customers selected');
  await count(page);
  await expect(numbers(page)).toHaveText('2 recipients, 0 skipped');
  await person(page, 'Nia').uncheck();
  await expect(selected(page)).toHaveText('1 customer selected');
  await save(page);
  await expectScreen(page, LIST, 'Campaigns');
  expect(await stored()).toMatchObject([{ customerIds: [idOf(newEmail)], linkCodes: [codeOf(0)] }]);
});

test('EC-021: with a slow connection, the saved customers are those that the screen showed', async ({
  page,
}) => {
  await seedAll();
  await openNew(page);
  await option(page, 'Selected customers').check();
  await person(page, 'Ana').check();
  /** Holds back these requests until the returned function is called. */
  const hold = async (address: RegExp) => {
    const held = Promise.withResolvers<void>();
    await page.route(address, async (route) => {
      if (route.request().method() === 'POST') await held.promise;
      await route.continue();
    });
    return () => held.resolve();
  };
  const finishReading = await hold(/Listen\/channel/);
  const finishSaving = await hold(/:(batchGet|commit)/);
  await button(page, 'Select all customers').click();
  // By force, because Playwright waits for a button with `aria-disabled`, and the owner does not.
  await button(page, 'Save').click({ force: true });
  finishReading();
  await page.waitForTimeout(2000);
  const shown = await selected(page).textContent();
  // Does nothing when the first press is already saving.
  await button(page, 'Save').click({ force: true });
  finishSaving();
  await expectScreen(page, LIST, 'Campaigns');
  const { length } = (await stored())[0]!.customerIds;
  expect(`${length} ${length === 1 ? 'customer' : 'customers'} selected`).toBe(shown);
});

const WAITING = ['Save', 'Count recipients', 'Review'];
const expectWaiting = async (page: Page, isWaiting: boolean) => {
  for (const name of WAITING) {
    await expect(button(page, name)).toHaveAttribute('aria-disabled', String(isWaiting));
  }
};
const reading = (page: Page) =>
  page.getByRole('region', { name: 'Selected customers' }).getByText(/Selecting all customers…/);
const allIds = [ANA, BEA, CLEO, ZOE, DORA].map(({ email }) => idOf(email)).sort();

for (const end of ['success', 'failure', 'cancelling'] as const) {
  test(`EC-021: Save, count and review wait while all customers are read, and work after ${end}`, async ({
    page,
    outsideRequests,
  }) => {
    test.setTimeout(120_000);
    await seedAll();
    await openNew(page);
    await nameField(page).fill('Spring sale');
    await templateField(page).selectOption(SPRING.name);
    await option(page, 'Selected customers').check();
    await person(page, 'Ana').check();
    await expectWaiting(page, false);
    const read = await hold(page, READING);
    await pressWithKeyboard(page, 'Select all customers');
    await read.started();
    await expect(reading(page)).toHaveText(
      '1 customer selected. Selecting all customers… Please wait, or press “Clear selection” to stop.',
    );
    await expect(reading(page)).toHaveAttribute('aria-live', 'polite');
    await expectWaiting(page, true);
    for (const name of WAITING) await pressWithKeyboard(page, name);
    await expect(numbers(page)).toHaveText('');
    // Neither "Save" nor "Review" left the editor.
    await expectScreen(page, NEW, 'New campaign');
    expect(await stored()).toEqual([]);

    let expected = allIds;
    let numberText = '4 recipients, 1 skippedUnsubscribed: 1';
    if (end === 'success') {
      await read.finish();
      await expect(selected(page)).toHaveText('5 customers selected');
      await expect(button(page, 'Review')).toBeFocused();
    } else if (end === 'failure') {
      read.fail();
      await expect(page.getByRole('alert')).toContainText('internet connection', {
        timeout: 40_000,
      });
      await expect(selected(page)).toHaveText('1 customer selected');
      await expect(button(page, 'Review')).toBeFocused();
      await read.repair();
      expected = [idOf(ANA.email)];
      numberText = '1 recipient, 0 skipped';
    } else {
      await pressWithKeyboard(page, 'Clear selection');
      await expect(selected(page)).toHaveText('No customers selected');
      await person(page, 'Bea').check();
      await read.finish();
      await expect(selected(page)).toHaveText('1 customer selected');
      await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(1);
      expected = [idOf(BEA.email)];
      numberText = '1 recipient, 0 skipped';
    }
    await expect(reading(page)).toHaveCount(0);
    await expectWaiting(page, false);
    await expect(async () => {
      await count(page);
      await expect(numbers(page)).toHaveText(numberText);
    }).toPass({ timeout: 60_000 });
    // "Review" works again. It saves the draft, and Back returns to it.
    await button(page, 'Review').press('Enter');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Review campaign');
    const saved = await stored();
    expect(saved).toMatchObject([
      { name: 'Spring sale', everyone: false, groupIds: [], customerIds: expected },
    ]);
    await page.goBack();
    await expectScreen(page, `#/campaigns/${saved[0]!.id}`, 'Edit campaign');
    await save(page);
    await expectScreen(page, LIST, 'Campaigns');
    expect(await stored()).toEqual(saved);
    expectOnlyConnectionCheck(outsideRequests);
  });
}

for (const name of WAITING) {
  test(`EC-021: "${name}" keeps the keyboard focus when all customers are selected`, async ({
    page,
  }) => {
    await seedAll();
    await openNew(page);
    await nameField(page).fill('Spring sale');
    await templateField(page).selectOption(SPRING.name);
    await option(page, 'Selected customers').check();
    await person(page, 'Ana').check();
    const read = await hold(page, READING);
    await pressWithKeyboard(page, 'Select all customers');
    await read.started();
    await pressWithKeyboard(page, name);
    await read.finish();
    await expect(selected(page)).toHaveText('5 customers selected');
    await expect(button(page, name)).toHaveAttribute('aria-disabled', 'false');
    await expect(button(page, name)).toBeFocused();
  });
}

for (const kind of ['Everyone', 'Groups', 'Selected customers'] as const) {
  test(`EC-021: a slow save of "${kind}" keeps what the screen showed when Save was pressed`, async ({
    page,
  }) => {
    await seedAll();
    await openNew(page);
    await nameField(page).fill('Spring sale');
    await box(page, LEAVE_OUT, SUMMER.name).check();
    await option(page, 'Groups').check();
    await box(page, SEND, LOYAL.name).check();
    await option(page, 'Selected customers').check();
    await person(page, 'Ana').check();
    const read = await hold(page, READING);
    await button(page, 'Select all customers').click();
    await read.started();
    // Both of these stop the reading.
    if (kind === 'Selected customers') await person(page, 'Zoë').check();
    else await option(page, kind).check();
    await expect(button(page, 'Save')).toHaveAttribute('aria-disabled', 'false');

    const saving = await hold(page, SAVING);
    await save(page);
    await saving.started();
    // The late answer arrives while the draft is being saved, and she tries to change everything.
    await read.finish();
    await expect(nameField(page)).not.toBeEditable();
    await expect(templateField(page)).toBeDisabled();
    for (const control of await page.locator('main').getByRole('radio').all()) {
      await expect(control).toBeDisabled();
    }
    for (const control of await page.locator('main').getByRole('checkbox').all()) {
      await expect(control).toBeDisabled();
    }
    await expect(option(page, kind)).toBeChecked();
    if (kind === 'Selected customers') {
      for (const name of ['Select all customers', 'Clear selection', 'Select all shown']) {
        await expect(button(page, name)).toBeDisabled();
      }
      await expect(selected(page)).toHaveText('2 customers selected');
    }
    expect(await stored()).toEqual([]);
    await saving.finish();
    await expectScreen(page, LIST, 'Campaigns');
    const people = kind === 'Selected customers' ? [idOf(ANA.email), idOf(ZOE.email)].sort() : [];
    expect(await stored()).toMatchObject([
      {
        name: 'Spring sale',
        everyone: kind === 'Everyone',
        groupIds: kind === 'Groups' ? [LOYAL.id] : [],
        customerIds: people,
        excludedGroupIds: [SUMMER.id],
      },
    ]);
    await page.reload();
    await rows(page).getByRole('link').click();
    await expect(option(page, kind)).toBeChecked();
  });
}

test('EC-021: after a failed save, a changed selection is saved as the screen shows it', async ({
  page,
  outsideRequests,
}) => {
  test.setTimeout(180_000);
  await seedAll();
  await openNew(page);
  await option(page, 'Selected customers').check();
  await person(page, 'Ana').check();
  const saving = await hold(page, SAVING);
  await save(page);
  await saving.started();
  saving.fail();
  await expect(page.getByRole('alert')).toContainText('internet connection', { timeout: 90_000 });
  await expect(selected(page)).toHaveText('1 customer selected');
  expect(await stored()).toEqual([]);
  await saving.repair();
  await button(page, 'Select all customers').click();
  await expect(selected(page)).toHaveText('5 customers selected');
  await person(page, 'Ana').uncheck();
  await save(page);
  await expectScreen(page, LIST, 'Campaigns');
  expect(await stored()).toMatchObject([
    { customerIds: allIds.filter((id) => id !== idOf(ANA.email)) },
  ]);
  expectOnlyConnectionCheck(outsideRequests);
});

test('EC-021: the longest names fit a phone of 320 pixels with text of 200%', async ({ page }) => {
  test.setTimeout(90_000);
  const long = 'W'.repeat(100);
  const longGroup = { ...LOYAL, name: 'W'.repeat(60) };
  const email = `${'w'.repeat(242)}@example.com`;
  await seed(
    template({ ...SPRING, name: long }),
    group(longGroup),
    customer({ email, firstName: long, lastName: long, groupIds: [LOYAL.id] }, 0),
    unsubscribed(email),
    draft(long, AUTUMN.id, { groupIds: [LOYAL.id, SUMMER.id], excludedGroupIds: [SUMMER.id] }),
  );
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page);
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  /** Every place that is too wide, so that a failure names it. */
  const tooWide: string[] = [];
  const measure = async (place: string, selector = 'html') => {
    const { content, available } = await page.locator(selector).evaluate((element) => ({
      content: element.scrollWidth,
      available: element.tagName === 'HTML' ? 320 : element.clientWidth,
    }));
    if (content > available) tooWide.push(`${place}: ${content} > ${available}`);
  };
  await expect(rows(page)).toHaveCount(1);
  await measure('list');
  await button(page, `Delete ${long}`).click();
  await measure('delete dialog', 'dialog');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

  await rows(page).getByRole('link').click();
  await expect(page.getByRole('alert')).toHaveCount(2);
  await measure('deleted parts');
  await templateField(page).selectOption(long);
  await button(page, 'Remove deleted groups').click();
  await count(page);
  await expect(numbers(page)).toContainText('0 recipients, 1 skipped');
  await measure('groups and number');
  await option(page, 'Selected customers').check();
  await page.getByRole('list', { name: 'Customers' }).getByRole('checkbox').check();
  await box(page, LEAVE_OUT, longGroup.name).check();
  await count(page);
  await expect(numbers(page)).toContainText('0 recipients, 1 skipped');
  await measure('selected customers');
  await button(page, 'Review').click();
  await expectScreen(page, `${EDIT}/review`, 'Review campaign');
  await expect(button(page, 'Confirm and send')).toBeVisible();
  await measure('review');
  await link(page, 'Back to the campaign').click();
  await expect(nameField(page)).toHaveValue(long);
  await nameField(page).fill(`${long}W`);
  await expect(page.getByRole('alert')).toBeVisible();
  await measure('name too long');
  await nameField(page).fill(long);
  await removeElsewhere(`campaigns/${DRAFT}`);
  await save(page);
  await expect(button(page, 'Save as a new campaign')).toBeVisible();
  await measure('deleted draft');
  await link(page, 'Cancel').click();
  await expect(question(page)).toBeVisible();
  await measure('question', 'dialog[open]');
  expect(tooWide).toEqual([]);
});
