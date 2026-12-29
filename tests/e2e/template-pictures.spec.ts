import type { Page } from '@playwright/test';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import {
  addHiddenData,
  animatePng,
  animateWebp,
  CORNERS,
  draw,
  look,
  readJpeg,
  SECRETS,
} from './support/photos.ts';
import { expect, test } from './support/test.ts';

const LIST = '#/templates';
const DESCRIPTION = 'What the new picture shows';
const LIMIT = 100 * 1024;
const DOCUMENTS = `http://${FIRESTORE.host}:${FIRESTORE.port}/v1/projects/${PROJECT_ID}/databases/(default)/documents/templates`;
const ADMIN = { Authorization: 'Bearer owner' };
const ID = 'a'.repeat(32);
const COPY = 'Spring news (copy)';

interface Entry {
  name: string;
  fields: Record<string, { stringValue?: string; integerValue?: string; bytesValue?: string }>;
}
const read = async (path = '') => {
  const response = await fetch(`${DOCUMENTS}${path}`, { headers: ADMIN });
  expect(response.status).toBe(200);
  return ((await response.json()) as { documents?: Entry[] }).documents ?? [];
};
/** Reads the database itself, so that a wrong screen cannot hide a wrong record. */
const storedPictures = async (id = ID) =>
  (await read(`/${id}/pictures`)).map(({ name, fields }) => ({
    number: name.split('/').at(-1)!,
    data: Buffer.from(fields['data']!.bytesValue!, 'base64'),
    type: fields['type']!.stringValue!,
    width: Number(fields['width']!.integerValue),
    height: Number(fields['height']!.integerValue),
    alt: fields['alt']!.stringValue!,
    position: fields['position']!.stringValue!,
  }));
const storedText = async () => (await read())[0]!.fields['text']!.stringValue;
const seed = async () => {
  const string = (stringValue: string) => ({ stringValue });
  const empty = { firstName: string(''), lastName: string(''), fullName: string('') };
  const response = await fetch(`${DOCUMENTS}/${ID}`, {
    method: 'PATCH',
    headers: ADMIN,
    body: JSON.stringify({
      fields: {
        name: string('Spring news'),
        subject: string('Hello'),
        heading: string(''),
        text: string('Hi you'),
        buttonLabel: string(''),
        buttonUrl: string(''),
        fallbacks: { mapValue: { fields: empty } },
        updatedAt: { timestampValue: '2026-01-05T09:00:00Z' },
      },
    }),
  });
  expect(response.status).toBe(200);
};

const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true });
const place = (page: Page, name: string) => page.getByRole('combobox', { name, exact: true });
const fileField = (page: Page) => page.getByLabel(/^New picture \(/);
const pictures = (page: Page) =>
  page.getByRole('list', { name: 'Pictures', exact: true }).getByRole('img');
const rows = (page: Page) => page.getByRole('list', { name: 'Templates' }).getByRole('listitem');
const question = (page: Page) => page.getByRole('dialog', { name: 'Discard your changes?' });
const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const overflow = (page: Page) =>
  page.locator('html').evaluate((element) => element.scrollWidth - element.clientWidth);

const openList = async (page: Page) => {
  await page.goto(`/${LIST}`);
  await page.getByLabel('Email address').fill('owner@example.com');
  await button(page, 'Sign in for testing').click();
  await expect(link(page, 'New template')).toBeVisible();
};
const openSpring = async (page: Page) => {
  await seed();
  await openList(page);
  await rows(page).getByRole('link').click();
  await expect(field(page, 'Text')).toHaveValue('Hi you');
};
const choose = (page: Page, buffer: Buffer, name = 'photo.jpg', mimeType = 'image/jpeg') =>
  fileField(page).setInputFiles({ name, mimeType, buffer });
const add = async (page: Page, photo: Buffer, alt: string, count = 1) => {
  await choose(page, photo);
  await field(page, DESCRIPTION).fill(alt);
  await button(page, 'Add picture').click();
  await expect(pictures(page)).toHaveCount(count, { timeout: 20_000 });
};
const save = async (page: Page) => {
  await button(page, 'Save').click();
  await expect(heading(page)).toHaveText('Templates');
};
/** The pictures are really drawn, and in this order. */
const expectPictures = async (page: Page, ...expected: string[]) => {
  await expect(pictures(page)).toHaveCount(expected.length);
  for (const [index, alt] of expected.entries()) {
    const picture = pictures(page).nth(index);
    await expect(picture).toHaveAttribute('alt', alt);
    await expect
      .poll(() => picture.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBeGreaterThan(0);
  }
};
/** Saves this one picture and returns what the database holds. */
const saveOne = async (page: Page, photo: Buffer) => {
  await openSpring(page);
  await add(page, photo, 'A photo');
  await save(page);
  const [saved, ...others] = await storedPictures();
  expect(others).toEqual([]);
  const jpeg = readJpeg(saved!.data);
  expect(saved!.type).toBe('image/jpeg');
  expect([jpeg.width, jpeg.height]).toEqual([saved!.width, saved!.height]);
  // The browser adds the same color table (E2) to everything that it draws. Nothing else is there.
  const { hidden } = readJpeg(await draw(page, 'jpeg', 8, 8));
  expect(jpeg.hidden).toEqual(hidden);
  expect(hidden.filter(({ marker }) => marker !== 0xe2)).toEqual([]);
  expect(saved!.data.length).toBeLessThanOrEqual(LIMIT);
  return { ...saved!, ...(await look(page, saved!.data)) };
};

test('EC-040 AC-1: a photo with its description is still there after a reload', async ({
  page,
}) => {
  await openList(page);
  await link(page, 'New template').click();
  await field(page, 'Template name').fill('Spring news');
  await field(page, 'Subject').fill('Hello');
  await field(page, 'Text').fill('Hi');
  // The way she does it, with the window of the browser for choosing a file.
  const chooser = page.waitForEvent('filechooser');
  await fileField(page).click();
  const buffer = await draw(page, 'jpeg', 1200, 800);
  await (await chooser).setFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer });
  const alt = 'Zoë’s <b>rosé</b> & "tulips" 🌷';
  await field(page, DESCRIPTION).fill(alt);
  await place(page, 'Place of the new picture').selectOption('Below the text');
  await button(page, 'Add picture').click();
  await expectPictures(page, alt);
  await save(page);
  await rows(page).getByRole('link').click();
  for (let time = 0; time < 2; time += 1) {
    await expectPictures(page, alt);
    await expect(field(page, 'Description of picture 1')).toHaveValue(alt);
    await expect(place(page, 'Place of picture 1')).toHaveValue('below');
    await page.reload();
  }
});

test('EC-040 AC-2: a photo of 4,000 by 3,000 pixels becomes small and loses its location', async ({
  page,
}) => {
  await page.goto('/');
  const photo = addHiddenData(await draw(page, 'jpeg', 4000, 3000));
  // The test photo itself is right: the browser opens it, and the hidden data is there.
  expect(await look(page, photo)).toMatchObject({ width: 4000, height: 3000 });
  for (const secret of SECRETS) expect(photo.includes(secret)).toBe(true);
  const markers = readJpeg(photo).hidden.map(({ marker }) => marker);
  expect(markers.slice(0, 3)).toEqual([0xe1, 0xe1, 0xfe]);

  const saved = await saveOne(page, photo);
  expect(saved).toMatchObject({ width: 1000, height: 750, colors: [...CORNERS] });
  for (const secret of [...SECRETS, 'Exif', 'http'])
    expect(saved.data.includes(secret)).toBe(false);
});

for (const { orientation, colors, size } of [
  { orientation: 3, colors: ['yellow', 'blue', 'green', 'red'], size: [400, 300] },
  { orientation: 6, colors: ['blue', 'red', 'yellow', 'green'], size: [300, 400] },
  { orientation: 8, colors: ['green', 'yellow', 'red', 'blue'], size: [300, 400] },
]) {
  test(`EC-040: a photo that is stored turned (${orientation}) is saved upright`, async ({
    page,
  }) => {
    await page.goto('/');
    const photo = addHiddenData(await draw(page, 'jpeg', 400, 300), orientation);
    const saved = await saveOne(page, photo);
    expect([saved.width, saved.height]).toEqual(size);
    expect(saved.colors).toEqual(colors);
  });
}

for (const kind of ['png', 'webp'] as const) {
  test(`EC-040: the transparent parts of a ${kind} become white`, async ({ page }) => {
    await page.goto('/');
    const saved = await saveOne(page, await draw(page, kind, 600, 400, 'clear'));
    expect(saved).toMatchObject({
      width: 600,
      height: 400,
      colors: ['red', 'white', 'red', 'white'],
    });
  });
}

test('EC-040: a very small picture is not enlarged', async ({ page }) => {
  await page.goto('/');
  expect(await saveOne(page, await draw(page, 'png', 20, 10))).toMatchObject({
    width: 20,
    height: 10,
    colors: [...CORNERS],
  });
});

test('EC-040 AC-2: three very detailed photos fit, and are saved in one step', async ({ page }) => {
  test.setTimeout(90_000);
  await openSpring(page);
  const photo = await draw(page, 'jpeg', 2000, 1500, 'noise');
  expect(photo.length).toBeGreaterThan(1024 * 1024);
  for (const [index, alt] of ['One', 'Two', 'Three'].entries()) {
    await add(page, photo, alt, index + 1);
  }
  const steps: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('documents:commit')) {
      steps.push(request.url());
    }
  });
  await save(page);
  expect(steps).toHaveLength(1);
  const saved = await storedPictures();
  expect(saved.map(({ number, alt }) => [number, alt])).toEqual([
    ['1', 'One'],
    ['2', 'Two'],
    ['3', 'Three'],
  ]);
  for (const { data, width, height } of saved) {
    expect(data.length).toBeLessThanOrEqual(LIMIT);
    expect(data.length).toBeGreaterThan(LIMIT / 2);
    expect(Math.abs(width / height - 4 / 3)).toBeLessThan(0.01);
  }
  await rows(page).getByRole('link').click();
  await expectPictures(page, 'One', 'Two', 'Three');

  // A fourth one is refused.
  await choose(page, photo);
  await field(page, DESCRIPTION).fill('Four');
  await button(page, 'Add picture').click();
  await expect(page.getByRole('alert')).toContainText('up to 3 pictures');
  await expectPictures(page, 'One', 'Two', 'Three');
});

test('EC-040 AC-3: damaged, moving and wrong files are refused with a plain message', async ({
  page,
}) => {
  await openSpring(page);
  const jpeg = await draw(page, 'jpeg', 400, 300);
  const movingPng = animatePng(await draw(page, 'png', 40, 30));
  const movingWebp = animateWebp(await draw(page, 'webp', 40, 30), 40, 30);
  // The browser itself can open both.
  expect(await look(page, movingPng, 'image/png')).toMatchObject({ width: 40, height: 30 });
  expect(await look(page, movingWebp, 'image/webp')).toMatchObject({ width: 40, height: 30 });
  await field(page, DESCRIPTION).fill('A photo');
  for (const [name, file, message] of [
    ['only the start of a JPEG', jpeg.subarray(0, 100), /cannot be opened.*Save it as JPEG/],
    [
      'a JPEG with wrong content',
      Buffer.concat([jpeg.subarray(0, 20), Buffer.alloc(5000, 'x')]),
      /cannot be opened/,
    ],
    ['a moving PNG', movingPng, /Animated.*JPEG, PNG and WebP/],
    ['a moving WebP', movingWebp, /Animated.*JPEG, PNG and WebP/],
    ['an SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), /JPEG, PNG and WebP/],
    ['a PDF', Buffer.from('%PDF-1.7'), /JPEG, PNG and WebP/],
    ['a text', Buffer.from('Hello'), /JPEG, PNG and WebP/],
    ['over 15 MB', Buffer.concat([jpeg, Buffer.alloc(15 * 1024 * 1024)]), /larger than 15 MB/],
  ] as const) {
    await test.step(name, async () => {
      await choose(page, file);
      await expect(page.getByRole('alert')).toHaveCount(0);
      await button(page, 'Add picture').click();
      await expect(page.getByRole('alert')).toHaveText(message);
      await expect(pictures(page)).toHaveCount(0);
    });
  }
  // The description is still there for a good file.
  await choose(page, jpeg);
  await button(page, 'Add picture').click();
  await expectPictures(page, 'A photo');
});

test('EC-040 AC-5: a copy still shows the picture after the original was deleted', async ({
  page,
}) => {
  await openSpring(page);
  await add(page, await draw(page, 'jpeg', 800, 600), 'A rose');
  await save(page);
  const [original] = await storedPictures();
  await button(page, 'Copy Spring news').click();
  await expect(field(page, 'Template name')).toHaveValue(COPY);
  await expectPictures(page, 'A rose');
  await link(page, 'Cancel').click();
  await button(page, 'Delete Spring news').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(rows(page)).toHaveCount(1);
  expect(await storedPictures()).toEqual([]);

  await rows(page).getByRole('link').filter({ hasText: COPY }).click();
  await expectPictures(page, 'A rose');
  await page.reload();
  await expectPictures(page, 'A rose');
  const copyId = new URL(page.url()).hash.split('/').at(-1)!;
  expect(copyId).not.toBe(ID);
  expect(await storedPictures(copyId)).toEqual([original]);
});

test('EC-040 AC-6: after removing the second of three pictures, the others stay right', async ({
  page,
}) => {
  await openSpring(page);
  await add(page, await draw(page, 'jpeg', 100, 50), 'First', 1);
  await add(page, await draw(page, 'jpeg', 200, 50), 'Second', 2);
  await add(page, await draw(page, 'jpeg', 300, 50), 'Third', 3);
  await place(page, 'Place of picture 3').selectOption('Below the text');
  await save(page);
  await rows(page).getByRole('link').click();
  await button(page, 'Remove picture 2').click();
  await expectPictures(page, 'First', 'Third');
  // Nothing changes before saving.
  expect(await storedPictures()).toHaveLength(3);
  await save(page);
  await rows(page).getByRole('link').click();
  await page.reload();
  await expectPictures(page, 'First', 'Third');
  await expect(place(page, 'Place of picture 1')).toHaveValue('above');
  await expect(place(page, 'Place of picture 2')).toHaveValue('below');
  const saved = await storedPictures();
  expect(saved.map(({ number, alt, width }) => [number, alt, width])).toEqual([
    ['1', 'First', 100],
    ['2', 'Third', 300],
  ]);
  expect(saved.map(({ data }) => readJpeg(data).width)).toEqual([100, 300]);
});

test('EC-040: changed pictures are unsaved changes, and discarding them changes nothing', async ({
  page,
}) => {
  await openSpring(page);
  const photo = await draw(page, 'jpeg', 100, 50);
  await add(page, photo, 'First');
  await link(page, 'Customers').click();
  await question(page).getByRole('button', { name: 'Keep editing' }).click();
  await expectPictures(page, 'First');
  await save(page);
  await rows(page).getByRole('link').click();
  await expectPictures(page, 'First');

  // Nothing changed yet, so nothing is asked.
  await link(page, 'Customers').click();
  await expect(heading(page)).toHaveText('Customers');
  await page.goBack();
  await button(page, 'Remove picture 1').click();
  await link(page, 'Customers').click();
  await question(page).getByRole('button', { name: 'Discard changes' }).click();
  await expect(heading(page)).toHaveText('Customers');
  expect(await storedPictures()).toHaveLength(1);
  await page.goBack();
  await expectPictures(page, 'First');
});

test('EC-040: saving waits for a slow picture, which is not added after leaving', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const decode = Reflect.get(HTMLImageElement.prototype, 'decode');
    HTMLImageElement.prototype.decode = async function () {
      const { dataset } = document.documentElement;
      dataset['waiting'] = 'yes';
      await new Promise((resolve) => window.addEventListener('test-continue', resolve));
      delete dataset['waiting'];
      return decode.call(this);
    };
  });
  const finish = async () => {
    // Before this, nothing listens yet.
    await expect(page.locator('html')).toHaveAttribute('data-waiting', 'yes');
    await page.evaluate(() => window.dispatchEvent(new Event('test-continue')));
  };
  await openSpring(page);
  const photo = await draw(page, 'jpeg', 100, 50);
  const start = async () => {
    await choose(page, photo);
    await field(page, DESCRIPTION).fill('Slow');
    await button(page, 'Add picture').click();
    await expect(page.getByText('Preparing the picture…')).toBeVisible();
  };
  await start();
  await expect(button(page, 'Save')).toHaveAttribute('aria-disabled', 'true');
  await button(page, 'Save').click({ force: true });
  await field(page, 'Subject').press('Enter');
  await expect(heading(page)).toHaveText('Edit template');
  await link(page, 'Customers').click();
  await question(page).getByRole('button', { name: 'Discard changes' }).click();
  await expect(heading(page)).toHaveText('Customers');
  await page.goBack();
  await expect(field(page, 'Text')).toHaveValue('Hi you');
  await finish();
  // Time for a wrong picture to appear.
  await page.waitForTimeout(500);
  await expect(pictures(page)).toHaveCount(0);
  expect(await storedPictures()).toEqual([]);

  await start();
  await finish();
  await expect(pictures(page)).toHaveCount(1);
  await save(page);
  expect((await storedPictures()).map(({ alt }) => alt)).toEqual(['Slow']);
});

test('EC-040: a lost connection while saving changes neither the text nor the pictures', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await openSpring(page);
  await add(page, await draw(page, 'jpeg', 100, 50), 'First');
  await save(page);
  const before = await storedPictures();
  await rows(page).getByRole('link').click();
  await expectPictures(page, 'First');
  await button(page, 'Remove picture 1').click();
  await add(page, await draw(page, 'jpeg', 200, 50), 'Second');
  await field(page, 'Text').fill('Changed');
  await page.route(/documents:commit/, (route) =>
    route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.continue(),
  );
  await button(page, 'Save').click();
  await expect(page.getByRole('alert')).toContainText('connection', { timeout: 60_000 });
  expect(await storedPictures()).toEqual(before);
  expect(await storedText()).toBe('Hi you');
  await expectPictures(page, 'Second');
  await expect(field(page, 'Text')).toHaveValue('Changed');

  await page.unroute(/documents:commit/);
  await save(page);
  expect((await storedPictures()).map(({ number, alt }) => [number, alt])).toEqual([
    ['1', 'Second'],
  ]);
  expect(await storedText()).toBe('Changed');
});

test('EC-040: pictures fit a narrow phone with large text', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openSpring(page);
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  const photo = await draw(page, 'jpeg', 1000, 300);
  await choose(page, photo, `${'W'.repeat(100)}.jpg`);
  await field(page, DESCRIPTION).fill('W'.repeat(200));
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await button(page, 'Save').click();
  await expect(page.getByRole('alert')).toContainText('not added yet');
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await button(page, 'Add picture').click();
  await expectPictures(page, 'W'.repeat(200));
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await field(page, 'Description of picture 1').fill('');
  await button(page, 'Save').click();
  await expect(page.getByRole('alert')).toContainText('Picture 1 has no description.');
  expect(await overflow(page)).toBeLessThanOrEqual(0);
});
