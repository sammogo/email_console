import type { Locator, Page } from '@playwright/test';
import { buildEmail } from '../../src/modules/sending/build-email.ts';
import type { TemplatePicture } from '../../src/modules/templates/pictures.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { CORNERS, draw, look } from './support/photos.ts';
import { expect, test } from './support/test.ts';

const DATABASE = `http://${FIRESTORE.host}:${FIRESTORE.port}`;
const DOCUMENTS = `${DATABASE}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const ADMIN = { Authorization: 'Bearer owner' };
const ID = 'a'.repeat(32);
const PICTURES = `templates/${ID}/pictures`;
const FALLBACKS = { firstName: 'there', lastName: '', fullName: 'there' };
const TEMPLATE = {
  subject: 'Roses',
  heading: 'Fresh roses',
  text: 'Hi {{firstName}},\n\nsee https://example.com/sale today.',
  buttonLabel: 'Shop now',
  buttonUrl: 'https://example.com/shop',
};
const DETAILS = {
  name: 'Sunny Shop',
  address: '1 Example Street',
  email: 'shop@example.com',
  phone: '',
};
/** Space beside the content of the email, on each side. */
const SIDE = 16;
const WIDTHS = [
  ['Phone', 375],
  ['Computer', 600],
] as const;

const texts = (values: Record<string, string>) =>
  Object.fromEntries(Object.entries(values).map(([name, stringValue]) => [name, { stringValue }]));
/** Writes past the security rules. */
const put = async (path: string, fields: object) => {
  const response = await fetch(`${DOCUMENTS}/${path}`, {
    method: 'PATCH',
    headers: ADMIN,
    body: JSON.stringify({ fields }),
  });
  expect(response.status).toBe(200);
};
const putPicture = (number: number, data: Buffer, alt: string) =>
  put(`${PICTURES}/${number}`, {
    ...texts({ type: 'image/jpeg', alt, position: 'above' }),
    data: { bytesValue: data.toString('base64') },
    width: { integerValue: '100' },
    height: { integerValue: '50' },
  });
interface Entry {
  fields: Record<string, { stringValue: string; integerValue: string; bytesValue: string }>;
}
const storedPictures = async (): Promise<TemplatePicture[]> => {
  const response = await fetch(`${DOCUMENTS}/${PICTURES}`, { headers: ADMIN });
  expect(response.status).toBe(200);
  const { documents = [] } = (await response.json()) as { documents?: Entry[] };
  return documents.map(({ fields }) => ({
    data: new Uint8Array(Buffer.from(fields['data']!.bytesValue, 'base64')),
    type: 'image/jpeg',
    width: Number(fields['width']!.integerValue),
    height: Number(fields['height']!.integerValue),
    alt: fields['alt']!.stringValue,
    position: fields['position']!.stringValue as TemplatePicture['position'],
  }));
};
const seed = async (changed: Partial<typeof TEMPLATE> = {}) => {
  await put(`templates/${ID}`, {
    ...texts({ name: 'Spring news', ...TEMPLATE, ...changed }),
    fallbacks: { mapValue: { fields: texts(FALLBACKS) } },
    updatedAt: { timestampValue: '2026-01-05T09:00:00Z' },
  });
  await put('settings/business', texts(DETAILS));
};

const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const place = (page: Page, name: string) => page.getByRole('combobox', { name, exact: true });
const thumbnails = (page: Page) =>
  page.getByRole('list', { name: 'Pictures', exact: true }).getByRole('img');
const preview = (page: Page) => page.getByRole('dialog', { name: 'Preview', exact: true });
const area = (page: Page) => preview(page).getByRole('region', { name: 'Email', exact: true });
const mail = (page: Page) => page.frameLocator('iframe[title="Email preview"]');
const images = (page: Page) => mail(page).locator('img');
const problems = (page: Page) =>
  preview(page).getByRole('region', { name: 'Problems in this email' }).locator('> ul > li');

const openTemplate = async (page: Page) => {
  await page.getByRole('list', { name: 'Templates' }).getByRole('link').click();
  await expect(button(page, 'Preview')).toBeVisible();
};
const openEditor = async (page: Page) => {
  await page.goto('/#/templates');
  await page.getByLabel('Email address').fill('owner@example.com');
  await button(page, 'Sign in for testing').click();
  await openTemplate(page);
};
const choose = async (page: Page, buffer: Buffer, alt: string, position = 'above') => {
  await page
    .getByLabel(/^New picture \(/)
    .setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer });
  await field(page, 'What the new picture shows').fill(alt);
  await place(page, 'Place of the new picture').selectOption(position);
  await button(page, 'Add picture').click();
};
const add = async (page: Page, buffer: Buffer, alt: string, position = 'above') => {
  const count = await thumbnails(page).count();
  await choose(page, buffer, alt, position);
  await expect(thumbnails(page)).toHaveCount(count + 1, { timeout: 20_000 });
};
const openPreview = async (page: Page) => {
  await button(page, 'Preview').click();
  await expect(mail(page).getByText('Unsubscribe', { exact: true })).toBeVisible();
};
const overflow = (page: Page, selector: string) =>
  page.locator(selector).evaluate((element) => element.scrollWidth - element.clientWidth);
/** Everything that is requested from now on, except from the local database. */
const watchRequests = (page: Page) => {
  const requests: string[] = [];
  page.context().on('request', (request) => {
    const url = request.url();
    if (!url.startsWith(DATABASE) && !url.startsWith('data:')) requests.push(url);
  });
  return requests;
};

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
  expect(await area(page).evaluate((node) => node.scrollHeight - node.clientHeight)).toBe(0);
};
/** The picture was really loaded, and stands undistorted inside an email of this width. */
const expectPicture = async (
  picture: Locator,
  emailWidth: number,
  [width, height]: readonly [number, number],
) => {
  await expect(picture).toBeVisible();
  const shown = await picture.evaluate((image: HTMLImageElement) => {
    const box = image.getBoundingClientRect();
    return {
      left: box.left,
      right: box.right,
      width: box.width,
      height: box.height,
      complete: image.complete,
      natural: [image.naturalWidth, image.naturalHeight],
    };
  });
  expect(shown.complete).toBe(true);
  expect(shown.natural).toEqual([width, height]);
  const expected = Math.min(width, emailWidth - 2 * SIDE);
  expect(shown.width).toBeCloseTo(expected, 0);
  expect(shown.height).toBeCloseTo((expected * height) / width, 0);
  expect(shown.left).toBeGreaterThanOrEqual(SIDE);
  expect(shown.right).toBeLessThanOrEqual(emailWidth - SIDE);
};

test('EC-041 AC-6: a saved picture is visible in both widths, and nothing is loaded from the internet', async ({
  page,
}) => {
  await seed();
  await openEditor(page);
  await add(page, await draw(page, 'jpeg', 1600, 1200), 'Red roses');
  await button(page, 'Save').click();
  await openTemplate(page);
  await expect(thumbnails(page)).toHaveCount(1);

  const requests = watchRequests(page);
  await openPreview(page);
  await expect(images(page)).toHaveCount(1);
  await expect(images(page)).toHaveAttribute('alt', 'Red roses');
  for (const [name, width] of [...WIDTHS, ...WIDTHS]) {
    await preview(page).getByRole('radio', { name }).check();
    await expectWholeEmail(page, width);
    await expectPicture(images(page), width, [1000, 750]);
  }
  await expect(problems(page)).toHaveCount(0);

  // It is the picture in the database, with the right colors.
  const pictures = await storedPictures();
  expect(pictures).toHaveLength(1);
  const saved = Buffer.from(pictures[0]!.data);
  const source = (await images(page).getAttribute('src'))!;
  expect(source).toBe(`data:image/jpeg;base64,${saved.toString('base64')}`);
  expect((await look(page, saved)).colors).toEqual([...CORNERS]);

  // Apart from the local picture and the links, this is exactly the real email.
  const real = buildEmail({
    template: { ...TEMPLATE, fallbacks: FALLBACKS },
    pictures,
    customer: { email: 'ana@example.com', firstName: 'Ana', lastName: 'Example', linkCode: 'code' },
    details: DETAILS,
    siteAddress: 'http://127.0.0.1:4173',
  });
  if (real.status !== 'built') throw new Error(real.status);
  expect(real.email.html).toContain('src="cid:picture1"');
  const shown = (await page.locator('iframe[title="Email preview"]').getAttribute('srcdoc'))!;
  expect(
    shown
      .replace(/<style>.*<\/style>\n/, '')
      .replaceAll('<a role="link" aria-disabled="true"', '<a')
      .replace(source, 'cid:picture1'),
  ).toBe(real.email.html.replace(/<a href="[^"]*"/g, '<a'));
  // Time for a wrong request to appear.
  await page.waitForTimeout(300);
  expect(requests).toEqual([]);
});

test('EC-041 AC-6: wide, tall and tiny pictures stand above and below the text in their order', async ({
  page,
}) => {
  await seed();
  await openEditor(page);
  await add(page, await draw(page, 'jpeg', 1000, 40), 'Wide', 'below');
  await add(page, await draw(page, 'jpeg', 300, 2400), 'Tall', 'above');
  await add(page, await draw(page, 'jpeg', 20, 10), 'Tiny', 'below');
  await openPreview(page);
  await expect(images(page)).toHaveCount(3);
  const picture = (name: string) => mail(page).getByRole('img', { name, exact: true });
  for (const [name, width] of WIDTHS) {
    await preview(page).getByRole('radio', { name }).check();
    await expectWholeEmail(page, width);
    await expectPicture(picture('Wide'), width, [1000, 40]);
    await expectPicture(picture('Tall'), width, [300, 2400]);
    await expectPicture(picture('Tiny'), width, [20, 10]);
    const tops: number[] = [];
    for (const part of [
      mail(page).getByRole('heading'),
      picture('Tall'),
      mail(page).getByText('Hi Ana,', { exact: true }),
      mail(page).getByText('today.'),
      picture('Wide'),
      picture('Tiny'),
      mail(page).getByText('Shop now', { exact: true }),
      mail(page).getByText('Unsubscribe', { exact: true }),
    ]) {
      tops.push(await part.evaluate((element) => element.getBoundingClientRect().top));
    }
    expect(tops).toEqual([...new Set(tops)].toSorted((a, b) => a - b));
  }
});

test('EC-041: shows unsaved and changed pictures, and saves nothing', async ({ page }) => {
  await seed();
  await openEditor(page);
  await add(page, await draw(page, 'jpeg', 100, 50), 'First');
  await add(page, await draw(page, 'jpeg', 200, 50), 'Second');
  await button(page, 'Save').click();
  await openTemplate(page);
  await expect(thumbnails(page)).toHaveCount(2);
  const before = await storedPictures();
  expect(before).toHaveLength(2);

  await button(page, 'Remove picture 1').click();
  await field(page, 'Description of picture 1').fill('Changed');
  await place(page, 'Place of picture 1').selectOption('below');
  await add(page, await draw(page, 'jpeg', 300, 50), 'New');
  await openPreview(page);
  await expect(images(page)).toHaveCount(2);
  await expect(images(page).nth(0)).toHaveAttribute('alt', 'New');
  await expect(images(page).nth(1)).toHaveAttribute('alt', 'Changed');
  await expectPicture(images(page).nth(0), 375, [300, 50]);
  await expectPicture(images(page).nth(1), 375, [200, 50]);
  await button(page, 'Close preview').click();
  await expect(field(page, 'Description of picture 1')).toHaveValue('Changed');
  await expect(field(page, 'Description of picture 2')).toHaveValue('New');
  expect(await storedPictures()).toEqual(before);

  // The next preview has the next change.
  await button(page, 'Remove picture 1').click();
  await openPreview(page);
  await expect(images(page)).toHaveCount(1);
  await expect(images(page)).toHaveAttribute('alt', 'New');
});

test('EC-041 AC-2: quotes, HTML and picture links in the texts stay text, and nothing runs', async ({
  page,
}) => {
  const alts = [
    `"Rose" <cream> 'x' & $& $1`,
    `"><script>top.document.title='hacked'</script><img src="cid:picture3" onerror="top.document.title='hacked'">`,
    'cid:picture1 <a href="https://typed.example.com">',
  ];
  const typed = '<img src="cid:picture1" alt="x"> cid:picture2 <script>alert(1)</script>';
  await seed({ text: typed, heading: '<img src="cid:picture1"' });
  await openEditor(page);
  for (const [index, alt] of alts.entries()) {
    await add(page, await draw(page, 'jpeg', 100 + index, 50), alt);
  }
  const requests = watchRequests(page);
  await openPreview(page);
  await expect(problems(page)).toHaveCount(0);
  await expect(images(page)).toHaveCount(3);
  for (const [index, alt] of alts.entries()) {
    await expect(images(page).nth(index)).toHaveAttribute('alt', alt);
    await expectPicture(images(page).nth(index), 375, [100 + index, 50]);
  }
  await expect(mail(page).getByRole('heading')).toHaveText('<img src="cid:picture1"');
  await expect(mail(page).getByText(typed, { exact: true })).toBeVisible();
  await expect(mail(page).locator('script, [onerror], [href], [src^="cid:"]')).toHaveCount(0);

  const address = page.url();
  const links = mail(page).locator('a');
  await expect(links).toHaveText(['Shop now', 'Unsubscribe']);
  for (const link of await links.all()) {
    // They are marked as disabled, so Playwright would wait without "force".
    await link.click({ force: true });
    await link.click({ force: true, modifiers: ['Control'] });
  }
  await images(page).first().click();
  // Time for a wrong request or tab to appear.
  await page.waitForTimeout(300);
  expect(requests).toEqual([]);
  expect(page.url()).toBe(address);
  expect(page.context().pages()).toHaveLength(1);
  await expect(page).toHaveTitle(/Edit template/);
});

test('EC-041: a field in a description is refused when adding, saving and previewing', async ({
  page,
}) => {
  await seed();
  await openEditor(page);
  await choose(page, await draw(page, 'jpeg', 100, 50), 'For {{firstName}}');
  await expect(page.getByRole('alert')).toHaveText(
    'The description cannot contain a field such as {{firstName}}. Use ordinary words.',
  );
  await expect(thumbnails(page)).toHaveCount(0);
  await field(page, 'What the new picture shows').fill('A rose');
  await button(page, 'Add picture').click();
  await expect(thumbnails(page)).toHaveCount(1);

  await field(page, 'Description of picture 1').fill('For {{nickname}}');
  await button(page, 'Save').click();
  const message =
    'The description of picture 1 cannot contain a field such as {{firstName}}. Use ordinary words.';
  await expect(page.getByRole('alert')).toContainText(message);
  expect(await storedPictures()).toEqual([]);
  await openPreview(page);
  await expect(problems(page)).toHaveText([message]);
  await expect(images(page)).toHaveAttribute('alt', '[Description]');
  await expectPicture(images(page), 375, [100, 50]);
  await button(page, 'Close preview').click();

  await field(page, 'Description of picture 1').fill('');
  await openPreview(page);
  await expect(problems(page)).toHaveText(['Picture 1 has no description.']);
  await button(page, 'Close preview').click();
  await field(page, 'Description of picture 1').fill('A rose');
  await openPreview(page);
  await expect(problems(page)).toHaveCount(0);
  await expect(images(page)).toHaveAttribute('alt', 'A rose');
});

test('EC-041 AC-4: an empty picture in the database is named, and the other one is shown', async ({
  page,
}) => {
  await seed();
  await page.goto('/');
  await putPicture(1, Buffer.alloc(0), 'Lost');
  await putPicture(2, await draw(page, 'jpeg', 100, 50), 'A rose');
  await openEditor(page);
  await openPreview(page);
  await expect(problems(page)).toHaveText([
    'Picture 1 is not shown, because it is missing or empty. Remove it and add it again.',
  ]);
  await expect(images(page)).toHaveCount(1);
  await expect(images(page)).toHaveAttribute('alt', 'A rose');
  await expectPicture(images(page), 375, [100, 50]);

  // The advice helps.
  await button(page, 'Close preview').click();
  await button(page, 'Remove picture 1').click();
  await openPreview(page);
  await expect(problems(page)).toHaveCount(0);
  await expect(images(page)).toHaveAttribute('alt', 'A rose');
});

test('EC-041 AC-6: the whole email with pictures can be seen on a narrow phone with large text', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await seed();
  await openEditor(page);
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  await add(page, await draw(page, 'jpeg', 1000, 750), 'W'.repeat(200));
  await add(page, await draw(page, 'jpeg', 1000, 100), 'Below', 'below');
  await field(page, 'Description of picture 2').fill('{{firstName}}');
  await openPreview(page);
  await expect(problems(page)).toHaveCount(1);
  for (const [name, width] of WIDTHS) {
    await preview(page).getByRole('radio', { name }).check();
    await expectWholeEmail(page, width);
    await expectPicture(images(page).nth(0), width, [1000, 750]);
    await expectPicture(images(page).nth(1), width, [1000, 100]);
    expect(await overflow(page, 'html')).toBeLessThanOrEqual(0);
    expect(await overflow(page, 'dialog')).toBeLessThanOrEqual(0);
    // The right side of the email can be reached.
    expect(
      await area(page).evaluate((node) => {
        node.scrollLeft = 10_000;
        return Math.round(node.scrollLeft + node.clientWidth);
      }),
    ).toBe(width);
  }
});
