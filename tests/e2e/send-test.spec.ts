import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { expectOnlyConnectionCheck, hold } from './support/slow.ts';
import { expect, test } from './support/test.ts';

const DOCUMENTS = `http://${FIRESTORE.host}:${FIRESTORE.port}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const ADMIN = { Authorization: 'Bearer owner' };
const OWNER = 'owner@example.com';
const SENDER = 'sender@example.com';
const CREATED = { timestampValue: '2026-01-05T09:00:00Z' };
const TEMPLATE = `templates/${'a'.repeat(32)}`;
const CAMPAIGN = `campaigns/${'d'.repeat(32)}`;
const COMMIT = /documents:commit/;
const WAITING = `The test goes to ${OWNER}. It arrives in about 10 minutes.`;
const DETAILS = { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' };

interface Saved {
  name: string;
  fields: Record<string, { stringValue?: string }>;
}

const idOf = (email: string) => createHash('sha256').update(email).digest('hex');
/** Not a part of her ID, which the test may hold. */
const CODE = 'c0de'.repeat(8);
const texts = (values: Record<string, string>) =>
  Object.fromEntries(Object.entries(values).map(([name, stringValue]) => [name, { stringValue }]));
const map = (fields: object) => ({ mapValue: { fields } });

/** Writes past the security rules. With `only`, the other fields stay as they are. */
const put = async (path: string, fields: object, only: string[] = []) => {
  const mask = only.map((name) => `updateMask.fieldPaths=${name}`).join('&');
  const response = await fetch(`${DOCUMENTS}/${path}?${mask}`, {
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
const tests = async () => {
  const response = await fetch(`${DOCUMENTS}/testEmails`, { headers: ADMIN });
  expect(response.status).toBe(200);
  return ((await response.json()) as { documents?: Saved[] }).documents ?? [];
};
/** What the cloud job does to the only test. */
const change = async (fields: Record<string, object>) => {
  const saved = await tests();
  expect(saved).toHaveLength(1);
  await put(`testEmails/${saved[0]!.name.split('/').at(-1)!}`, fields, Object.keys(fields));
};

const seed = async () => {
  await put(TEMPLATE, {
    ...texts({ name: 'Spring news', subject: 'News for {{firstName}}', heading: '' }),
    ...texts({ text: 'Hi {{firstName}}', buttonLabel: '', buttonUrl: '' }),
    fallbacks: map(texts({ firstName: 'there', lastName: '', fullName: 'there' })),
    updatedAt: CREATED,
  });
  await put(`customers/${idOf('ana@example.com')}`, {
    ...texts({ email: 'ana@example.com', firstName: 'Ana', lastName: 'Lopez', linkCode: CODE }),
    ...texts({ firstNameLower: 'ana', lastNameLower: 'lopez' }),
    createdAt: CREATED,
  });
  await put('settings/business', texts(DETAILS));
  await put(`senders/${idOf(SENDER)}`, {
    ...texts({ email: SENDER }),
    lastRunAt: { timestampValue: new Date().toISOString() },
    emailsLeft: { integerValue: '100' },
  });
  await put('settings/sender', texts({ senderId: idOf(SENDER) }));
};

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const preview = (page: Page) => page.getByRole('dialog', { name: 'Preview', exact: true });
const area = (page: Page) => preview(page).getByRole('region', { name: 'Test email' });
const status = (page: Page) => area(page).getByRole('status').getByRole('paragraph');
const press = (page: Page) => button(page, 'Send me a test').click();
const signIn = async (page: Page, address: string) => {
  await page.goto(`/#/${address}`);
  await page.getByLabel('Email address').fill(OWNER);
  await button(page, 'Sign in for testing').click();
};
const openPreview = async (page: Page) => {
  await button(page, 'Preview').click();
  await expect(preview(page).getByText('Shown for Ana Lopez ana@example.com')).toBeVisible();
};
/** She sees her address and when it arrives, and can enter no other address. */
const expectAsked = async (page: Page) => {
  await expect(area(page).getByText(`A test goes only to ${OWNER}.`)).toBeVisible();
  await expect(status(page)).toHaveText(['Waiting', WAITING]);
  await expect(status(page).last()).toBeVisible();
  await expect(area(page).locator('input, textarea, select, [contenteditable]')).toHaveCount(0);
  // The only field of the whole preview searches for the customer who is shown.
  await expect(preview(page).locator('input:not([type=radio]), textarea, select')).toHaveCount(1);
  await expect(preview(page).getByRole('searchbox')).toHaveCount(1);
  const sideways = await preview(page).evaluate((node) => node.scrollWidth - node.clientWidth);
  expect(sideways).toBeLessThanOrEqual(0);
  const saved = await tests();
  expect(saved.map(({ fields }) => fields['to']!.stringValue)).toEqual([OWNER]);
  expect(JSON.stringify(saved)).not.toContain(CODE);
};

test('EC-030: AC-1 the preview of a template sends a test only to her own address', async ({
  page,
}) => {
  await seed();
  await signIn(page, TEMPLATE);
  await openPreview(page);
  await expect(status(page)).toHaveCount(0);
  expect(await tests()).toEqual([]);
  await press(page);
  await expectAsked(page);
});

test("EC-030: AC-1 the preview of a campaign's template sends a test only to her own address", async ({
  page,
}) => {
  await seed();
  const none = { arrayValue: { values: [] } };
  const lists = { groupIds: none, customerIds: none, linkCodes: none, excludedGroupIds: none };
  await put(CAMPAIGN, {
    ...texts({ name: 'May sale', status: 'draft', templateId: '', createdBy: OWNER }),
    audience: map({ everyone: { booleanValue: true }, ...lists }),
    createdAt: CREATED,
  });
  await signIn(page, `${CAMPAIGN}/new-template/empty`);
  await page.getByRole('textbox', { name: 'Subject', exact: true }).fill('May news');
  await page.getByRole('textbox', { name: 'Text', exact: true }).fill('Hi {{firstName}}');
  await openPreview(page);
  await press(page);
  await expectAsked(page);
});

test('EC-030: the open preview shows every new status without a reload', async ({ page }) => {
  await seed();
  await signIn(page, TEMPLATE);
  await openPreview(page);
  await press(page);
  await expect(status(page)).toHaveText(['Waiting', WAITING]);
  // A reload would remove this.
  await page.evaluate(() => (document.body.dataset['same'] = 'yes'));

  await change({ isDelayed: { booleanValue: true } });
  await expect(status(page)).toHaveText([
    'Waiting',
    `The test goes to ${OWNER}. The daily limit is reached, so it arrives when sending continues.`,
  ]);
  await change({ ...texts({ status: 'sending' }), isDelayed: { booleanValue: false } });
  await expect(status(page)).toHaveText(['Waiting', WAITING]);
  await change(texts({ status: 'sent' }));
  await expect(status(page)).toHaveText(['Sent', /^The test was sent to owner@example\.com\./]);
  await change(texts({ status: 'failed', reason: 'refused-by-gmail' }));
  await expect(status(page)).toHaveText([
    'Failed',
    'The test was not sent. Gmail refused it. The email may be too long.',
  ]);
  await change(texts({ status: 'uncertain', reason: 'run-stopped' }));
  await expect(status(page)).toHaveText([
    'Uncertain',
    /may have arrived, and it is not sent again/,
  ]);
  await expect(page.locator('body')).toHaveAttribute('data-same', 'yes');
});

test('EC-030: the preview stops following the test when it closes', async ({ page }) => {
  await seed();
  await signIn(page, TEMPLATE);
  await openPreview(page);
  /** What the page tells the database to follow, and to follow no more. */
  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('Listen/channel')) {
      sent.push(decodeURIComponent((request.postData() ?? '').replaceAll('+', ' ')));
    }
  });
  await press(page);
  await expect(status(page)).toHaveText(['Waiting', WAITING]);
  const followed = () =>
    /testEmails\/[^"]*"[^}]*\]?\}?,"targetId":(\d+)/.exec(sent.join('\n'))?.[1];
  await expect.poll(followed).toBeDefined();
  const target = followed()!;
  expect(sent.join('\n')).not.toContain(`"removeTarget":${target}`);
  await button(page, 'Close preview').click();
  await expect(preview(page)).toHaveCount(0);
  await expect.poll(() => sent.join('\n')).toContain(`"removeTarget":${target}`);
});

test('EC-030: pressed twice, also in two tabs, there is only one test', async ({
  page,
  context,
}) => {
  await seed();
  await signIn(page, TEMPLATE);
  await openPreview(page);
  const other = await context.newPage();
  await other.goto(`/#/${TEMPLATE}`);
  const address = other.getByLabel('Email address');
  await expect(address.or(button(other, 'Preview'))).toBeVisible();
  if (await address.isVisible()) await signIn(other, TEMPLATE);
  await openPreview(other);

  await Promise.all([
    button(page, 'Send me a test').dblclick(),
    button(other, 'Send me a test').dblclick(),
  ]);
  for (const tab of [page, other]) await expect(status(tab)).toHaveText(['Waiting', WAITING]);
  expect(await tests()).toHaveLength(1);
  await press(page);
  await expect(status(page)).toHaveText(['Waiting', WAITING]);
  expect(await tests()).toHaveLength(1);
  // Both tabs follow the same test.
  await change(texts({ status: 'sent' }));
  for (const tab of [page, other]) await expect(status(tab).first()).toHaveText('Sent');
});

test('EC-030: AC-7 incomplete business details refuse the test, and are named', async ({
  page,
}) => {
  await seed();
  await signIn(page, TEMPLATE);
  await openPreview(page);
  // Another device removes them while the preview is open.
  await put('settings/business', texts({ ...DETAILS, address: '', email: '' }));
  await press(page);
  const alert = area(page).getByRole('alert');
  await expect(alert).toContainText('No test was sent. Please correct this first:');
  await expect(alert).toContainText('Mailing address');
  await expect(alert).toContainText('Contact email address or phone number');
  await expect(alert).not.toContainText('sending account');
  await expect(status(page)).toHaveCount(0);
  expect(await tests()).toEqual([]);
  await alert.getByRole('link', { name: 'Business details in Settings' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Settings');
});

test('EC-030: AC-7 without a chosen or connected sending account, the test is refused and the cause is named', async ({
  page,
}) => {
  await seed();
  await remove('settings/sender');
  await signIn(page, TEMPLATE);
  await openPreview(page);
  await press(page);
  const alert = area(page).getByRole('alert');
  await expect(alert).toContainText('No sending account is chosen, so nothing can be sent.');
  await expect(alert).not.toContainText('business details');
  expect(await tests()).toEqual([]);

  await put('settings/sender', texts({ senderId: idOf('gone@example.com') }));
  await press(page);
  await expect(alert).toContainText('The chosen sending account is not connected');
  await expect(status(page)).toHaveCount(0);
  expect(await tests()).toEqual([]);

  await put('settings/sender', texts({ senderId: idOf(SENDER) }));
  await press(page);
  await expect(status(page)).toHaveText(['Waiting', WAITING]);
  await expect(alert).toHaveCount(0);
});

test('EC-030: a lost answer claims nothing, and asking again makes no second test', async ({
  page,
  outsideRequests,
}) => {
  await seed();
  await signIn(page, TEMPLATE);
  await openPreview(page);
  const held = await hold(page, COMMIT, 'reply');
  await press(page);
  await held.started();
  // The test is saved, and only the answer is late.
  expect(await tests()).toHaveLength(1);
  await expect(status(page)).toHaveText(['Asking for the test…']);
  held.fail();
  // The library may find the saved test by itself, or she is told about the connection.
  const alert = area(page).getByRole('alert');
  await expect(alert.or(status(page).filter({ hasText: WAITING }))).toBeVisible({
    timeout: 30_000,
  });
  await expect(area(page)).not.toContainText('was sent');
  await expect(area(page)).not.toContainText('not sent');
  await expect(area(page)).not.toContainText('No test');
  await held.repair();
  await press(page);
  await expect(status(page)).toHaveText(['Waiting', WAITING], { timeout: 30_000 });
  await expect(alert).toHaveCount(0);
  expect(await tests()).toHaveLength(1);
  expectOnlyConnectionCheck(outsideRequests);
});
