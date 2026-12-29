import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { expectOnlyConnectionCheck, pressWithKeyboard } from './support/slow.ts';
import { expect, test } from './support/test.ts';

const ROOT = `projects/${PROJECT_ID}/databases/(default)/documents`;
const DOCUMENTS = `http://${FIRESTORE.host}:${FIRESTORE.port}/v1/${ROOT}`;
const ADMIN = { Authorization: 'Bearer owner' };
const CREATED = '2026-01-05T09:00:00Z';

const ID = 'd'.repeat(32);
const TEMPLATE = 'a'.repeat(32);
const LIST = '#/campaigns';
const CAMPAIGN = `#/campaigns/${ID}`;
const REVIEW = `${CAMPAIGN}/review`;

interface Value {
  stringValue?: string;
  booleanValue?: boolean;
  integerValue?: string;
  timestampValue?: string;
  arrayValue?: { values?: Value[] };
  mapValue?: { fields: Fields };
}
type Fields = { [name: string]: Value };
interface Saved {
  name: string;
  fields: Fields;
}

const text = (stringValue: string): Value => ({ stringValue });
const texts = (all: Record<string, string>): Fields =>
  Object.fromEntries(Object.entries(all).map(([name, value]) => [name, text(value)]));
const map = (fields: Fields): Value => ({ mapValue: { fields } });
const time = (timestampValue: string): Value => ({ timestampValue });
const none: Value = { arrayValue: { values: [] } };
const entry = (path: string, fields: Fields) => ({
  update: { name: `${ROOT}/${path}`, fields },
});
const idOf = (email: string) => createHash('sha256').update(email).digest('hex');

/** Writes to the database directly, as another device would. */
const seed = async (...writes: ReturnType<typeof entry>[]) => {
  const response = await fetch(`${DOCUMENTS}:commit`, {
    method: 'POST',
    headers: ADMIN,
    body: JSON.stringify({ writes }),
  });
  expect(response.status).toBe(200);
};
const read = async (path: string) => {
  const response = await fetch(`${DOCUMENTS}/${path}`, { headers: ADMIN });
  expect(response.status).toBe(200);
  return response.json() as Promise<unknown>;
};
/** Reads the database itself, so that a wrong screen cannot hide a wrong record. */
const stored = async () => {
  const campaign = (await read(`campaigns/${ID}`)) as Saved;
  const list = (await read(`campaigns/${ID}/recipients?pageSize=300`)) as { documents?: Saved[] };
  return { campaign: campaign.fields, recipients: list.documents ?? [] };
};
const emailsOf = (recipients: Saved[]) =>
  recipients.map(({ fields }) => fields['email']?.stringValue).sort();

const template = (words: string) =>
  entry(`templates/${TEMPLATE}`, {
    ...texts({ name: 'Spring news', subject: 'News', heading: '', text: words }),
    ...texts({ buttonLabel: '', buttonUrl: '' }),
    fallbacks: map(texts({ firstName: 'there', lastName: '', fullName: 'there' })),
    updatedAt: time(CREATED),
  });
const customer = (email: string, firstName: string) =>
  entry(`customers/${idOf(email)}`, {
    ...texts({ email, firstName, lastName: '', lastNameLower: '' }),
    ...texts({ firstNameLower: firstName.toLowerCase(), linkCode: idOf(email).slice(0, 32) }),
    createdAt: time(CREATED),
  });
const unsubscribed = (email: string) =>
  entry(`suppressions/${idOf(email)}`, {
    unsubscribedAt: time(CREATED),
    unsubscribedVia: text('owner'),
  });
const details = (name: string) =>
  entry(
    'settings/business',
    texts({ name, address: '1 Example Street', email: 'shop@example.com', phone: '' }),
  );

const ANA = 'ana@example.com';
const BEA = 'bea@example.com';
const ZOE = 'zoe@example.com';
const DORA = 'dora@example.com';
/** A complete campaign for everyone. Three customers receive it, and Dora unsubscribed. */
const seedReady = () =>
  seed(
    template('Hi {{firstName}}, welcome.'),
    details('Sunny Shop'),
    entry('senders/one', {
      email: text('sender@example.com'),
      lastRunAt: time(new Date().toISOString()),
      emailsLeft: { integerValue: '100' },
    }),
    entry('settings/sender', { senderId: text('one') }),
    customer(ANA, 'Ana'),
    customer(BEA, 'Bea'),
    customer(ZOE, 'Zoë'),
    customer(DORA, 'Dora'),
    unsubscribed(DORA),
    entry(`campaigns/${ID}`, {
      ...texts({ name: 'May sale', status: 'draft', templateId: TEMPLATE }),
      audience: map({
        everyone: { booleanValue: true },
        groupIds: none,
        customerIds: none,
        linkCodes: none,
        excludedGroupIds: none,
      }),
      createdBy: text('owner@example.com'),
      createdAt: time(CREATED),
    }),
  );

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const confirmButton = (page: Page) => button(page, 'Confirm and send');
const facts = (page: Page) => page.locator('dl[aria-label="Campaign"] dd');
const row = (page: Page) => page.getByRole('list', { name: 'Campaigns' }).getByRole('listitem');
const signIn = async (page: Page, address: string) => {
  await page.goto(`/${address}`);
  await page.getByLabel('Email address').fill('owner@example.com');
  await button(page, 'Sign in for testing').click();
  await expect(page.getByRole('navigation')).toBeVisible();
};
const expectReady = async (page: Page) => {
  await expect(confirmButton(page)).toHaveAttribute('aria-disabled', 'false');
};
const expectSending = async (page: Page) => {
  await expect(facts(page).nth(0)).toHaveText('Sending');
  await expect(facts(page).nth(1)).toHaveText('3 waiting of 3');
  await expect.poll(() => new URL(page.url()).hash).toBe(CAMPAIGN);
};
const expectNoSidewaysScroll = async (page: Page) => {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);
};

test('EC-024: AC-1, AC-2: confirming shows "Sending" and "3 waiting", and later changes do not matter', async ({
  page,
}) => {
  await seedReady();
  await signIn(page, LIST);
  await expect(row(page)).toContainText('Draft');
  await row(page).getByRole('link').click();
  await button(page, 'Review').click();
  await expectReady(page);
  // Everything that screen readers are told from now on, also when it is there only for a moment.
  const messages = await page.getByRole('status').evaluateHandle((status) => {
    const all: string[] = [];
    new MutationObserver(() => all.push(status.textContent)).observe(status, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return all;
  });
  await confirmButton(page).click();
  await expectSending(page);
  const told = (await messages.jsonValue()).join(' ');
  expect(told).toContain('Saving the email and its recipients');
  expect(told).not.toContain('Nothing has been sent');
  await expect(facts(page).nth(2)).toHaveText('News');
  await expect(facts(page).nth(3)).toContainText('by owner@example.com');
  await expectNoSidewaysScroll(page);

  const before = await stored();
  expect(before.campaign).toMatchObject({
    status: text('running'),
    template: { mapValue: { fields: { text: text('Hi {{firstName}}, welcome.') } } },
    details: { mapValue: { fields: { name: text('Sunny Shop') } } },
  });
  expect(emailsOf(before.recipients)).toEqual([ANA, BEA, ZOE]);
  await seed(template('Other'), details('Other Shop'), customer(ANA, 'Other'), unsubscribed(BEA));
  await page.reload();
  await expectSending(page);
  expect(await stored()).toEqual(before);

  await page.goto(`/${LIST}`);
  await expect(row(page)).toContainText('Sending');
  await expect(row(page)).toContainText('3 waiting');
  await expectNoSidewaysScroll(page);
});

test('EC-024: AC-5: a double press and a second device confirm only once', async ({
  page,
  context,
}) => {
  await seedReady();
  await signIn(page, REVIEW);
  await expectReady(page);
  const other = await context.newPage();
  await other.goto(`/${REVIEW}`);
  await expectReady(other);

  await confirmButton(page).dblclick();
  await expectSending(page);
  const before = await stored();
  expect(emailsOf(before.recipients)).toEqual([ANA, BEA, ZOE]);
  const attempts = before.recipients.map(({ fields }) => fields['attemptId']);
  expect(attempts).toEqual(Array(3).fill(before.campaign['attemptId']));

  await pressWithKeyboard(other, 'Confirm and send');
  await expect(other.getByRole('alert')).toContainText('This campaign was already confirmed');
  await expect(confirmButton(other)).toBeFocused();
  expect(await stored()).toEqual(before);
  await other.getByRole('link', { name: 'Show the campaign' }).click();
  await expectSending(other);
});

test('EC-024: a change elsewhere after the review saves nothing until she has seen it', async ({
  page,
}) => {
  await seedReady();
  await signIn(page, REVIEW);
  await expectReady(page);
  const before = await stored();
  await seed(template('Changed words'), details('New Shop'), unsubscribed(ANA));
  await pressWithKeyboard(page, 'Confirm and send');
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('Nothing was saved or sent');
  await expect(alert.getByRole('listitem')).toHaveText([
    'The template',
    'The business details',
    'The recipients',
  ]);
  await expect(confirmButton(page)).toBeFocused();
  await expectNoSidewaysScroll(page);
  expect(await stored()).toEqual(before);

  await button(page, 'Refresh review').click();
  const mail = page.frameLocator('iframe[title="Email preview"]');
  await expect(mail.getByText('Changed words')).toBeVisible();
  await expect(alert).toHaveCount(0);
  await confirmButton(page).click();
  await expect(facts(page).nth(1)).toHaveText('2 waiting of 2');
  const { campaign, recipients } = await stored();
  expect(campaign).toMatchObject({
    template: { mapValue: { fields: { text: text('Changed words') } } },
    details: { mapValue: { fields: { name: text('New Shop') } } },
  });
  expect(emailsOf(recipients)).toEqual([BEA, ZOE]);
});

test('EC-024: AC-6: a confirmed campaign cannot be edited or deleted, also from screens that were open', async ({
  page,
  context,
}) => {
  await seedReady();
  await signIn(page, REVIEW);
  const list = await context.newPage();
  await list.goto(`/${LIST}`);
  await expect(button(list, 'Delete May sale')).toBeVisible();
  const editor = await context.newPage();
  await editor.goto(`/${CAMPAIGN}`);
  await editor.getByRole('textbox', { name: 'Campaign name' }).fill('June sale');
  await confirmButton(page).click();
  await expectSending(page);
  const before = await stored();

  await button(list, 'Delete May sale').click();
  await list.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  const kept = list.getByRole('alert');
  await expect(kept).toHaveText(
    'May sale was not deleted, because it is no longer a draft. Its status is now “Sending”.',
  );
  await expect(list.getByRole('dialog')).toHaveCount(0);
  // The dialog closed by itself, and the button that opened it is gone.
  await expect(kept).toBeFocused();
  // The list is already up to date, without reading the page again.
  await expect(row(list)).toHaveCount(1);
  await expect(row(list)).toContainText('Sending');
  await expect(row(list)).toContainText('3 waiting');
  await expect(list.getByRole('button', { name: /^Delete/ })).toHaveCount(0);
  await button(editor, 'Save').click();
  await expect(editor.getByRole('alert')).toContainText('deleted or confirmed on another device');
  expect(await stored()).toEqual(before);

  await list.reload();
  await expect(row(list)).toContainText('3 waiting');
  await expect(list.getByRole('button', { name: /^Delete/ })).toHaveCount(0);
  await expect(page.getByRole('textbox')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Save|Review|Delete|Confirm/ })).toHaveCount(0);
});

test('EC-024: a lost answer to the last step still shows that the campaign is confirmed', async ({
  page,
}) => {
  await seedReady();
  await signIn(page, REVIEW);
  await expectReady(page);
  let lost = 0;
  await page.route(/documents:commit/, async (route) => {
    const isLast = route.request().postData()?.includes('"running"');
    if (!isLast || lost > 0) return route.continue();
    await route.fetch();
    lost += 1;
    return route.abort('internetdisconnected');
  });
  await confirmButton(page).click();
  await expect(facts(page).nth(0)).toHaveText('Sending', { timeout: 60_000 });
  await expectSending(page);
  expect(lost).toBe(1);
  expect(emailsOf((await stored()).recipients)).toEqual([ANA, BEA, ZOE]);
});

test('EC-024: when the connection is lost and the status cannot be read, it does not say that nothing is sent', async ({
  page,
  outsideRequests,
}) => {
  test.setTimeout(180_000);
  await seedReady();
  await signIn(page, REVIEW);
  await expectReady(page);
  let isLost = false;
  const requests = /documents:|Listen\/channel/;
  await page.route(requests, async (route) => {
    if (isLost) return route.abort('internetdisconnected');
    if (!route.request().postData()?.includes('"running"')) return route.continue();
    // The last step is saved, but nothing gets through after that.
    isLost = true;
    await route.fetch();
    return route.abort('internetdisconnected');
  });
  await confirmButton(page).click();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('could not be read, so it may already be confirmed', {
    timeout: 120_000,
  });
  await expect(page.locator('main')).not.toContainText(/nothing (is|was|has been) sent/i);
  expect((await stored()).campaign).toMatchObject({ status: text('running') });

  await page.unroute(requests);
  await alert.getByRole('link', { name: 'Show the campaign' }).click();
  await page.reload();
  await expectSending(page);
  expectOnlyConnectionCheck(outsideRequests);
});
