import type { Page } from '@playwright/test';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { expect, test } from './support/test.ts';

const LIST = '#/templates';
const EXAMPLES = '#/templates/examples';
const PROMOTION = `${EXAMPLES}/promotion`;
const DOCUMENTS = `http://${FIRESTORE.host}:${FIRESTORE.port}/v1/projects/${PROJECT_ID}/databases/(default)/documents/templates`;

/** Written out here, so that a changed example cannot pass unnoticed. */
const PROMOTION_FIELDS = {
  'Template name': 'Promotion',
  Subject: '[discount] off [product name]',
  'Heading (optional)': 'A little treat for you',
  Text: `Hi {{firstName}},

It is a good time to treat yourself: you now get [discount] off [product name].

The offer ends on [last day of the offer].

How to order: [how to order]

Warm wishes,
[your name]`,
  'If the first name is missing': 'there',
  'If the last name is missing': '',
  'If the full name is missing': 'there',
  'Button label (optional)': '',
  'Button address (optional)': '',
};

interface Saved {
  name: string;
  fields: Record<string, { stringValue?: string }>;
}
/** Reads the database itself, so that a wrong screen cannot hide a wrong record. */
const stored = async () => {
  const response = await fetch(DOCUMENTS, { headers: { Authorization: 'Bearer owner' } });
  expect(response.status).toBe(200);
  const { documents = [] } = (await response.json()) as { documents?: Saved[] };
  return documents.map(({ name, fields }) => ({
    id: name.split('/').at(-1)!,
    name: fields['name']!.stringValue!,
    subject: fields['subject']!.stringValue!,
    text: fields['text']!.stringValue!,
  }));
};

const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true });
const examples = (page: Page) => page.getByRole('list', { name: 'Examples' }).getByRole('link');
const templates = (page: Page) => page.getByRole('list', { name: 'Templates' }).getByRole('link');
const question = (page: Page) => page.getByRole('dialog', { name: 'Discard your changes?' });
const answer = (page: Page, name: 'Keep editing' | 'Discard changes') =>
  question(page).getByRole('button', { name, exact: true }).click();
/** The address bar and the shown screen must always agree. */
const expectScreen = async (page: Page, address: string, heading: string) => {
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
  await expect.poll(() => new URL(page.url()).hash).toBe(address);
};
const expectPromotion = async (page: Page) => {
  await expectScreen(page, PROMOTION, 'New template');
  for (const [name, value] of Object.entries(PROMOTION_FIELDS)) {
    await expect(field(page, name)).toHaveValue(value);
  }
};
const signIn = async (page: Page) => {
  await page.goto(`/${LIST}`);
  await page.getByLabel('Email address').fill('owner@example.com');
  await button(page, 'Sign in for testing').click();
  await expect(link(page, 'Start from an example')).toBeVisible();
};
const openPromotion = async (page: Page) => {
  await link(page, 'Start from an example').click();
  await expectScreen(page, EXAMPLES, 'Start from an example');
  await link(page, 'Promotion').click();
  await expectPromotion(page);
};
const overflow = (page: Page, selector: string) =>
  page.locator(selector).evaluate((element) => element.scrollWidth - element.clientWidth);

test('EC-019 AC-1: "Start from an example" offers the four examples', async ({ page }) => {
  await signIn(page);
  await link(page, 'Start from an example').click();
  await expectScreen(page, EXAMPLES, 'Start from an example');
  await expect(examples(page)).toHaveText([
    'Announcement',
    'Promotion',
    'New product',
    'Loyalty thank-you',
  ]);
  const menu = page.getByRole('navigation', { name: 'Menu' });
  await expect(menu.getByRole('link', { name: 'Templates' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await page.reload();
  await expect(examples(page)).toHaveCount(4);
  await link(page, 'Back to Templates').click();
  await expectScreen(page, LIST, 'Templates');
});

test('EC-019 AC-2: "Promotion" opens in the editor, and saving makes her own template', async ({
  page,
}) => {
  await signIn(page);
  await openPromotion(page);
  expect(await stored()).toEqual([]);

  await button(page, 'Save').dblclick();
  await expectScreen(page, LIST, 'Templates');
  await expect(templates(page)).toHaveText([`Promotion${PROMOTION_FIELDS.Subject}`]);
  const saved = await stored();
  expect(saved.map(({ name, subject, text }) => ({ name, subject, text }))).toEqual([
    { name: 'Promotion', subject: PROMOTION_FIELDS.Subject, text: PROMOTION_FIELDS.Text },
  ]);
  expect(saved[0]!.id).toMatch(/^[0-9a-f]{32}$/);

  // It is an ordinary template now, which she can change after a reload.
  await page.reload();
  await templates(page).click();
  await expectScreen(page, `#/templates/${saved[0]!.id}`, 'Edit template');
  await expect(field(page, 'Text')).toHaveValue(PROMOTION_FIELDS.Text);
  await field(page, 'Subject').fill('Summer sale');
  await button(page, 'Save').click();
  await expect(templates(page)).toHaveText(['PromotionSummer sale']);
  expect(await stored()).toEqual([{ ...saved[0]!, subject: 'Summer sale' }]);
});

test('EC-019 AC-2: each example opens with its own content and can be saved as it is', async ({
  page,
}) => {
  await signIn(page);
  for (const [name, subject] of [
    ['Announcement', 'News from [business name]'],
    ['New product', 'New: [product name]'],
    ['Loyalty thank-you', 'A thank-you from [business name]'],
  ] as const) {
    await link(page, 'Start from an example').click();
    await link(page, name).click();
    await expect(field(page, 'Template name')).toHaveValue(name);
    await expect(field(page, 'Subject')).toHaveValue(subject);
    await expect(field(page, 'Text')).toHaveValue(/^Hi \{\{firstName\}\},\n/);
    await button(page, 'Save').click();
    await expectScreen(page, LIST, 'Templates');
  }
  await expect(templates(page)).toHaveCount(3);
});

test('EC-019 AC-3: "Promotion" keeps its original text after she changed and saved her own', async ({
  page,
}) => {
  await signIn(page);
  await openPromotion(page);
  await field(page, 'Subject').fill('Summer sale');
  await field(page, 'Heading (optional)').fill('Changed');
  await field(page, 'Text').fill('Hi {{lastName}}');
  await field(page, 'If the first name is missing').fill('friend');
  await button(page, 'Save').click();
  await expectScreen(page, LIST, 'Templates');

  await openPromotion(page);
  await page.reload();
  await expectPromotion(page);

  // Choosing it again makes a second template and leaves the first one alone.
  await button(page, 'Save').click();
  await expectScreen(page, LIST, 'Templates');
  await expect(templates(page)).toHaveCount(2);
  const saved = await stored();
  expect(new Set(saved.map(({ id }) => id)).size).toBe(2);
  expect(saved.map(({ name, text }) => [name, text]).sort()).toEqual(
    [
      ['Promotion', 'Hi {{lastName}}'],
      ['Promotion', PROMOTION_FIELDS.Text],
    ].sort(),
  );
});

test('EC-019: an untouched example closes without a question and saves nothing', async ({
  page,
}) => {
  const warnings: string[] = [];
  page.on('dialog', async (dialog) => {
    warnings.push(dialog.type());
    await dialog.accept();
  });
  await signIn(page);
  await openPromotion(page);
  await page.reload();
  await expectPromotion(page);
  await page.goBack();
  await expectScreen(page, EXAMPLES, 'Start from an example');
  await link(page, 'Promotion').click();
  await expectPromotion(page);
  await link(page, 'Cancel').click();
  await expectScreen(page, LIST, 'Templates');
  await expect(question(page)).toHaveCount(0);
  await expect(page.getByText('There are no templates yet.')).toBeVisible();
  expect(warnings).toEqual([]);
  expect(await stored()).toEqual([]);
});

test('EC-019: a changed example asks before Back and Cancel, and starts afresh afterwards', async ({
  page,
}) => {
  await signIn(page);
  await openPromotion(page);
  await field(page, 'Subject').fill('Changed');
  await page.goBack();
  await answer(page, 'Keep editing');
  await expectScreen(page, PROMOTION, 'New template');
  await expect(field(page, 'Subject')).toHaveValue('Changed');
  await page.goBack();
  await answer(page, 'Discard changes');
  await expectScreen(page, EXAMPLES, 'Start from an example');

  await link(page, 'Promotion').click();
  await expectPromotion(page);
  await field(page, 'Subject').fill('Changed');
  await link(page, 'Cancel').click();
  await expect(question(page)).toBeVisible();
  await answer(page, 'Discard changes');
  await expectScreen(page, LIST, 'Templates');
  await page.goBack();
  await expectPromotion(page);
  expect(await stored()).toEqual([]);
});

test('EC-019: the browser warns before a changed example is reloaded', async ({ page }) => {
  const warnings: string[] = [];
  page.on('dialog', async (dialog) => {
    warnings.push(dialog.type());
    await dialog.accept();
  });
  await signIn(page);
  await openPromotion(page);
  await field(page, 'Subject').click();
  await page.keyboard.type('!');
  await page.reload();
  await expectPromotion(page);
  expect(warnings).toEqual(['beforeunload']);
});

test('EC-019: after saving, Back does not return to the form of the example', async ({ page }) => {
  await signIn(page);
  await openPromotion(page);
  await button(page, 'Save').click();
  await expectScreen(page, LIST, 'Templates');
  await page.goBack();
  await expectScreen(page, EXAMPLES, 'Start from an example');
  expect(await stored()).toHaveLength(1);
});

test('EC-019: an unknown example address says that there is no page', async ({ page }) => {
  await signIn(page);
  for (const address of [`${EXAMPLES}/holiday`, `${EXAMPLES}/`, `${PROMOTION}/x`]) {
    await page.goto(`/${address}`);
    await expectScreen(page, address, 'Page not found');
    await expect(page.getByText('There is no page at this address.')).toBeVisible();
  }
});

test('EC-019: the examples fit a narrow phone with large text', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page);
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  expect(await overflow(page, 'html')).toBeLessThanOrEqual(0);
  await link(page, 'Start from an example').click();
  await expect(examples(page)).toHaveCount(4);
  expect(await overflow(page, 'html')).toBeLessThanOrEqual(0);
  for (const name of ['Announcement', 'Promotion', 'New product', 'Loyalty thank-you']) {
    await link(page, name).click();
    await expect(field(page, 'Template name')).toHaveValue(name);
    expect(await overflow(page, 'html')).toBeLessThanOrEqual(0);
    await page.goBack();
    await expect(examples(page)).toHaveCount(4);
  }
});
