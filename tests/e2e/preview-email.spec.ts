import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import { searchText } from '../../src/modules/contacts/customers.ts';
import { buildEmail } from '../../src/modules/sending/build-email.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { expect, test } from './support/test.ts';

const DATABASE = `http://${FIRESTORE.host}:${FIRESTORE.port}`;
const DOCUMENTS = `${DATABASE}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const ADMIN = { Authorization: 'Bearer owner' };
const SITE = 'http://127.0.0.1:4173';
const ID = 'a'.repeat(32);
const LIST = '#/templates';
const SPRING = `#/templates/${ID}`;
const SENDER = 'sender@example.com';
const HOUR = 60 * 60_000;
const OFFLINE =
  'The Email Console could not be reached. Check your internet connection and try again.';

const TEMPLATE = {
  subject: 'News for {{firstName}}',
  heading: 'Hello {{fullName}}',
  text: 'Hi {{firstName}},\n\nsee https://example.com/sale today.',
  buttonLabel: 'Shop now',
  buttonUrl: 'https://example.com/shop',
};
const FALLBACKS = { firstName: 'there', lastName: '', fullName: 'friend' };
const DETAILS = {
  name: 'Sunny Shop',
  address: '1 Example Street\nSampletown',
  email: 'shop@example.com',
  phone: '555 0100',
};

const texts = (values: Record<string, string>) =>
  Object.fromEntries(Object.entries(values).map(([name, stringValue]) => [name, { stringValue }]));
/** Writes past the security rules, as another device or the cloud job would. */
const put = async (path: string, fields: object) => {
  const response = await fetch(`${DOCUMENTS}/${path}`, {
    method: 'PATCH',
    headers: ADMIN,
    body: JSON.stringify({ fields }),
  });
  expect(response.status).toBe(200);
};
const remove = async (path: string) => {
  const response = await fetch(`${DOCUMENTS}/${path}`, { method: 'DELETE', headers: ADMIN });
  expect(response.status).toBe(200);
};
const idOf = (email: string) => createHash('sha256').update(email).digest('hex');
const codeOf = (email: string) => idOf(email).slice(0, 32);
const putTemplate = (changed: Partial<typeof TEMPLATE> = {}) =>
  put(`templates/${ID}`, {
    ...texts({ name: 'Spring news', ...TEMPLATE, ...changed }),
    fallbacks: { mapValue: { fields: texts(FALLBACKS) } },
    updatedAt: { timestampValue: '2026-01-05T09:00:00Z' },
  });
/** A customer with a later day is newer. */
const putCustomer = async (day: number, email: string, firstName = '', lastName = '') => {
  await put(`customers/${idOf(email)}`, {
    ...texts({
      email,
      firstName,
      lastName,
      firstNameLower: searchText(firstName),
      lastNameLower: searchText(lastName),
      linkCode: codeOf(email),
    }),
    createdAt: { timestampValue: `2026-01-0${day}T09:00:00Z` },
  });
  await put(`unsubscribeLinks/${codeOf(email)}`, {
    customerIds: { arrayValue: { values: [{ stringValue: idOf(email) }] } },
  });
};
const putDetails = (changed: Partial<typeof DETAILS> = {}) =>
  put('settings/business', texts({ ...DETAILS, ...changed }));
const putSender = async (age = 0) => {
  await put(`senders/${idOf(SENDER)}`, {
    ...texts({ email: SENDER }),
    lastRunAt: { timestampValue: new Date(Date.now() - age).toISOString() },
    emailsLeft: { integerValue: '100' },
  });
  await chooseSender(SENDER);
};
const chooseSender = (email: string) => put('settings/sender', texts({ senderId: idOf(email) }));
/** Everything is complete, and the customers are Ana, and the newer Mia. */
const seed = async () => {
  await putTemplate();
  await putCustomer(1, 'ana@example.com', 'Ana', 'Lopez');
  await putCustomer(2, 'mia@example.com', 'Mia', 'Stone');
  await putDetails();
  await putSender();
};
/** Everything in the database that a preview could change by mistake. */
const stored = () =>
  Promise.all(
    ['customers', 'suppressions', 'unsubscribeLinks', 'templates', 'settings', 'senders'].map(
      async (name) => {
        const response = await fetch(`${DOCUMENTS}/${name}`, { headers: ADMIN });
        expect(response.status).toBe(200);
        return [name, await response.json()] as [string, unknown];
      },
    ),
  );

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });
const preview = (page: Page) => page.getByRole('dialog', { name: 'Preview', exact: true });
const question = (page: Page) => page.getByRole('dialog', { name: 'Discard your changes?' });
const area = (page: Page) => preview(page).getByRole('region', { name: 'Email', exact: true });
const frame = (page: Page) => page.locator('iframe[title="Email preview"]');
const mail = (page: Page) => page.frameLocator('iframe[title="Email preview"]');
const from = (page: Page) => preview(page).getByRole('definition').nth(0);
const subject = (page: Page) => preview(page).getByRole('definition').nth(1);
const problems = (page: Page) =>
  preview(page).getByRole('region', { name: 'Problems in this email' }).locator('> ul > li');
const hash = (page: Page) => new URL(page.url()).hash;

const signIn = async (page: Page) => {
  await page.goto(`/${LIST}`);
  await page.getByLabel('Email address').fill('owner@example.com');
  await button(page, 'Sign in for testing').click();
  await expect(page.getByRole('link', { name: 'New template' })).toBeVisible();
};
const openEditor = async (page: Page) => {
  await signIn(page);
  await page.getByRole('list', { name: 'Templates' }).getByRole('link').click();
  await expect(button(page, 'Preview')).toBeVisible();
};
const openPreview = async (page: Page) => {
  await button(page, 'Preview').click();
  await expect(mail(page).getByText('Unsubscribe', { exact: true })).toBeVisible();
};
const search = async (page: Page, text: string) => {
  await preview(page).getByRole('searchbox').fill(text);
  await preview(page).getByRole('searchbox').press('Enter');
};
const choose = async (page: Page, text: string, name: string) => {
  await search(page, text);
  await preview(page).getByRole('button', { name, exact: true }).click();
  await expect(preview(page).getByText(`Shown for ${name}`, { exact: true })).toBeVisible();
};
const overflow = (page: Page, selector: string) =>
  page.locator(selector).evaluate((element) => element.scrollWidth - element.clientWidth);
/** The email has this width, and nothing of it is hidden or needs a scrollbar in the frame. */
const expectWholeEmail = async (page: Page, width: number) => {
  await expect
    .poll(() =>
      mail(page)
        .locator('html')
        .evaluate((html) => ({
          width: window.innerWidth,
          text: html.clientWidth,
          sideways: Math.max(0, html.scrollWidth - window.innerWidth),
          hidden: Math.max(0, html.scrollHeight - window.innerHeight),
          empty: window.innerHeight - html.getBoundingClientRect().height >= 1,
        })),
    )
    .toEqual({ width, text: width, sideways: 0, hidden: 0, empty: false });
  expect((await frame(page).boundingBox())!.width).toBeCloseTo(width, 1);
  // The area around it only scrolls sideways.
  expect(await area(page).evaluate((node) => node.scrollHeight - node.clientHeight)).toBe(0);
};

test('EC-018 AC-1: choosing Ana shows her name, and exactly the email of buildEmail()', async ({
  page,
  context,
}) => {
  await seed();
  await openEditor(page);
  await openPreview(page);
  await expect(subject(page)).toHaveText('News for Mia');
  await choose(page, 'ana', 'Ana Lopez ana@example.com');
  await expect(subject(page)).toHaveText('News for Ana');
  await expect(mail(page).getByRole('heading')).toHaveText('Hello Ana Lopez');
  await expect(mail(page).getByText('Hi Ana,', { exact: true })).toBeVisible();
  await expect(preview(page).getByRole('list', { name: 'Customers found' })).toHaveCount(0);

  const real = buildEmail({
    template: { ...TEMPLATE, fallbacks: FALLBACKS },
    pictures: [],
    customer: {
      email: 'ana@example.com',
      firstName: 'Ana',
      lastName: 'Lopez',
      linkCode: codeOf('ana@example.com'),
    },
    details: DETAILS,
    siteAddress: SITE,
  });
  if (real.status !== 'built') throw new Error(real.status);
  const shown = (await frame(page).getAttribute('srcdoc'))!;
  expect(
    shown
      .replace(/<style>.*<\/style>\n/, '')
      .replaceAll('<a role="link" aria-disabled="true"', '<a'),
  ).toBe(real.email.html.replace(/<a href="[^"]*"/g, '<a'));

  // It also looks the same, although the links were switched off.
  const other = await context.newPage();
  await other.setViewportSize({ width: 375, height: 800 });
  await other.setContent(real.email.html);
  // The shade of blue of a normal link differs between email programs, so only the button has an
  // exact color here. The others must differ from the text around them.
  const look = (links: Element[]) =>
    links.map((link) => {
      const { color, backgroundColor, textDecorationLine, fontSize } = getComputedStyle(link);
      const { width, height } = link.getBoundingClientRect();
      return {
        color: link.hasAttribute('style') ? color : 'any',
        standsOut: color !== getComputedStyle(link.parentElement!).color,
        backgroundColor,
        textDecorationLine,
        fontSize,
        width,
        height,
      };
    });
  const looks = await mail(page).locator('a').evaluateAll(look);
  expect(looks).toHaveLength(3);
  expect(looks).toEqual(await other.locator('a').evaluateAll(look));
  expect(await mail(page).locator('body').innerText()).toBe(
    await other.locator('body').innerText(),
  );
});

test('EC-018 AC-2: a customer without a name gets the fallback', async ({ page }) => {
  await seed();
  await putCustomer(3, 'noname@example.com');
  await openEditor(page);
  await openPreview(page);
  await choose(page, 'mia', 'Mia Stone mia@example.com');
  await expect(subject(page)).toHaveText('News for Mia');
  await choose(page, 'noname', 'noname@example.com');
  await expect(subject(page)).toHaveText('News for there');
  await expect(mail(page).getByRole('heading')).toHaveText('Hello friend');
  await expect(mail(page).getByText('Hi there,', { exact: true })).toBeVisible();
});

test('EC-018 AC-3: the sender, the business details and the unsubscribe link are visible', async ({
  page,
}) => {
  await seed();
  await openEditor(page);
  await openPreview(page);
  await expect(from(page)).toHaveText(`Sunny Shop <${SENDER}>`);
  const footer = mail(page).getByRole('paragraph').last();
  await expect(footer).toBeVisible();
  expect(await footer.innerText()).toBe(
    'Sunny Shop\n1 Example Street\nSampletown\nshop@example.com\n555 0100\nUnsubscribe',
  );
  await expect(mail(page).getByRole('link', { name: 'Unsubscribe' })).toBeVisible();
  await expect(problems(page)).toHaveCount(0);
  await expect(preview(page).getByRole('link')).toHaveCount(0);
});

test('EC-018 AC-4: names the missing details, links to Settings and still shows the rest', async ({
  page,
}) => {
  await seed();
  await putDetails({ address: '', email: '', phone: '' });
  await openEditor(page);
  await openPreview(page);
  await expect(problems(page)).toHaveCount(1);
  await expect(problems(page).getByRole('listitem')).toHaveText([
    'Mailing address',
    'Contact email address or phone number',
  ]);
  await expect(mail(page).getByText('Hi Mia,', { exact: true })).toBeVisible();
  await expect(mail(page).getByText('Sunny Shop')).toBeVisible();
  await preview(page).getByRole('link', { name: 'Business details in Settings' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Settings');
  await expect(preview(page)).toHaveCount(0);
  await expect(question(page)).toHaveCount(0);

  // Afterwards the preview is complete.
  await field(page, 'Mailing address').fill('2 Example Street');
  await field(page, 'Contact phone number').fill('555 0199');
  await button(page, 'Save').click();
  await expect(page.getByText('The business details were saved.')).toBeVisible();
  await page.goBack();
  await openPreview(page);
  await expect(problems(page)).toHaveCount(0);
  await expect(mail(page).getByText('2 Example Street')).toBeVisible();
});

test('EC-018 AC-4: an empty template without any data names every problem', async ({ page }) => {
  await signIn(page);
  await page.getByRole('link', { name: 'New template' }).click();
  await field(page, 'Button label (optional)').fill('Shop now');
  await openPreview(page);
  await expect(
    preview(page).getByText('There are no customers yet, so this is the made-up customer Ana'),
  ).toBeVisible();
  await expect(problems(page)).toHaveText([
    /Business nameMailing addressContact email address or phone number/,
    'The subject is empty.',
    'The text is empty.',
    /^The button is not shown/,
  ]);
  await expect(from(page)).toContainText('No sending account chosen');
  for (const text of ['[Text]', '[Business name]', '[Mailing address]']) {
    await expect(mail(page).getByText(text)).toBeVisible();
  }
  await button(page, 'Close preview').click();
  await field(page, 'Text').fill('Hi {{fullName}}');
  await openPreview(page);
  await expect(mail(page).getByText('Hi Ana Example', { exact: true })).toBeVisible();
});

test('EC-018 AC-5: pressing the links in the email does nothing at all', async ({
  page,
  context,
  isMobile,
}) => {
  await seed();
  await openEditor(page);
  await openPreview(page);
  await choose(page, 'ana', 'Ana Lopez ana@example.com');
  const before = await stored();
  const srcdoc = await frame(page).getAttribute('srcdoc');
  expect(srcdoc).not.toContain(codeOf('ana@example.com'));
  const requests: string[] = [];
  // The connection to the database can stay open, and stored() checks what is in there.
  context.on('request', (request) => {
    if (!request.url().startsWith(DATABASE)) requests.push(request.url());
  });
  const address = page.url();
  const steps = await page.evaluate(() => window.history.length);

  const links = mail(page).locator('a');
  await expect(links).toHaveText(['https://example.com/sale', 'Shop now', 'Unsubscribe']);
  for (const link of await links.all()) {
    // They are marked as disabled, so Playwright would wait without "force".
    await link.click({ force: true });
    await link.click({ force: true, button: 'middle' });
    await link.click({ force: true, modifiers: ['Control'] });
    await link.click({ force: true, modifiers: ['Shift'] });
    if (isMobile) await link.tap({ force: true });
    await link.focus();
    await page.keyboard.press('Enter');
  }
  // No link can be reached with the keyboard either.
  await area(page).focus();
  for (let step = 0; step < 5; step += 1) {
    await page.keyboard.press('Tab');
    expect(
      await links.evaluateAll((all) => all.some((link) => link === document.activeElement)),
    ).toBe(false);
  }
  // Time for a wrong request or tab to appear.
  await page.waitForTimeout(500);
  expect(requests).toEqual([]);
  expect(context.pages()).toHaveLength(1);
  expect(page.url()).toBe(address);
  expect(await page.evaluate(() => window.history.length)).toBe(steps);
  expect(
    await mail(page)
      .locator('html')
      .evaluate(() => window.location.href),
  ).toBe('about:srcdoc');
  await expect(mail(page).getByText('Hi Ana,', { exact: true })).toBeVisible();
  expect(await stored()).toEqual(before);
});

test('EC-018 AC-5: nothing in a name, template or business detail runs or loads', async ({
  page,
}) => {
  const attack = (place: string) =>
    `</title></style><script>top.document.title='hacked'</script><img src="https://${place}.example.com/x.png" onerror="top.document.title='hacked'">`;
  const name = `<img src=x onerror="top.document.title='hacked'">`;
  await seed();
  await putTemplate({
    subject: `${attack('subject')}{{firstName}}`,
    heading: attack('heading'),
    text: `${attack('text')}\n\n<meta http-equiv="refresh" content="0;url=https://refresh.example.com">\n\n<a href="https://typed.example.com">typed</a> {{firstName}}\n\njavascript:alert(1) https://example.com/"onclick="alert(1)`,
    buttonLabel: name,
    buttonUrl: 'javascript:alert(1)',
  });
  await putDetails({ name, address: attack('address'), phone: name });
  await putCustomer(3, 'eva@example.com', name, attack('customer'));
  const dialogs: string[] = [];
  page.on('dialog', async (dialog) => {
    dialogs.push(dialog.message());
    await dialog.dismiss();
  });
  await openEditor(page);
  await openPreview(page);
  await expect(subject(page)).toHaveText(`${attack('subject')}${name}`);
  await expect(from(page)).toHaveText(`${name} <${SENDER}>`);
  await expect(mail(page).getByRole('heading')).toHaveText(attack('heading'));
  await expect(mail(page).getByText('<meta http-equiv="refresh"')).toBeVisible();
  await expect(mail(page).locator('img, script, iframe, form, [onclick], [onerror]')).toHaveCount(
    0,
  );
  await expect(mail(page).locator('meta[http-equiv], [href], [src]')).toHaveCount(0);
  await expect(preview(page).locator('img, script')).toHaveCount(0);
  await search(page, 'eva@');
  await expect(preview(page).getByRole('list', { name: 'Customers found' })).toContainText(name);
  // The fixture also fails the test when anything outside this computer was asked for.
  await page.waitForTimeout(300);
  await expect(page).toHaveTitle(/Edit template/);
  expect(dialogs).toEqual([]);

  // Even code that got into the frame could not run.
  await mail(page)
    .locator('body')
    .evaluate((body) => {
      const script = body.ownerDocument.createElement('script');
      script.textContent = "top.document.title = 'hacked'";
      body.append(script);
    });
  await expect(page).toHaveTitle(/Edit template/);
});

test('EC-018 AC-6: shows unsaved text, and keeps it and its question after closing', async ({
  page,
}) => {
  await seed();
  const before = await stored();
  await openEditor(page);
  const typed = {
    'Template name': 'Changed name',
    Subject: 'Changed for {{firstName}}',
    'Heading (optional)': 'Changed heading',
    Text: 'Changed text for {{firstName}}',
    'If the first name is missing': 'you',
    'Button label (optional)': 'Changed button',
  };
  for (const [label, value] of Object.entries(typed)) await field(page, label).fill(value);
  await openPreview(page);
  await expect(subject(page)).toHaveText('Changed for Mia');
  await expect(mail(page).getByRole('heading')).toHaveText('Changed heading');
  await expect(mail(page).getByText('Changed text for Mia', { exact: true })).toBeVisible();
  await expect(mail(page).getByText('Changed button', { exact: true })).toBeVisible();
  await choose(page, 'ana', 'Ana Lopez ana@example.com');
  await expect(mail(page).getByText('Changed text for Ana', { exact: true })).toBeVisible();
  await button(page, 'Close preview').click();
  await expect(preview(page)).toHaveCount(0);
  await expect(button(page, 'Preview')).toBeFocused();
  for (const [label, value] of Object.entries(typed)) {
    await expect(field(page, label)).toHaveValue(value);
  }
  // Searching and closing saved nothing.
  expect(await stored()).toEqual(before);

  await page.getByRole('link', { name: 'Cancel', exact: true }).click();
  await question(page).getByRole('button', { name: 'Keep editing' }).click();
  await expect(field(page, 'Text')).toHaveValue(typed.Text);

  // Another change is in the next preview, and saving still works.
  await field(page, 'Text').fill('Second text');
  await openPreview(page);
  await expect(mail(page).getByText('Second text', { exact: true })).toBeVisible();
  await button(page, 'Close preview').click();
  await button(page, 'Save').click();
  await expect.poll(() => hash(page)).toBe(LIST);
  expect(JSON.stringify(await stored())).toContain('Second text');
});

test('EC-018 AC-6: an unchanged template asks nothing, and the Back button leaves in one step', async ({
  page,
}) => {
  await seed();
  await openEditor(page);
  await openPreview(page);
  // Each email is a new frame, which must not add a step.
  await choose(page, 'ana', 'Ana Lopez ana@example.com');
  await choose(page, 'mia', 'Mia Stone mia@example.com');
  await page.goBack();
  await expect.poll(() => hash(page)).toBe(LIST);
  await expect(preview(page)).toHaveCount(0);
  await expect(question(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Templates');

  await page.goForward();
  await openPreview(page);
  await button(page, 'Close preview').click();
  await page.getByRole('link', { name: 'Cancel', exact: true }).click();
  await expect.poll(() => hash(page)).toBe(LIST);
  await expect(question(page)).toHaveCount(0);
});

test('EC-018 AC-6: Back and a link to Settings ask while the preview is open', async ({ page }) => {
  await seed();
  await remove('settings/sender');
  await openEditor(page);
  await field(page, 'Text').fill('Changed');
  await openPreview(page);
  await page.goBack();
  await expect(question(page)).toBeVisible();
  await question(page).getByRole('button', { name: 'Keep editing' }).click();
  await expect(question(page)).toHaveCount(0);
  // The browser reports a closed dialog a moment after hiding it, and then the address returns.
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe(SPRING);
  await expect(mail(page).getByText('Changed', { exact: true })).toBeVisible();

  // Escape closes only the question, and then the preview.
  await preview(page).getByRole('link', { name: 'Sending account in Settings' }).click();
  await expect(question(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(question(page)).toHaveCount(0);
  await expect(preview(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(preview(page)).toHaveCount(0);
  await expect(field(page, 'Text')).toHaveValue('Changed');

  await openPreview(page);
  await page.goBack();
  await question(page).getByRole('button', { name: 'Discard changes' }).click();
  await expect.poll(() => hash(page)).toBe(LIST);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Templates');
});

test('EC-018: works with the keyboard, and the focus is never lost', async ({ page }) => {
  await seed();
  await openEditor(page);
  await button(page, 'Preview').press('Enter');
  await expect(button(page, 'Close preview')).toBeFocused();
  await expect(mail(page).getByText('Hi Mia,', { exact: true })).toBeVisible();
  await search(page, 'ana');
  await button(page, 'Ana Lopez ana@example.com').press('Enter');
  await expect(preview(page).getByRole('region', { name: 'Finished email' })).toBeFocused();
  await expect(subject(page)).toHaveText('News for Ana');
  await preview(page).getByRole('radio', { name: 'Phone' }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(preview(page).getByRole('radio', { name: 'Computer' })).toBeChecked();
  await expectWholeEmail(page, 600);
  await page.keyboard.press('Escape');
  await expect(preview(page)).toHaveCount(0);
  await expect(button(page, 'Preview')).toBeFocused();
  expect(hash(page)).toBe(SPRING);
});

test('EC-018 AC-7: the whole email is 375 or 600 pixels wide', async ({ page }) => {
  await seed();
  await openEditor(page);
  await openPreview(page);
  await expect(preview(page).getByRole('radio', { name: 'Phone' })).toBeChecked();
  await expectWholeEmail(page, 375);
  for (const [name, width] of [
    ['Computer', 600],
    ['Phone', 375],
    ['Computer', 600],
  ] as const) {
    await preview(page).getByRole('radio', { name }).check();
    await expectWholeEmail(page, width);
  }
  // The width stays when another customer is chosen.
  await choose(page, 'ana', 'Ana Lopez ana@example.com');
  await expectWholeEmail(page, 600);
  expect(await overflow(page, 'html')).toBeLessThanOrEqual(0);
  expect(await overflow(page, 'dialog')).toBeLessThanOrEqual(0);
});

for (const { name, content } of [
  { name: 'a very long word', content: { text: 'W'.repeat(3000), heading: 'W'.repeat(150) } },
  { name: 'a long button label', content: { buttonLabel: 'W'.repeat(50) } },
  { name: 'a long text', content: { text: 'Some more words.\n\n'.repeat(500) } },
]) {
  test(`EC-018 AC-7: the whole email is visible with ${name}, also on a narrow phone`, async ({
    page,
  }) => {
    await seed();
    await putTemplate({ subject: 'W'.repeat(150), ...content });
    await putDetails({ name: 'W'.repeat(100), address: 'W'.repeat(500) });
    await putCustomer(3, `${'w'.repeat(242)}@example.com`, 'W'.repeat(100), 'M'.repeat(100));
    await openEditor(page);
    await openPreview(page);
    await expectWholeEmail(page, 375);
    await preview(page).getByRole('radio', { name: 'Computer' }).check();
    await expectWholeEmail(page, 600);

    await page.setViewportSize({ width: 320, height: 640 });
    await page.addStyleTag({ content: 'html { font-size: 200% }' });
    await search(page, 'w'.repeat(100));
    await expect(preview(page).getByRole('list', { name: 'Customers found' })).toBeVisible();
    for (const [width, radio] of [
      [600, 'Computer'],
      [375, 'Phone'],
    ] as const) {
      await preview(page).getByRole('radio', { name: radio }).check();
      await expectWholeEmail(page, width);
      expect(await overflow(page, 'html')).toBeLessThanOrEqual(0);
      expect(await overflow(page, 'dialog')).toBeLessThanOrEqual(0);
    }
    // The right side of the email can be reached.
    expect(
      await area(page).evaluate((node) => {
        node.scrollLeft = 10_000;
        return Math.round(node.scrollLeft + node.clientWidth);
      }),
    ).toBe(375);
  });
}

for (const { state, prepare, shown, reason } of [
  {
    state: 'is not chosen',
    prepare: () => remove('settings/sender'),
    shown: 'No sending account chosen',
    reason: 'No sending account is chosen, so nothing can be sent.',
  },
  {
    state: 'is not connected',
    prepare: () => chooseSender('other@example.com'),
    shown: 'Sunny Shop <unknown address>',
    reason: 'The chosen sending account is not connected',
  },
  {
    state: 'is not responding',
    prepare: () => putSender(2 * HOUR),
    shown: `Sunny Shop <${SENDER}>`,
    reason: 'The chosen sending account is not responding',
  },
  {
    state: 'has a damaged entry',
    prepare: () => put(`senders/${idOf(SENDER)}`, {}),
    shown: 'Sunny Shop <unknown address>',
    reason: 'The chosen sending account is not responding',
  },
]) {
  test(`EC-018 AC-3: a sending account that ${state} is explained`, async ({ page }) => {
    await seed();
    await prepare();
    await openEditor(page);
    await openPreview(page);
    await expect(from(page).getByRole('paragraph').first()).toHaveText(shown);
    await expect(from(page)).toContainText(reason);
    await expect(mail(page).getByText('Hi Mia,', { exact: true })).toBeVisible();
    await from(page).getByRole('link', { name: 'Sending account in Settings' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Settings');
    await expect(preview(page)).toHaveCount(0);
  });
}

test('EC-018: an unsubscribed customer can be shown, and a deleted one is explained', async ({
  page,
}) => {
  await seed();
  await put(`suppressions/${idOf('ana@example.com')}`, {
    unsubscribedAt: { timestampValue: '2026-01-05T09:00:00Z' },
    unsubscribedVia: { stringValue: 'link' },
  });
  await openEditor(page);
  await openPreview(page);
  const before = await stored();
  await choose(page, 'ana', 'Ana Lopez ana@example.com');
  await expect(mail(page).getByText('Hi Ana,', { exact: true })).toBeVisible();
  expect(await stored()).toEqual(before);

  await search(page, 'mia');
  await expect(button(page, 'Mia Stone mia@example.com')).toBeVisible();
  await remove(`customers/${idOf('mia@example.com')}`);
  await button(page, 'Mia Stone mia@example.com').click();
  await expect(preview(page).getByRole('alert')).toHaveText(
    'This customer was deleted or has another address now. Please search again.',
  );
  await expect(frame(page)).toHaveCount(0);
  await choose(page, 'ana', 'Ana Lopez ana@example.com');
  await expect(preview(page).getByRole('alert')).toHaveCount(0);
  await search(page, 'mia');
  await expect(preview(page).getByText('No customers found')).toBeVisible();
});

test('EC-018: a slow answer shows that it is loading, and closing it early is safe', async ({
  page,
}) => {
  await seed();
  await openEditor(page);
  const held = Promise.withResolvers<void>();
  await page.route(`${DATABASE}/**`, async (route) => {
    await held.promise;
    await route.continue();
  });
  await button(page, 'Preview').click();
  await expect(preview(page).getByRole('status')).toHaveText('Loading…');
  await expect(frame(page)).toHaveCount(0);
  await button(page, 'Close preview').click();
  await expect(preview(page)).toHaveCount(0);
  await button(page, 'Preview').click();
  await expect(preview(page).getByRole('status')).toHaveText('Loading…');
  held.resolve();
  await expect(mail(page).getByText('Hi Mia,', { exact: true })).toBeVisible({ timeout: 30_000 });
});

test('EC-018: a lost connection is explained, and trying again works', async ({
  page,
  outsideRequests,
}) => {
  test.setTimeout(240_000);
  // The Firestore library waits longer after each failure.
  const slowly = { timeout: 40_000 };
  const block = () => page.route(`${DATABASE}/**`, (route) => route.abort('internetdisconnected'));
  const unblock = () => page.unroute(`${DATABASE}/**`);
  await seed();
  await openEditor(page);
  await field(page, 'Text').fill('Changed for {{firstName}}');
  await block();
  await button(page, 'Preview').click();
  await expect(preview(page).getByRole('alert')).toHaveText(OFFLINE, slowly);
  await unblock();
  await button(page, 'Try again').click();
  await expect(mail(page).getByText('Changed for Mia')).toBeVisible(slowly);

  await search(page, 'ana');
  await expect(button(page, 'Ana Lopez ana@example.com')).toBeVisible(slowly);
  await block();
  await button(page, 'Ana Lopez ana@example.com').click();
  await expect(preview(page).getByRole('alert')).toHaveText(OFFLINE, slowly);
  // The email of the customer before must not stay as if it were hers.
  await expect(frame(page)).toHaveCount(0);
  await unblock();
  await button(page, 'Try again').click();
  await expect(mail(page).getByText('Changed for Ana')).toBeVisible(slowly);
  await button(page, 'Close preview').click();
  await expect(field(page, 'Text')).toHaveValue('Changed for {{firstName}}');

  // The Firestore library itself asks for this picture after a lost connection. It stays blocked.
  const others = outsideRequests
    .splice(0)
    .filter((url) => !url.startsWith('https://www.google.com/images/cleardot.gif?'));
  expect(others).toEqual([]);
});

// The preview removes the address of the unsubscribe link, so only this problem shows which address
// the panel really used. The link must begin with the address where the panel is open.
for (const { origin, expected } of [
  { origin: 'http://localhost:4173', expected: [] },
  {
    origin: 'http://[::1]:4173',
    expected: [
      'The unsubscribe link cannot work at the web address where the Email Console is open now.',
    ],
  },
]) {
  test(`EC-018 AC-3: the panel at ${origin} uses its own address for the unsubscribe link`, async ({
    page,
    context,
  }) => {
    // The test server does not listen at [::1], so its answers from SITE are used there. Chrome does
    // not know that such a page is local, and would not let it use the emulators without asking.
    if (origin.includes('[::1]')) {
      await context.grantPermissions(['local-network-access'], { origin });
      await page.route(
        (url) => url.origin === origin,
        async (route) => {
          const url = route.request().url().replace(origin, SITE);
          await route.fulfill({ response: await route.fetch({ url }) });
        },
      );
    }
    await seed();
    await page.goto(`${origin}/${LIST}`);
    await page.getByLabel('Email address').fill('owner@example.com');
    await button(page, 'Sign in for testing').click();
    await page.getByRole('list', { name: 'Templates' }).getByRole('link').click();
    await openPreview(page);
    expect(new URL(page.url()).origin).toBe(origin);
    await expect(mail(page).getByText('Hi Mia,', { exact: true })).toBeVisible();
    await expect(problems(page)).toHaveText(expected);
  });
}
