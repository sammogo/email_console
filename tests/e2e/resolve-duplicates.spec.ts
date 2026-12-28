import type { Page } from '@playwright/test';
import { expect, test } from './support/test.ts';

const HEADINGS = ['Row', 'Email address', 'First name', 'Last name', 'Status'];
const NEUTRAL = 'Neutral greeting, no name in emails';
const ANA = ['5, 8', 'ana@example.com', 'Ana', 'Lopez', 'Subscribed'];
const INFO_STATUS = 'Subscribed, Unsubscribed';

const input = (page: Page) => page.getByLabel('Customer file (CSV)');
const conflict = (page: Page, email: string) =>
  page.getByRole('group', { name: email, exact: true });
const option = (page: Page, email: string, name: string) =>
  conflict(page, email).getByRole('radio', { name, exact: true });
const openCount = (page: Page) =>
  page.getByRole('status').filter({ hasText: /(need a|needs a|has a) choice\.$/ });
const importButton = (page: Page) => page.getByRole('button', { name: 'Import customers' });
const neutralForAll = (page: Page) =>
  page.getByRole('button', { name: 'Neutral greeting for all remaining' });
const table = (page: Page) =>
  page
    .getByRole('row')
    .evaluateAll((rows) =>
      rows.map((row) => [...row.children].map(({ textContent }) => textContent)),
    );
const openCheck = async (page: Page) => {
  await page.goto('/#/customers/import');
  await page.getByLabel('Email address').fill('owner@example.com');
  await page.getByRole('button', { name: 'Sign in for testing' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Check a customer file');
};

test('EC-009 AC-4, AC-7: the import button is disabled next to the number of open conflicts, and a picked name gives one customer', async ({
  page,
}) => {
  await openCheck(page);
  await input(page).setInputFiles('tests/fixtures/shared-addresses.csv');
  await expect(openCount(page)).toHaveText('3 addresses still need a choice.');
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(conflict(page, 'info@example.com').locator('label')).toHaveText([
    'Ana',
    'Mia Stone',
    'Neutral greeting',
  ]);
  await expect(conflict(page, 'home@home.test').locator('label')).toHaveText([
    'Ida',
    'Ina',
    'Neutral greeting',
  ]);
  expect(await table(page)).toEqual([HEADINGS, ANA]);
  await importButton(page).scrollIntoViewIfNeeded();
  await expect(importButton(page)).toBeDisabled();
  await expect(openCount(page)).toBeInViewport();

  await option(page, 'info@example.com', 'Mia Stone').click();
  await expect(openCount(page)).toHaveText('2 addresses still need a choice.');
  const mia = ['2, 3, 10', 'info@example.com', 'Mia', 'Stone', INFO_STATUS];
  expect(await table(page)).toEqual([HEADINGS, mia, ANA]);

  await option(page, 'shop@example.org', 'Zoë <b>Lee</b>').click();
  await expect(openCount(page)).toHaveText('1 address still needs a choice.');
  await expect(importButton(page)).toBeDisabled();
  await option(page, 'home@home.test', 'Ina').click();
  await expect(openCount(page)).toHaveText('Every address has a choice.');
  const shop = ['4, 6', 'shop@example.org', 'Zoë', '<b>Lee</b>', ''];
  const home = (name: string) => ['7, 9, 11', 'home@home.test', name, '', ''];
  expect(await table(page)).toEqual([HEADINGS, mia, shop, ANA, home('Ina')]);

  // The owner corrects herself with the keyboard.
  await page.keyboard.press('ArrowUp');
  await expect(option(page, 'home@home.test', 'Ida')).toBeChecked();
  expect(await table(page)).toEqual([HEADINGS, mia, shop, ANA, home('Ida')]);

  // Saving comes with EC-010.
  await expect(importButton(page)).toBeDisabled();
  await expect(importButton(page)).toHaveAccessibleDescription(
    'Importing is not possible yet. Nothing on this page is saved.',
  );
});

test('EC-009 AC-5, AC-6: a neutral greeting shows no name, for one address or for all remaining ones', async ({
  page,
}) => {
  await openCheck(page);
  await input(page).setInputFiles('tests/fixtures/shared-addresses.csv');
  await option(page, 'info@example.com', 'Neutral greeting').click();
  await expect(openCount(page)).toHaveText('2 addresses still need a choice.');
  const info = ['2, 3, 10', 'info@example.com', NEUTRAL, INFO_STATUS];
  expect(await table(page)).toEqual([HEADINGS, info, ANA]);

  // Choosing the same file again, by clicking as the owner does, starts with 3 open conflicts.
  const chooser = page.waitForEvent('filechooser');
  await input(page).click();
  await (await chooser).setFiles('tests/fixtures/shared-addresses.csv');
  await expect(openCount(page)).toHaveText('3 addresses still need a choice.');
  await neutralForAll(page).click();
  await expect(openCount(page)).toHaveText('Every address has a choice.');
  const shop = ['4, 6', 'shop@example.org', NEUTRAL, ''];
  const home = ['7, 9, 11', 'home@home.test', NEUTRAL, ''];
  expect(await table(page)).toEqual([HEADINGS, info, shop, ANA, home]);

  // One of them can still get a name, and the button then leaves it alone. Playwright does not click
  // a button with aria-disabled, but the keyboard still reaches it.
  await option(page, 'home@home.test', 'Ida').click();
  await neutralForAll(page).press('Enter');
  expect(await table(page)).toEqual([
    HEADINGS,
    info,
    shop,
    ANA,
    ['7, 9, 11', 'home@home.test', 'Ida', '', ''],
  ]);
});

test('EC-009 AC-4, AC-6: 40 conflicts with long texts stay usable on a narrow phone with large letters', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openCheck(page);
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  const long = `${'a'.repeat(240)}@example.com`;
  const addresses = [long, ...Array.from({ length: 39 }, (_, index) => `c${index}@example.com`)];
  const rows = addresses.flatMap((email) => [`${email},Ana`, `${email},${'W'.repeat(100)}`]);
  await input(page).setInputFiles({
    name: 'many.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(['Email,First name', ...rows].join('\n')),
  });
  await expect(openCount(page)).toHaveText('40 addresses still need a choice.');
  const overflow = () =>
    page.locator('html').evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(await overflow()).toBeLessThanOrEqual(0);
  const heights = await page
    .locator('label', { has: page.getByRole('radio') })
    .evaluateAll((labels) => labels.map((label) => label.getBoundingClientRect().height));
  expect(heights).toHaveLength(120);
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);

  // A tap on the text is enough.
  await conflict(page, 'c38@example.com').getByText('Ana', { exact: true }).click();
  await expect(openCount(page)).toHaveText('39 addresses still need a choice.');
  await neutralForAll(page).click();
  await expect(openCount(page)).toHaveText('Every address has a choice.');
  // The 40 customers are all in the table, not only the first 20.
  const shown = await table(page);
  expect(shown).toHaveLength(41);
  expect(shown[1]).toEqual(['2, 3', long, NEUTRAL, '']);
  expect(shown[40]).toEqual(['80, 81', 'c38@example.com', 'Ana', '', '']);
  expect(await overflow()).toBeLessThanOrEqual(0);
});
