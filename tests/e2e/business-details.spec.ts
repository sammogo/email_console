import type { Locator, Page } from '@playwright/test';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { expect, test } from './support/test.ts';

const NAME = 'Business name';
const ADDRESS = 'Mailing address';
const EMAIL = 'Contact email address';
const PHONE = 'Contact phone number';
const CONTACT = 'Contact email address or phone number';
const FIELDS = [NAME, ADDRESS, EMAIL, PHONE];
const ENTRY = `http://${FIRESTORE.host}:${FIRESTORE.port}/v1/projects/${PROJECT_ID}/databases/(default)/documents/settings/business`;

/** By its name for screen readers. getByLabel() would add the text in a text area to its label. */
const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });
const save = (page: Page) => page.getByRole('button', { name: 'Save', exact: true }).click();
const saved = async (page: Page) => {
  await save(page);
  await expect(page.getByRole('status')).toHaveText('The business details were saved.');
};
const missing = (page: Page) => page.getByRole('region', { name: 'Missing details' });
const missingParts = (page: Page) => missing(page).getByRole('listitem');
const preview = (page: Page) => page.getByRole('region', { name: 'Footer preview' });
const footer = (page: Page) => preview(page).getByRole('paragraph');

const signIn = async (page: Page) => {
  await page.goto('/#/settings');
  await page.getByLabel('Email address').fill('owner@example.com');
  await page.getByRole('button', { name: 'Sign in for testing' }).click();
  await expect(field(page, NAME)).toBeVisible();
};
const expectFields = async (page: Page, values: string[]) => {
  for (const [index, label] of FIELDS.entries()) {
    await expect(field(page, label)).toHaveValue(values[index]!);
  }
};
/** Reads the database itself, so that a wrong screen cannot hide a wrong record. */
const stored = async () => {
  const response = await fetch(ENTRY, { headers: { Authorization: 'Bearer owner' } });
  if (response.status === 404) return undefined;
  expect(response.status).toBe(200);
  const { fields } = (await response.json()) as {
    fields: Record<string, { stringValue: string }>;
  };
  return Object.fromEntries(
    Object.entries(fields).map(([name, { stringValue }]) => [name, stringValue]),
  );
};
/** The height at which each piece of text is really drawn. */
const heightsOf = (element: Locator, pieces: string[]) =>
  element.evaluate((node, texts) => {
    const text = node.firstChild!;
    return texts.map((piece) => {
      const start = text.textContent!.indexOf(piece);
      if (start < 0) throw new Error(`"${piece}" is not shown.`);
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, start + piece.length);
      return range.getBoundingClientRect().top;
    });
  }, pieces);
const expectNoSidewaysScroll = async (page: Page) => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
};

for (const { contact, email, phone } of [
  { contact: 'an email address and a phone number', email: 'Shop@example.com', phone: '555 0100' },
  { contact: 'only an email address', email: 'shop@example.com', phone: '' },
  { contact: 'only a phone number', email: '', phone: '+1 555 0100' },
]) {
  test(`EC-015 AC-1: the details with ${contact} are still there after a reload`, async ({
    page,
  }) => {
    await signIn(page);
    await expectFields(page, ['', '', '', '']);
    const address = '1 Example Street\n\nSampletown';
    await field(page, NAME).fill('Zoë’s Shop');
    await field(page, ADDRESS).fill(address);
    await field(page, EMAIL).fill(email);
    await field(page, PHONE).fill(phone);
    await saved(page);
    await page.reload();
    await expectFields(page, ['Zoë’s Shop', address, email, phone]);
    await expect(missing(page)).toHaveCount(0);
    expect(await stored()).toEqual({ name: 'Zoë’s Shop', address, email, phone });
  });
}

test('EC-015 AC-3: the message lists what is missing in the saved details, not in the typed ones', async ({
  page,
}) => {
  await signIn(page);
  await expect(missing(page)).toContainText('No email can be sent yet.');
  await expect(missingParts(page)).toHaveText([NAME, ADDRESS, CONTACT]);

  // Typing alone changes nothing, and a blank text counts as missing.
  await field(page, NAME).fill('Sunny Shop');
  await field(page, ADDRESS).fill(' \n ');
  await field(page, PHONE).fill('   ');
  await expect(missingParts(page)).toHaveText([NAME, ADDRESS, CONTACT]);
  await saved(page);
  await expect(missingParts(page)).toHaveText([ADDRESS, CONTACT]);
  await page.reload();
  await expect(missing(page)).toContainText('No email can be sent yet.');
  await expect(missingParts(page)).toHaveText([ADDRESS, CONTACT]);
  expect(await stored()).toEqual({ name: 'Sunny Shop', address: '', email: '', phone: '' });

  await field(page, ADDRESS).fill('1 Example Street');
  await field(page, PHONE).fill('555 0100');
  await saved(page);
  await expect(missing(page)).toHaveCount(0);

  await field(page, NAME).fill('');
  await expect(missing(page)).toHaveCount(0);
  await saved(page);
  await expect(missingParts(page)).toHaveText([NAME]);
});

test('EC-015 AC-4: the preview follows the typing and really shows the line breaks', async ({
  page,
}) => {
  await signIn(page);
  await expect(preview(page)).toContainText('The footer is still empty.');
  await field(page, NAME).pressSequentially('Sunny Shop');
  await expect(footer(page)).toHaveText('Sunny Shop');
  await field(page, ADDRESS).pressSequentially('1 Example Street\n\nSampletown');
  await field(page, EMAIL).pressSequentially('shop@example.com');
  await field(page, PHONE).pressSequentially('555 0100');

  // innerText has a line break only where the browser shows one.
  await expect
    .poll(() => footer(page).innerText())
    .toBe('Sunny Shop\n1 Example Street\n\nSampletown\nshop@example.com\n555 0100');
  const [name, street, town, email, phone] = await heightsOf(footer(page), [
    'Sunny Shop',
    '1 Example Street',
    'Sampletown',
    'shop@example.com',
    '555 0100',
  ]);
  const line = street! - name!;
  expect(line).toBeGreaterThan(10);
  // The empty line takes up space too.
  expect(town! - street!).toBeCloseTo(2 * line, 0);
  expect(email! - town!).toBeCloseTo(line, 0);
  expect(phone! - email!).toBeCloseTo(line, 0);
  // Nothing was saved by typing.
  expect(await stored()).toBeUndefined();
});

test('EC-015 AC-4: HTML characters appear as typed, also after a reload', async ({ page }) => {
  await signIn(page);
  const address = `<b>1 Example Street</b> &amp; Co<br>\n<img src=x onerror="document.title='hacked'">`;
  await field(page, NAME).fill('<i>Shop</i>');
  await field(page, ADDRESS).fill(address);
  const expectAsTyped = async () => {
    await expect.poll(() => footer(page).innerText()).toBe(`<i>Shop</i>\n${address}`);
    await expect(preview(page).locator('b, i, img, br')).toHaveCount(0);
  };
  await expectAsTyped();
  await saved(page);
  await page.reload();
  await expect(field(page, ADDRESS)).toHaveValue(address);
  await expectAsTyped();
  await expect(page).toHaveTitle(/Settings/);
});

test('EC-015 AC-4: the longest texts do not make the page scroll sideways', async ({ page }) => {
  await signIn(page);
  await field(page, NAME).fill('W'.repeat(100));
  await field(page, ADDRESS).fill('W'.repeat(500));
  await field(page, EMAIL).fill(`${'w'.repeat(242)}@example.com`);
  await field(page, PHONE).fill('5'.repeat(50));
  await expect(footer(page)).toContainText('W'.repeat(500));
  await expectNoSidewaysScroll(page);
  await saved(page);
  await expectNoSidewaysScroll(page);

  await page.setViewportSize({ width: 320, height: 640 });
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  await expectNoSidewaysScroll(page);
  // The text itself also stays inside the page, and is not cut off.
  const box = (await footer(page).boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(320);
  expect(await footer(page).evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
});

test('EC-015 AC-6: an invalid email address is refused, also with a valid phone number', async ({
  page,
}) => {
  await signIn(page);
  await field(page, NAME).fill('Sunny Shop');
  await field(page, ADDRESS).fill('1 Example Street');
  await field(page, EMAIL).fill('shop@example');
  await field(page, PHONE).fill('555 0100');
  await save(page);
  await expect(page.getByRole('alert')).toHaveText(
    'Please check the email address. It should look like ana@example.com.',
  );
  await expectFields(page, ['Sunny Shop', '1 Example Street', 'shop@example', '555 0100']);
  await expect(missingParts(page)).toHaveText([NAME, ADDRESS, CONTACT]);
  expect(await stored()).toBeUndefined();
  await field(page, EMAIL).fill('');
  await saved(page);
  await expect(missing(page)).toHaveCount(0);
});

test('EC-015: the app and the database allow the same longest texts', async ({ page }) => {
  await signIn(page);
  // The app counts an emoji as two characters.
  for (const [label, limit, reason] of [
    [NAME, 100, 'The business name can have up to 100 characters.'],
    [ADDRESS, 500, 'The mailing address can have up to 500 characters.'],
    [PHONE, 50, 'The phone number can have up to 50 characters.'],
  ] as const) {
    for (const longest of ['é'.repeat(limit), '🌻'.repeat(limit / 2)]) {
      await field(page, label).fill(`${longest}a`);
      await save(page);
      await expect(page.getByRole('alert')).toHaveText(reason);
      await field(page, label).fill(longest);
      await saved(page);
    }
  }
});
