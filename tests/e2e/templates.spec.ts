import type { Page } from '@playwright/test';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { expect, test } from './support/test.ts';

const NAME = 'Template name';
const SUBJECT = 'Subject';
const HEADING = 'Heading (optional)';
const TEXT = 'Text';
const NO_FIRST = 'If the first name is missing';
const NO_LAST = 'If the last name is missing';
const NO_FULL = 'If the full name is missing';
const LABEL = 'Button label (optional)';
const ADDRESS = 'Button address (optional)';
const LIST = '#/templates';
const NEW = '#/templates/new';
const DOCUMENTS = `http://${FIRESTORE.host}:${FIRESTORE.port}/v1/projects/${PROJECT_ID}/databases/(default)/documents/templates`;
const ADMIN = { Authorization: 'Bearer owner' };

interface Value {
  stringValue?: string;
  mapValue?: { fields: Record<string, Value> };
}
interface Saved {
  name: string;
  fields: Record<string, Value>;
}
/** Reads the database itself, so that a wrong screen cannot hide a wrong record. */
const stored = async () => {
  const response = await fetch(DOCUMENTS, { headers: ADMIN });
  expect(response.status).toBe(200);
  const { documents = [] } = (await response.json()) as { documents?: Saved[] };
  return documents.map(({ name, fields }) => ({
    id: name.split('/').at(-1)!,
    name: fields['name']!.stringValue!,
    subject: fields['subject']!.stringValue!,
    text: fields['text']!.stringValue!,
  }));
};
const storedNames = async () => (await stored()).map(({ name }) => name).sort();
/** Puts a template in the database, as another device would. */
const seed = async (id: string, name: string, text = 'Hi you') => {
  const string = (stringValue: string) => ({ stringValue });
  const response = await fetch(`${DOCUMENTS}/${id}`, {
    method: 'PATCH',
    headers: ADMIN,
    body: JSON.stringify({
      fields: {
        name: string(name),
        subject: string('Hello'),
        heading: string(''),
        text: string(text),
        buttonLabel: string(''),
        buttonUrl: string(''),
        fallbacks: {
          mapValue: {
            fields: { firstName: string('there'), lastName: string(''), fullName: string('there') },
          },
        },
        updatedAt: { timestampValue: '2026-01-05T09:00:00Z' },
      },
    }),
  });
  expect(response.status).toBe(200);
};
const removeElsewhere = async (id: string) => {
  const response = await fetch(`${DOCUMENTS}/${id}`, { method: 'DELETE', headers: ADMIN });
  expect(response.status).toBe(200);
};

/** By its name for screen readers. getByLabel() would add the text in a text area to its label. */
const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true });
const rows = (page: Page) => page.getByRole('list', { name: 'Templates' }).getByRole('listitem');
const rowLink = (page: Page, name: string) =>
  rows(page).getByRole('link').filter({ hasText: name });
const save = (page: Page) => button(page, 'Save').click();
const question = (page: Page) => page.getByRole('dialog', { name: 'Discard your changes?' });
const answer = (page: Page, name: 'Keep editing' | 'Discard changes') =>
  question(page).getByRole('button', { name, exact: true }).click();
const hash = (page: Page) => new URL(page.url()).hash;
/** The address bar and the shown screen must always agree. */
const expectScreen = async (page: Page, address: string, heading: string) => {
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
  await expect.poll(() => hash(page)).toBe(address);
};
const fill = async (page: Page, values: Record<string, string>) => {
  for (const [label, value] of Object.entries(values)) await field(page, label).fill(value);
};
const expectValues = async (page: Page, values: Record<string, string>) => {
  for (const [label, value] of Object.entries(values)) {
    await expect(field(page, label)).toHaveValue(value);
  }
};
const signIn = async (page: Page) => {
  await page.goto(`/${LIST}`);
  await page.getByLabel('Email address').fill('owner@example.com');
  await button(page, 'Sign in for testing').click();
  await expect(link(page, 'New template')).toBeVisible();
};
const ID = 'a'.repeat(32);
const SPRING = `#/templates/${ID}`;
/** Home, then the list, then the template, so that the Back button has real targets. */
const openSpring = async (page: Page) => {
  await seed(ID, 'Spring news');
  await signIn(page);
  await rowLink(page, 'Spring news').click();
  await expect(field(page, TEXT)).toHaveValue('Hi you');
  await expectScreen(page, SPRING, 'Edit template');
};
const cursor = (page: Page) =>
  field(page, TEXT).evaluate((box: HTMLTextAreaElement) => [box.selectionStart, box.selectionEnd]);
const select = (page: Page, start: number, end: number) =>
  field(page, TEXT).evaluate(
    (box: HTMLTextAreaElement, [from, to]) => {
      box.focus();
      box.setSelectionRange(from!, to!);
    },
    [start, end],
  );
const overflow = (page: Page, selector: string) =>
  page.locator(selector).evaluate((element) => element.scrollWidth - element.clientWidth);

test('EC-016 AC-1: a new template is listed, and everything in it is there after a reload', async ({
  page,
}) => {
  await signIn(page);
  await expect(page.getByText('There are no templates yet.')).toBeVisible();
  await link(page, 'New template').click();
  await expectScreen(page, NEW, 'New template');
  const values = {
    [NAME]: 'Spring news',
    [SUBJECT]: 'Zoë’s news for {{firstName}} 🌷',
    [HEADING]: '<b>Spring</b> &amp; you',
    [TEXT]: `Hi {{fullName}},\n\n<img src=x onerror="document.title='hacked'">\nBye`,
    [NO_FIRST]: 'friend',
    [NO_LAST]: 'of ours',
    [NO_FULL]: '',
    [LABEL]: 'See more',
    [ADDRESS]: 'https://example.com/spring?a=1&b=2',
  };
  await fill(page, values);
  await save(page);
  await expectScreen(page, LIST, 'Templates');
  await expect(rows(page).getByRole('link')).toHaveText([`Spring news${values[SUBJECT]}`]);
  await page.reload();
  await expect(rows(page)).toHaveCount(1);
  await rowLink(page, 'Spring news').click();
  await expectScreen(page, `#/templates/${(await stored())[0]!.id}`, 'Edit template');
  await expectValues(page, values);
  await page.reload();
  await expectValues(page, values);
  await expect(page).toHaveTitle(/Edit template/);
});

test('EC-016 AC-2: a changed copy leaves "Spring news" alone, and copying twice makes two names', async ({
  page,
}) => {
  await seed(ID, 'Spring news');
  await signIn(page);
  await button(page, 'Copy Spring news').click();
  await expect(field(page, NAME)).toHaveValue('Spring news (copy)');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Edit template');
  expect(hash(page)).not.toBe(SPRING);
  await expectValues(page, { [SUBJECT]: 'Hello', [TEXT]: 'Hi you' });
  await fill(page, { [SUBJECT]: 'Changed', [TEXT]: 'Changed text' });
  await save(page);
  await expect(rows(page).getByRole('link')).toHaveText([
    'Spring newsHello',
    'Spring news (copy)Changed',
  ]);
  await page.reload();
  await rowLink(page, 'Spring newsHello').click();
  await expectScreen(page, SPRING, 'Edit template');
  await expectValues(page, { [NAME]: 'Spring news', [SUBJECT]: 'Hello', [TEXT]: 'Hi you' });

  await link(page, 'Cancel').click();
  await button(page, 'Copy Spring news').dblclick();
  await expect(field(page, NAME)).toHaveValue('Spring news (copy 2)');
  expect(await storedNames()).toEqual([
    'Spring news',
    'Spring news (copy 2)',
    'Spring news (copy)',
  ]);
});

test('EC-016 AC-3: a template is deleted only after confirming', async ({ page }) => {
  await seed(ID, 'Spring news');
  await seed('b'.repeat(32), 'Summer news');
  await signIn(page);
  await button(page, 'Delete Spring news').click();
  const dialog = page.getByRole('dialog', { name: 'Delete template?' });
  await expect(dialog).toContainText('Spring news will be deleted. This cannot be undone.');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(rows(page)).toHaveCount(2);
  expect(await storedNames()).toEqual(['Spring news', 'Summer news']);

  await button(page, 'Delete Spring news').click();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(rows(page).getByRole('link')).toHaveText(['Summer newsHello']);
  await page.reload();
  await expect(rows(page).getByRole('link')).toHaveText(['Summer newsHello']);
  expect(await storedNames()).toEqual(['Summer news']);
});

test('EC-016 AC-4: "First name" is inserted at the cursor, where typing then goes on', async ({
  page,
}) => {
  await openSpring(page);
  await field(page, TEXT).click();
  await page.keyboard.press('Control+Home');
  for (let step = 0; step < 3; step += 1) await page.keyboard.press('ArrowRight');
  await button(page, 'First name').click();
  await expect(field(page, TEXT)).toHaveValue('Hi {{firstName}}you');
  await expect(field(page, TEXT)).toBeFocused();
  expect(await cursor(page)).toEqual([16, 16]);
  await page.keyboard.type(', ');
  await expect(field(page, TEXT)).toHaveValue('Hi {{firstName}}, you');

  // Two in a row.
  await button(page, 'Last name').click();
  await button(page, 'Full name').click();
  await expect(field(page, TEXT)).toHaveValue('Hi {{firstName}}, {{lastName}}{{fullName}}you');
  expect(await cursor(page)).toEqual([42, 42]);

  // It replaces a selection.
  await select(page, 3, 42);
  await button(page, 'First name').click();
  await expect(field(page, TEXT)).toHaveValue('Hi {{firstName}}you');
  expect(await cursor(page)).toEqual([16, 16]);
  await save(page);
  await expectScreen(page, LIST, 'Templates');
  expect((await stored())[0]!.text).toBe('Hi {{firstName}}you');
});

test('EC-016 AC-4: a name can be inserted before the text was touched', async ({ page }) => {
  await signIn(page);
  await link(page, 'New template').click();
  await button(page, 'First name').click();
  await expect(field(page, TEXT)).toHaveValue('{{firstName}}');
  await expect(field(page, TEXT)).toBeFocused();
  await page.keyboard.type('!');
  await expect(field(page, TEXT)).toHaveValue('{{firstName}}!');

  await seed(ID, 'Spring news');
  await page.goto(`/${LIST}`);
  await answer(page, 'Discard changes');
  await page.reload();
  await rowLink(page, 'Spring news').click();
  await expect(field(page, TEXT)).toHaveValue('Hi you');
  await button(page, 'First name').click();
  // The cursor is at one of the two ends. Nothing is lost or split.
  await expect(field(page, TEXT)).toHaveValue(
    /^(\{\{firstName\}\}Hi you|Hi you\{\{firstName\}\})$/,
  );
});

test('EC-016 AC-5: problems are named, and nothing is saved until they are corrected', async ({
  page,
}) => {
  await signIn(page);
  await link(page, 'New template').click();
  await save(page);
  await expect(page.getByRole('alert').getByRole('listitem')).toHaveText([
    'The template name is empty.',
    'The subject is empty.',
    'The text is empty.',
  ]);
  await fill(page, {
    [NAME]: 'Spring news',
    [SUBJECT]: 'Hello',
    [TEXT]: 'Hi {{nickname}}',
    [LABEL]: 'See more',
    [ADDRESS]: 'http://example.com',
  });
  await save(page);
  await expect(page.getByRole('alert').getByRole('listitem')).toHaveText([
    /unknown field "\{\{nickname\}\}"/,
    /must start with "https:\/\/"/,
  ]);
  expect(await stored()).toEqual([]);
  await fill(page, { [TEXT]: 'Hi', [ADDRESS]: 'https://example.com' });
  await save(page);
  await expectScreen(page, LIST, 'Templates');
  expect(await storedNames()).toEqual(['Spring news']);
});

for (const { name, address, heading } of [
  { name: 'Customers', address: '#/customers', heading: 'Customers' },
  { name: 'Templates', address: LIST, heading: 'Templates' },
  { name: 'Cancel', address: LIST, heading: 'Templates' },
]) {
  test(`EC-016 AC-6: the link "${name}" asks before changes are discarded`, async ({ page }) => {
    await openSpring(page);
    await field(page, TEXT).fill('Changed');
    await link(page, name).click();
    await expect(question(page)).toContainText('Your changes are not saved yet.');
    await expectScreen(page, SPRING, 'Edit template');
    await answer(page, 'Keep editing');
    await expect(question(page)).toHaveCount(0);
    await expect(field(page, TEXT)).toHaveValue('Changed');
    await expectScreen(page, SPRING, 'Edit template');

    // Escape also keeps the changes.
    await link(page, name).click();
    await expect(question(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(question(page)).toHaveCount(0);
    await expect(field(page, TEXT)).toHaveValue('Changed');

    await link(page, name).click();
    await answer(page, 'Discard changes');
    await expect(question(page)).toHaveCount(0);
    await expectScreen(page, address, heading);
    expect((await stored())[0]!.text).toBe('Hi you');

    // Back returns to the saved template, without a question.
    await page.goBack();
    await expectScreen(page, SPRING, 'Edit template');
    await expect(field(page, TEXT)).toHaveValue('Hi you');
    await expect(question(page)).toHaveCount(0);
  });
}

test('EC-016 AC-6: the Back button asks each time, and the address and screen always agree', async ({
  page,
}) => {
  await openSpring(page);
  await field(page, TEXT).fill('Changed');
  for (let time = 0; time < 2; time += 1) {
    await page.goBack();
    await expect(question(page)).toBeVisible();
    await expect(field(page, TEXT)).toHaveValue('Changed');
    await answer(page, 'Keep editing');
    await expect(question(page)).toHaveCount(0);
    await expect(field(page, TEXT)).toHaveValue('Changed');
    await expectScreen(page, SPRING, 'Edit template');
  }
  await page.goBack();
  await answer(page, 'Discard changes');
  await expect(question(page)).toHaveCount(0);
  await expectScreen(page, LIST, 'Templates');
  await rowLink(page, 'Spring news').click();
  await expect(field(page, TEXT)).toHaveValue('Hi you');
  await page.goBack();
  await expect(question(page)).toHaveCount(0);
  await expectScreen(page, LIST, 'Templates');
});

test('EC-016 AC-6: a new template asks too, and signing out waits for the answer', async ({
  page,
}) => {
  await signIn(page);
  await link(page, 'New template').click();
  await field(page, NAME).fill('Draft');
  await page.goBack();
  await answer(page, 'Keep editing');
  await expectScreen(page, NEW, 'New template');
  await expect(field(page, NAME)).toHaveValue('Draft');

  await button(page, 'Sign out').click();
  await expect(question(page)).toBeVisible();
  await answer(page, 'Keep editing');
  await expect(field(page, NAME)).toHaveValue('Draft');
  await button(page, 'Sign out').click();
  await answer(page, 'Discard changes');
  await expect(button(page, 'Sign in for testing')).toBeVisible();
  await expect(question(page)).toHaveCount(0);
  expect(await stored()).toEqual([]);
});

test('EC-016 AC-6: the browser warns before a reload only while there are changes', async ({
  page,
}) => {
  const warnings: string[] = [];
  page.on('dialog', async (dialog) => {
    warnings.push(dialog.type());
    await dialog.accept();
  });
  await openSpring(page);
  await field(page, TEXT).click();
  await page.reload();
  await expect(field(page, TEXT)).toHaveValue('Hi you');
  expect(warnings).toEqual([]);
  await field(page, TEXT).click();
  await page.keyboard.type('!');
  await page.reload();
  await expect(field(page, TEXT)).toHaveValue('Hi you');
  expect(warnings).toEqual(['beforeunload']);
});

test('EC-016 AC-6: nothing is asked without changes, after typing a change back, or after saving', async ({
  page,
}) => {
  const warnings: string[] = [];
  page.on('dialog', async (dialog) => {
    warnings.push(dialog.type());
    await dialog.accept();
  });
  await openSpring(page);
  await link(page, 'Customers').click();
  await expectScreen(page, '#/customers', 'Customers');
  await page.goBack();
  await expect(field(page, TEXT)).toHaveValue('Hi you');

  await field(page, TEXT).press('Control+End');
  await page.keyboard.type('!');
  await page.keyboard.press('Backspace');
  await page.goBack();
  await expect(question(page)).toHaveCount(0);
  await expectScreen(page, LIST, 'Templates');

  await rowLink(page, 'Spring news').click();
  await field(page, TEXT).fill('Changed');
  await save(page);
  await expectScreen(page, LIST, 'Templates');
  await expect(question(page)).toHaveCount(0);
  await link(page, 'Groups').click();
  await expectScreen(page, '#/groups', 'Groups');
  await page.reload();
  await expectScreen(page, '#/groups', 'Groups');
  expect(warnings).toEqual([]);
  expect((await stored())[0]!.text).toBe('Changed');
});

test('EC-016: a template that is deleted on another device can be saved as a new one', async ({
  page,
}) => {
  await openSpring(page);
  await field(page, TEXT).fill('Changed');
  await removeElsewhere(ID);
  await save(page);
  await expect(page.getByRole('alert')).toContainText('was deleted on another device');
  expect(await stored()).toEqual([]);
  await link(page, 'Customers').click();
  await answer(page, 'Keep editing');
  await expect(field(page, TEXT)).toHaveValue('Changed');
  await button(page, 'Save as a new template').click();
  await expectScreen(page, LIST, 'Templates');
  const [created, ...others] = await stored();
  expect(others).toEqual([]);
  expect(created).toMatchObject({ name: 'Spring news', text: 'Changed' });
  expect(created!.id).not.toBe(ID);

  // Copying one that is gone. The list must be loaded before the other device deletes it.
  await expect(rows(page)).toHaveCount(1);
  await removeElsewhere(created!.id);
  await button(page, 'Copy Spring news').click();
  await expect(page.getByRole('alert')).toHaveText(
    'Nothing was copied. This template was deleted on another device.',
  );
  await expectScreen(page, LIST, 'Templates');
  expect(await stored()).toEqual([]);
});

test('EC-016: the last of two saves wins', async ({ page }) => {
  await openSpring(page);
  await field(page, TEXT).fill('Mine');
  await seed(ID, 'Other device', 'Theirs');
  await save(page);
  await expect(rows(page).getByRole('link')).toHaveText(['Spring newsHello']);
  expect(await stored()).toEqual([{ id: ID, name: 'Spring news', subject: 'Hello', text: 'Mine' }]);
});

test('EC-016: saving and copying again after a lost reply make no second template', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await signIn(page);
  /** The change arrives, but every reply is lost until the connection is back. */
  const loseReplies = () =>
    page.route(/documents:commit/, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await route.fetch();
      await route.fulfill({
        status: 403,
        headers: {
          'access-control-allow-origin': new URL(page.url()).origin,
          'access-control-allow-credentials': 'true',
        },
        json: { error: { code: 403, message: 'Refused.', status: 'PERMISSION_DENIED' } },
      });
    });
  await link(page, 'New template').click();
  await fill(page, { [NAME]: 'Spring news', [SUBJECT]: 'Hello', [TEXT]: 'Hi' });
  await loseReplies();
  await save(page);
  await expect(page.getByRole('alert')).toBeVisible({ timeout: 20_000 });
  expect(await storedNames()).toEqual(['Spring news']);
  await page.unroute(/documents:commit/);
  await field(page, TEXT).fill('Hi again');
  await save(page);
  await expectScreen(page, LIST, 'Templates');
  expect((await stored()).map(({ text }) => text)).toEqual(['Hi again']);

  await loseReplies();
  await button(page, 'Copy Spring news').click();
  await expect(page.getByRole('alert')).toBeVisible({ timeout: 20_000 });
  await page.unroute(/documents:commit/);
  await button(page, 'Copy Spring news').click();
  await expect(field(page, NAME)).toHaveValue('Spring news (copy)');
  expect(await storedNames()).toEqual(['Spring news', 'Spring news (copy)']);
});

test('EC-016: the app and the database allow the same longest texts', async ({ page }) => {
  test.setTimeout(90_000);
  await openSpring(page);
  await fill(page, { [LABEL]: 'See more', [ADDRESS]: 'https://example.com' });
  // The app counts an emoji as two characters.
  for (const [label, limit] of [
    [NAME, 100],
    [SUBJECT, 150],
    [HEADING, 150],
    [TEXT, 10_000],
    [LABEL, 50],
    [NO_FIRST, 100],
    [NO_LAST, 100],
    [NO_FULL, 100],
  ] as const) {
    for (const longest of ['é'.repeat(limit), '🌷'.repeat(limit / 2)]) {
      await field(page, label).fill(`${longest}a`);
      await save(page);
      await expect(page.getByRole('alert')).toContainText(
        `is too long. It can have up to ${limit.toLocaleString('en-US')} characters.`,
      );
      await field(page, label).fill(longest);
      await save(page);
      await expectScreen(page, LIST, 'Templates');
      await rows(page).getByRole('link').click();
      await expect(field(page, label)).toHaveValue(longest);
    }
  }
});

test('EC-016: the longest texts fit a narrow phone with large text', async ({ page }) => {
  const name = 'W'.repeat(100);
  await seed(ID, name, 'W'.repeat(500));
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page);
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  await expect(rows(page)).toHaveCount(1);
  expect(await overflow(page, 'html')).toBeLessThanOrEqual(0);
  await button(page, `Delete ${name}`).click();
  expect(await overflow(page, 'dialog')).toBeLessThanOrEqual(0);
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

  await rows(page).getByRole('link').click();
  await fill(page, { [SUBJECT]: `{{${'w'.repeat(140)}}}`, [ADDRESS]: 'http://example.com' });
  expect(await overflow(page, 'html')).toBeLessThanOrEqual(0);
  await save(page);
  await expect(page.getByRole('alert')).toBeVisible();
  expect(await overflow(page, 'html')).toBeLessThanOrEqual(0);
  await link(page, 'Cancel').click();
  await expect(question(page)).toBeVisible();
  expect(await overflow(page, 'dialog')).toBeLessThanOrEqual(0);
  await answer(page, 'Discard changes');
  await expectScreen(page, LIST, 'Templates');
  await button(page, `Copy ${name}`).click();
  await expect(field(page, NAME)).toHaveValue(`${'W'.repeat(93)} (copy)`);
  expect(await overflow(page, 'html')).toBeLessThanOrEqual(0);
});

test('EC-016 AC-5: fields in the words for a missing name are refused, also when saving as new', async ({
  page,
}) => {
  await openSpring(page);
  await fill(page, {
    [NO_FIRST]: '{{nickname}}',
    [NO_LAST]: 'dear {{ LASTNAME }}',
    [NO_FULL]: '{fullName}',
  });
  const refused = ['first', 'last', 'full'].map(
    (name) =>
      `The text for a missing ${name} name cannot contain a field such as {{firstName}}. Use ordinary words.`,
  );
  const problems = page.getByRole('alert').getByRole('listitem');
  await save(page);
  await expect(problems).toHaveText(refused);
  await expectScreen(page, SPRING, 'Edit template');

  await fill(page, { [NO_FIRST]: 'there', [NO_LAST]: '', [NO_FULL]: 'there', [TEXT]: 'Changed' });
  await removeElsewhere(ID);
  await save(page);
  await expect(button(page, 'Save as a new template')).toBeVisible();
  await fill(page, { [NO_FULL]: '{{fullName' });
  await button(page, 'Save as a new template').click();
  await expect(problems).toHaveText([refused[2]!]);
  expect(await stored()).toEqual([]);
});

test('EC-016: saving and deleting a customer, and deleting a group, still lead to the right screen', async ({
  page,
}) => {
  await signIn(page);
  await link(page, 'Customers').click();
  await field(page, 'First name (optional)').fill('Ana');
  await field(page, 'Email address').fill('ana@example.com');
  await button(page, 'Add customer').click();
  await page.getByRole('list', { name: 'Customers' }).getByRole('link').click();
  await link(page, 'Edit or delete').click();
  await field(page, 'First name (optional)').fill('Anabel');
  await button(page, 'Save').click();
  await expect(page.getByRole('definition').first()).toHaveText('Anabel');
  await expect.poll(() => hash(page)).toMatch(/^#\/customers\/[0-9a-f]{64}$/);

  const confirmDelete = () =>
    page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await link(page, 'Edit or delete').click();
  await button(page, 'Delete customer').click();
  await confirmDelete();
  await expectScreen(page, '#/customers', 'Customers');

  await link(page, 'Groups').click();
  await page.getByLabel('Group name').fill('Loyal customers');
  await button(page, 'Create group').click();
  await page.getByRole('list', { name: 'Groups' }).getByRole('link').click();
  await button(page, 'Delete group').click();
  await confirmDelete();
  await expectScreen(page, '#/groups', 'Groups');
  await expect(page.getByRole('list', { name: 'Groups' })).toHaveCount(0);
});

test('EC-016 AC-6: a slow copy does not pull her away from another screen', async ({ page }) => {
  await seed(ID, 'Spring news');
  await signIn(page);
  const held = Promise.withResolvers<void>();
  const asked = Promise.withResolvers<void>();
  await page.route(/documents:commit/, async (route) => {
    if (route.request().method() === 'POST') {
      asked.resolve();
      await held.promise;
    }
    await route.continue();
  });
  await button(page, 'Copy Spring news').click();
  await asked.promise;
  await link(page, 'New template').click();
  await field(page, NAME).fill('Draft');
  const answered = page.waitForResponse(
    (response) => response.url().includes('documents:commit') && response.status() === 200,
  );
  held.resolve();
  await answered;
  await expect.poll(storedNames).toEqual(['Spring news', 'Spring news (copy)']);
  // Time for a wrong change of the address to happen.
  await page.waitForTimeout(500);
  await expect(question(page)).toHaveCount(0);
  await expectScreen(page, NEW, 'New template');
  await expect(field(page, NAME)).toHaveValue('Draft');
});
