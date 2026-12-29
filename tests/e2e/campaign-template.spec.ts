import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { draw } from './support/photos.ts';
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
const EDIT = `#/campaigns/${DRAFT}`;
const CHOICE = `${EDIT}/new-template`;
const EMPTY = `${CHOICE}/empty`;
const SPRING = { id: 'a'.repeat(32), name: 'Spring news' };
const LOYAL = { id: 'c'.repeat(32), name: 'Loyal customers' };
const SUMMER = { id: 'e'.repeat(32), name: 'Summer guests' };
const ROOT = `projects/${PROJECT_ID}/databases/(default)/documents`;
const DOCUMENTS = `http://${FIRESTORE.host}:${FIRESTORE.port}/v1/${ROOT}`;
const ADMIN = { Authorization: 'Bearer owner' };
const CREATED = '2026-01-05T09:00:00Z';
const COMMIT = /documents:commit/;
const PEOPLE = ['Ana', 'Bea', 'Cleo'];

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
type Write = { update: Saved };

const text = (stringValue: string): Value => ({ stringValue });
const texts = (values: string[]): Value => ({ arrayValue: { values: values.map(text) } });
const map = (fields: Record<string, Value>): Value => ({ mapValue: { fields } });
const entry = (path: string, fields: Record<string, Value>): Write => ({
  update: { name: `${ROOT}/${path}`, fields },
});
const idOf = (name: string) =>
  createHash('sha256').update(`${name.toLowerCase()}@example.com`).digest('hex');
const codeOf = (name: string) => PEOPLE.indexOf(name).toString(16).padStart(32, '0');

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
const customer = (name: string) =>
  entry(`customers/${idOf(name)}`, {
    email: text(`${name.toLowerCase()}@example.com`),
    firstName: text(name),
    lastName: text(''),
    firstNameLower: text(name.toLowerCase()),
    lastNameLower: text(''),
    linkCode: text(codeOf(name)),
    createdAt: { timestampValue: CREATED },
  });
const draft = (people: string[], { name = 'May sale', status = 'draft', templateId = '' } = {}) => {
  const sorted = people.toSorted((one, two) => (idOf(one) < idOf(two) ? -1 : 1));
  return entry(`campaigns/${DRAFT}`, {
    name: text(name),
    status: text(status),
    templateId: text(templateId),
    audience: map({
      everyone: { booleanValue: false },
      groupIds: texts([]),
      customerIds: texts(sorted.map(idOf)),
      linkCodes: texts(sorted.map(codeOf)),
      excludedGroupIds: texts([]),
    }),
    createdBy: text('owner@example.com'),
    createdAt: { timestampValue: CREATED },
  });
};

/** Writes to the database directly, as another device would. */
const seed = async (...writes: Write[]) => {
  const response = await fetch(`${DOCUMENTS}:commit`, {
    method: 'POST',
    headers: ADMIN,
    body: JSON.stringify({ writes }),
  });
  expect(response.status).toBe(200);
};
const removeDraft = async () => {
  const address = `${DOCUMENTS}/campaigns/${DRAFT}`;
  expect((await fetch(address, { method: 'DELETE', headers: ADMIN })).status).toBe(200);
};
/** Reads the database itself, so that a wrong screen cannot hide a wrong record. */
const read = async (path: string) => {
  const response = await fetch(`${DOCUMENTS}/${path}`, { headers: ADMIN });
  expect(response.status).toBe(200);
  return ((await response.json()) as { documents?: Saved[] }).documents ?? [];
};
const listOf = (value: Value | undefined) =>
  (value?.arrayValue?.values ?? []).map(({ stringValue }) => stringValue!);
const campaigns = async () =>
  (await read('campaigns')).map(({ name, fields }) => {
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
      createdBy: fields['createdBy']!.stringValue!,
      createdAt: fields['createdAt']!.timestampValue!,
    };
  });
const templates = async () =>
  (await read('templates')).map(({ name, fields }) => ({
    id: name.split('/').at(-1)!,
    name: fields['name']!.stringValue!,
  }));
const templateNames = async () => (await templates()).map(({ name }) => name).sort();
const idsOf = (...people: string[]) => people.map(idOf).sort();

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true });
const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });
const nameField = (page: Page) => field(page, 'Campaign name');
const templateField = (page: Page) => page.getByRole('combobox', { name: 'Template' });
const chosenTemplate = (page: Page) => templateField(page).locator('option:checked');
const option = (page: Page, name: string) => page.getByRole('radio', { name, exact: true });
const box = (page: Page, list: string, name: string) =>
  page.getByRole('list', { name: list }).getByRole('checkbox', { name, exact: true });
const person = (page: Page, name: string) =>
  page.getByRole('checkbox', { name: new RegExp(`^Select ${name} `) });
const selected = (page: Page) =>
  page.getByRole('region', { name: 'Selected customers' }).getByText(/selected$/);
const rows = (page: Page, list: string) =>
  page.getByRole('list', { name: list }).getByRole('listitem');
const question = (page: Page) => page.getByRole('dialog', { name: 'Discard your changes?' });
const answer = (page: Page, name: 'Keep editing' | 'Discard changes') =>
  question(page).getByRole('button', { name, exact: true }).click();
/** The address bar and the shown screen must always agree. */
const expectScreen = async (page: Page, address: string | RegExp, heading: string) => {
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
  const hash = expect.poll(() => new URL(page.url()).hash);
  await (typeof address === 'string' ? hash.toBe(address) : hash.toMatch(address));
};
const signIn = async (page: Page, address = LIST) => {
  await page.goto(`/${address}`);
  await page.getByLabel('Email address').fill('owner@example.com');
  await button(page, 'Sign in for testing').click();
  await expect(page.getByRole('navigation')).toBeVisible();
};
/** One template, two groups, three customers, and a draft for Ana and Bea with that template. */
const seedAll = (templateId = SPRING.id) =>
  seed(
    template(SPRING),
    ...[LOYAL, SUMMER].map(group),
    ...PEOPLE.map(customer),
    draft(['Ana', 'Bea'], { templateId }),
  );
/** Through the list, so that the Back button has a real target. */
const openDraft = async (page: Page) => {
  await signIn(page);
  await rows(page, 'Campaigns').getByRole('link').click();
  await expect(nameField(page)).toBeVisible();
};
const openEmpty = async (page: Page) => {
  await button(page, 'New template').click();
  await link(page, 'Empty').click();
  await expect(field(page, 'Template name')).toBeVisible();
};
const write = async (page: Page, name = 'June news') => {
  await field(page, 'Template name').fill(name);
  await field(page, 'Subject').fill('Hello');
  await field(page, 'Text').fill('Hi {{firstName}}');
};
const save = (page: Page) => button(page, 'Save').click();
const expectDraftOnScreen = async (page: Page, templateName: string) => {
  await expectScreen(page, EDIT, 'Edit campaign');
  await expect(nameField(page)).toHaveValue('May sale');
  await expect(chosenTemplate(page)).toHaveText(templateName);
  await expect(option(page, 'Selected customers')).toBeChecked();
  await expect(selected(page)).toHaveText('2 customers selected');
  await expect(person(page, 'Ana')).toBeChecked();
  await expect(person(page, 'Bea')).toBeChecked();
  await expect(person(page, 'Cleo')).not.toBeChecked();
};

test('EC-047 AC-1: after saving, the same draft has the new template and its name and customers', async ({
  page,
}) => {
  const name = 'Zoë’s <b>June</b> & "news"';
  await seedAll();
  const [before] = await campaigns();
  await openDraft(page);
  await button(page, 'New template').click();
  await expectScreen(page, CHOICE, 'New template');
  await expect(page.getByRole('navigation').locator('[aria-current]')).toHaveText('Campaigns');
  await link(page, 'Empty').click();
  await expectScreen(page, EMPTY, 'New template');
  await write(page, name);
  await save(page);
  await expectDraftOnScreen(page, name);
  await expect(question(page)).toHaveCount(0);
  const added = (await templates()).filter(({ id }) => id !== SPRING.id);
  expect(added).toEqual([{ id: expect.stringMatching(/^[0-9a-f]{32}$/), name }]);
  expect(await campaigns()).toEqual([{ ...before, templateId: added[0]!.id }]);
  await page.reload();
  await expectDraftOnScreen(page, name);
  await expect(button(page, 'Review')).toBeEnabled();

  // Back must not open the old form again.
  await page.goBack();
  await expectScreen(page, CHOICE, 'New template');
  await page.goBack();
  await expectDraftOnScreen(page, name);
});

test('EC-047 AC-2: "Empty" and "Promotion" open the full editor', async ({ page }) => {
  await seedAll();
  await openDraft(page);
  await button(page, 'New template').click();
  await expect(rows(page, 'Examples')).toHaveText([
    'Announcement',
    'Promotion',
    'New product',
    'Loyalty thank-you',
  ]);
  const fields = [
    'Template name',
    'Subject',
    'Heading (optional)',
    'Text',
    'Button label (optional)',
    'Button address (optional)',
  ];
  await link(page, 'Empty').click();
  for (const name of fields) await expect(field(page, name)).toHaveValue('');
  await expect(page.getByLabel(/^New picture \(/)).toBeVisible();
  await expect(button(page, 'Preview')).toBeVisible();
  await page.goBack();
  await link(page, 'Promotion').click();
  await expectScreen(page, `${CHOICE}/promotion`, 'New template');
  await expect(field(page, 'Template name')).toHaveValue('Promotion');
  await expect(field(page, 'Subject')).toHaveValue('[discount] off [product name]');
  await expect(field(page, 'Heading (optional)')).toHaveValue('A little treat for you');
  await expect(field(page, 'Text')).toHaveValue(/^Hi \{\{firstName\}\},\n\nIt is a good time/);
  await expect(page.getByLabel(/^New picture \(/)).toBeVisible();
  await save(page);
  await expectDraftOnScreen(page, 'Promotion');
  expect(await templateNames()).toEqual(['Promotion', SPRING.name]);
});

test('EC-047 AC-3: a template with a picture is listed in Templates like any other', async ({
  page,
}) => {
  await seedAll();
  await openDraft(page);
  await openEmpty(page);
  await write(page);
  const picture = page.getByRole('list', { name: 'Pictures', exact: true }).getByRole('img');
  const expectPicture = async () => {
    await expect(picture).toHaveAttribute('alt', 'A rose');
    await expect
      .poll(() => picture.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBe(400);
  };
  const buffer = await draw(page, 'jpeg', 400, 300);
  await page
    .getByLabel(/^New picture \(/)
    .setInputFiles({ name: 'rose.jpg', mimeType: 'image/jpeg', buffer });
  await field(page, 'What the new picture shows').fill('A rose');
  await button(page, 'Add picture').click();
  await expectPicture();
  await save(page);
  await expectDraftOnScreen(page, 'June news');
  await link(page, 'Templates').click();
  await expectScreen(page, '#/templates', 'Templates');
  await expect(rows(page, 'Templates')).toHaveCount(2);
  await rows(page, 'Templates').getByRole('link').filter({ hasText: 'June news' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Edit template');
  await expect(field(page, 'Text')).toHaveValue('Hi {{firstName}}');
  await expectPicture();
});

for (const typed of [false, true]) {
  test(`EC-047 AC-4: "Cancel" and Back change nothing (${typed ? 'with' : 'without'} typed text)`, async ({
    page,
  }) => {
    await seedAll();
    const before = await campaigns();
    await openDraft(page);
    const expectUnchanged = async () => {
      await expectDraftOnScreen(page, SPRING.name);
      expect(await campaigns()).toEqual(before);
      expect(await templateNames()).toEqual([SPRING.name]);
    };
    /** Without typed text, there must be no question. */
    const leave = async (go: () => Promise<unknown>) => {
      if (typed) {
        await write(page);
        await go();
        await answer(page, 'Keep editing');
        await expectScreen(page, EMPTY, 'New template');
        await expect(field(page, 'Text')).toHaveValue('Hi {{firstName}}');
      }
      await go();
      if (typed) await answer(page, 'Discard changes');
      await expect(question(page)).toHaveCount(0);
    };

    await openEmpty(page);
    await leave(() => link(page, 'Cancel').click());
    await expectUnchanged();

    await openEmpty(page);
    await leave(() => page.goBack());
    await expectScreen(page, CHOICE, 'New template');
    await page.goBack();
    await expectUnchanged();

    await button(page, 'New template').click();
    await link(page, 'Back to the campaign').click();
    await expectUnchanged();
  });
}

for (const way of ['Cancel', 'Back'] as const) {
  test(`EC-047 AC-5: details that were not saved are there after a reload in the editor and "${way}"`, async ({
    page,
  }) => {
    page.on('dialog', (dialog) => dialog.accept());
    await seedAll();
    await removeDraft();
    await signIn(page);
    await link(page, 'New campaign').click();
    await nameField(page).fill('June sale');
    await templateField(page).selectOption(SPRING.name);
    await option(page, 'Groups').check();
    await box(page, 'Groups to send to', LOYAL.name).check();
    await box(page, 'Groups to leave out', SUMMER.name).check();
    expect(await campaigns()).toEqual([]);
    await openEmpty(page);
    await write(page);
    await page.reload();
    await expectScreen(page, /^#\/campaigns\/[0-9a-f]{32}\/new-template\/empty$/, 'New template');
    await expect(field(page, 'Text')).toHaveValue('');
    if (way === 'Cancel') await link(page, 'Cancel').click();
    else {
      await page.goBack();
      await page.reload();
      await expect(link(page, 'Empty')).toBeVisible();
      await page.goBack();
    }
    const [saved, ...others] = await campaigns();
    expect(others).toEqual([]);
    await expectScreen(page, `#/campaigns/${saved!.id}`, 'Edit campaign');
    await expect(nameField(page)).toHaveValue('June sale');
    await expect(chosenTemplate(page)).toHaveText(SPRING.name);
    await expect(option(page, 'Groups')).toBeChecked();
    await expect(box(page, 'Groups to send to', LOYAL.name)).toBeChecked();
    await expect(box(page, 'Groups to send to', SUMMER.name)).not.toBeChecked();
    await expect(box(page, 'Groups to leave out', SUMMER.name)).toBeChecked();
    await expect(box(page, 'Groups to leave out', LOYAL.name)).not.toBeChecked();
  });
}

for (const change of ['deleted', 'confirmed'] as const) {
  test(`EC-047 AC-6: a draft that was ${change} meanwhile stays so, and the template is kept`, async ({
    page,
  }) => {
    await seedAll();
    await openDraft(page);
    await openEmpty(page);
    await write(page);
    if (change === 'deleted') await removeDraft();
    else await seed(draft(['Ana'], { status: 'running', templateId: SPRING.id }));
    const before = await campaigns();
    await save(page);
    await expect(page.getByRole('alert')).toContainText(
      'Your template was saved, but the campaign was deleted or confirmed on another device.',
    );
    await expect(question(page)).toHaveCount(0);
    expect(await campaigns()).toEqual(before);
    expect(await templateNames()).toEqual(['June news', SPRING.name]);
    await link(page, 'Go to Templates').click();
    await expectScreen(page, '#/templates', 'Templates');
    await expect(rows(page, 'Templates')).toHaveCount(2);
  });
}

test('EC-047 AC-7: without templates, "New template" is offered, and an untitled campaign stays a draft', async ({
  page,
}) => {
  await signIn(page);
  await link(page, 'New campaign').click();
  await expect(page.getByText(/^There are no templates yet/)).toBeVisible();
  await expect(templateField(page)).toHaveCount(0);
  await openEmpty(page);
  await link(page, 'Cancel').click();
  await expectScreen(page, /^#\/campaigns\/[0-9a-f]{32}$/, 'Edit campaign');
  await expect(page.getByText(/^There are no templates yet/)).toBeVisible();
  await link(page, 'Cancel').click();
  await expectScreen(page, LIST, 'Campaigns');
  await expect(rows(page, 'Campaigns').getByRole('link')).toHaveText(['Untitled campaignDraft']);
  await rows(page, 'Campaigns').getByRole('link').click();
  await openEmpty(page);
  await write(page);
  await save(page);
  await expect(chosenTemplate(page)).toHaveText('June news');
  expect(await campaigns()).toMatchObject([{ name: '', templateId: (await templates())[0]!.id }]);
});

test('EC-047: a double press on "New template" and on "Save" makes one draft and one template', async ({
  page,
}) => {
  await signIn(page);
  await link(page, 'New campaign').click();
  await nameField(page).fill('June sale');
  await button(page, 'New template').dblclick();
  await link(page, 'Empty').click();
  await write(page);
  await button(page, 'Save').dblclick();
  await expect(chosenTemplate(page)).toHaveText('June news');
  await page.waitForTimeout(500);
  expect(await campaigns()).toHaveLength(1);
  expect(await templates()).toHaveLength(1);
});

for (const part of ['request', 'reply'] as const) {
  test(`EC-047: with a lost ${part}, "New template" stays on the campaign and then works`, async ({
    page,
    outsideRequests,
  }) => {
    test.setTimeout(180_000);
    await signIn(page);
    await link(page, 'New campaign').click();
    await nameField(page).fill('June sale');
    const saving = await hold(page, COMMIT, part);
    await button(page, 'New template').click();
    await saving.started();
    await expect(nameField(page)).not.toBeEditable();
    saving.fail();
    await expect(page.getByRole('alert')).toContainText('internet connection', { timeout: 90_000 });
    await expectScreen(page, NEW, 'New campaign');
    await expect(nameField(page)).toHaveValue('June sale');
    expect(await campaigns()).toHaveLength(part === 'reply' ? 1 : 0);
    await saving.repair();
    await button(page, 'New template').click();
    await expectScreen(page, /^#\/campaigns\/[0-9a-f]{32}\/new-template$/, 'New template');
    expect(await campaigns()).toMatchObject([{ name: 'June sale' }]);
    expectOnlyConnectionCheck(outsideRequests);
  });

  test(`EC-047: with a lost ${part}, "Save" keeps the text and then makes one template`, async ({
    page,
    outsideRequests,
  }) => {
    test.setTimeout(180_000);
    await seedAll();
    await openDraft(page);
    await openEmpty(page);
    await write(page);
    const saving = await hold(page, COMMIT, part);
    await save(page);
    await saving.started();
    saving.fail();
    await expect(page.getByRole('alert')).toContainText('internet connection', { timeout: 90_000 });
    await expectScreen(page, EMPTY, 'New template');
    await expect(field(page, 'Text')).toHaveValue('Hi {{firstName}}');
    expect(await templates()).toHaveLength(part === 'reply' ? 2 : 1);
    await saving.repair();
    await save(page);
    await expectDraftOnScreen(page, 'June news');
    expect(await templateNames()).toEqual(['June news', SPRING.name]);
    expectOnlyConnectionCheck(outsideRequests);
  });
}

test('EC-047: without an answer, the choice can be opened again', async ({
  page,
  outsideRequests,
}) => {
  test.setTimeout(180_000);
  await seedAll();
  await openDraft(page);
  const reading = await hold(page, READING);
  await button(page, 'New template').click();
  await reading.started();
  reading.fail();
  await expect(page.getByRole('alert')).toContainText('internet connection', { timeout: 60_000 });
  await expectScreen(page, CHOICE, 'New template');
  await reading.repair();
  await expect(async () => {
    if (await button(page, 'Try again').isVisible()) await button(page, 'Try again').click();
    await expect(link(page, 'Empty')).toBeVisible();
  }).toPass({ timeout: 60_000 });
  expectOnlyConnectionCheck(outsideRequests);
});

test('EC-047: leaving during a slow "New template" does not pull her back', async ({ page }) => {
  await seedAll();
  await openDraft(page);
  const saving = await hold(page, SAVING);
  await button(page, 'New template').click();
  await saving.started();
  await link(page, 'Groups').click();
  await expectScreen(page, '#/groups', 'Groups');
  await saving.finish();
  await expectScreen(page, '#/groups', 'Groups');
});

test('EC-047: recipients that another device changed meanwhile stay', async ({ page }) => {
  await seedAll();
  await openDraft(page);
  await openEmpty(page);
  await write(page);
  await seed(draft(['Cleo'], { name: 'Changed', templateId: SPRING.id }));
  const [changed] = await campaigns();
  await save(page);
  await expectScreen(page, EDIT, 'Edit campaign');
  await expect(chosenTemplate(page)).toHaveText('June news');
  await expect(nameField(page)).toHaveValue('Changed');
  await expect(person(page, 'Cleo')).toBeChecked();
  await expect(selected(page)).toHaveText('1 customer selected');
  const added = (await templates()).find(({ name }) => name === 'June news')!;
  expect(await campaigns()).toEqual([{ ...changed, templateId: added.id }]);
  expect(changed!.customerIds).toEqual(idsOf('Cleo'));
});

test('EC-047: a template with a problem is refused, and the draft is unchanged', async ({
  page,
}) => {
  await seedAll();
  const before = await campaigns();
  await openDraft(page);
  await openEmpty(page);
  await write(page);
  await field(page, 'Text').fill('Hi {{nickname}}');
  await save(page);
  await expect(page.getByRole('alert')).toContainText('{{nickname}}');
  await expectScreen(page, EMPTY, 'New template');
  await expect(field(page, 'Text')).toHaveValue('Hi {{nickname}}');
  expect(await templateNames()).toEqual([SPRING.name]);
  expect(await campaigns()).toEqual(before);
  await field(page, 'Text').fill('Hi');
  await save(page);
  await expectDraftOnScreen(page, 'June news');
});

test('EC-047: "New template" waits while all customers are read, and then keeps them all', async ({
  page,
}) => {
  await seedAll();
  await openDraft(page);
  const reading = await hold(page, READING);
  await pressWithKeyboard(page, 'Select all customers');
  await reading.started();
  await expect(button(page, 'New template')).toHaveAttribute('aria-disabled', 'true');
  await pressWithKeyboard(page, 'New template');
  await page.waitForTimeout(500);
  await expectScreen(page, EDIT, 'Edit campaign');
  expect(await campaigns()).toMatchObject([{ customerIds: idsOf('Ana', 'Bea') }]);
  await reading.finish();
  await expect(selected(page)).toHaveText('3 customers selected');
  await expect(button(page, 'New template')).toBeFocused();
  await page.keyboard.press('Enter');
  await expectScreen(page, CHOICE, 'New template');
  expect(await campaigns()).toMatchObject([{ customerIds: idsOf(...PEOPLE) }]);
});

test('EC-047: a wrong address shows no editor', async ({ page }) => {
  await seedAll();
  await signIn(page);
  const other = `#/campaigns/${'f'.repeat(32)}/new-template`;
  for (const address of [other, `${other}/empty`, `${other}/promotion`]) {
    await page.goto(`/${address}`);
    await expect(page.getByText('This campaign draft does not exist.')).toBeVisible();
    await expect(page.getByRole('textbox')).toHaveCount(0);
  }
  for (const address of [`${CHOICE}/wrong`, '#/campaigns/wrong/new-template']) {
    await page.goto(`/${address}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found');
  }
  expect(await campaigns()).toHaveLength(1);
});

for (const { reason, alert } of [
  { reason: 'the draft was deleted', alert: 'Nothing was saved' },
  { reason: 'the connection is lost', alert: 'internet connection' },
  { reason: 'the name is too long', alert: 'The name is too long' },
]) {
  test(`EC-047: she sees why "New template" does not open when ${reason}`, async ({
    page,
    outsideRequests,
  }) => {
    test.setTimeout(120_000);
    await seedAll();
    await openDraft(page);
    await expect(person(page, 'Ana')).toBeChecked();
    if (reason === 'the draft was deleted') await removeDraft();
    if (reason === 'the name is too long') await nameField(page).fill('W'.repeat(101));
    if (reason === 'the connection is lost') (await hold(page, COMMIT)).fail();
    await button(page, 'New template').click();
    const message = page.getByRole('alert').filter({ hasText: alert });
    await expect(message).toBeVisible({ timeout: 90_000 });
    await expectScreen(page, EDIT, 'Edit campaign');
    expectOnlyConnectionCheck(outsideRequests);
    // The button is far above "Save", and a message outside the screen looks like a dead button.
    await expect(message).toBeInViewport();
  });
}

test('EC-047: every step fits a phone of 320 pixels with text of 200%', async ({ page }) => {
  await seedAll();
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page);
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  const expectFit = async () =>
    expect(await page.locator('html').evaluate((element) => element.scrollWidth)).toBeLessThan(321);
  await rows(page, 'Campaigns').getByRole('link').click();
  await expect(button(page, 'New template')).toBeVisible();
  await expectFit();
  await button(page, 'New template').click();
  await expect(link(page, 'Loyalty thank-you')).toBeVisible();
  await expectFit();
  await link(page, 'Empty').click();
  await write(page, 'W'.repeat(100));
  await expectFit();
  await removeDraft();
  await save(page);
  await expect(page.getByRole('alert')).toContainText('Your template was saved');
  await expectFit();
});
