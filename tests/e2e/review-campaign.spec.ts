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

const ROOT = `projects/${PROJECT_ID}/databases/(default)/documents`;
const DOCUMENTS = `http://${FIRESTORE.host}:${FIRESTORE.port}/v1/${ROOT}`;
const ADMIN = { Authorization: 'Bearer owner' };
const CREATED = '2026-01-05T09:00:00Z';
const SENDER = 'sender@example.com';
const HOUR = 60 * 60_000;

const ID = 'd'.repeat(32);
const TEMPLATE = 'a'.repeat(32);
const LOYAL = 'c'.repeat(32);
const LIST = '#/campaigns';
const CAMPAIGN = `#/campaigns/${ID}`;
const REVIEW = `${CAMPAIGN}/review`;
const TO_TEMPLATE = `#/templates/${TEMPLATE}`;
const SETTINGS = '#/settings';

interface Value {
  stringValue?: string;
  booleanValue?: boolean;
  integerValue?: string;
  bytesValue?: string;
  timestampValue?: string;
  arrayValue?: { values?: Value[] };
  mapValue?: { fields: Record<string, Value> };
}
type Fields = Record<string, Value>;
interface Write {
  update: { name: string; fields: Fields };
}

const text = (stringValue: string): Value => ({ stringValue });
const list = (values: string[] = []): Value => ({ arrayValue: { values: values.map(text) } });
const map = (fields: Fields): Value => ({ mapValue: { fields } });
const time = (timestampValue: string): Value => ({ timestampValue });
const number = (value: number): Value => ({ integerValue: String(value) });
const entry = (path: string, fields: Fields): Write => ({
  update: { name: `${ROOT}/${path}`, fields },
});
const idOf = (email: string) => createHash('sha256').update(email).digest('hex');
const codeOf = (email: string) => idOf(email).slice(0, 32);

/** Writes to the database directly, as another device or the cloud job would. */
const seed = async (...writes: Write[]) => {
  const response = await fetch(`${DOCUMENTS}:commit`, {
    method: 'POST',
    headers: ADMIN,
    body: JSON.stringify({ writes }),
  });
  expect(response.status).toBe(200);
};
const remove = async (path: string) => {
  const response = await fetch(`${DOCUMENTS}/${path}`, { method: 'DELETE', headers: ADMIN });
  expect(response.status).toBe(200);
};
/** Reads the database itself, so that a wrong screen cannot hide a wrong record. */
const storedCampaigns = async () => {
  const response = await fetch(`${DOCUMENTS}/campaigns`, { headers: ADMIN });
  expect(response.status).toBe(200);
  const { documents = [] } = (await response.json()) as {
    documents?: { name: string; fields: Fields }[];
  };
  return documents;
};

const TEXTS = {
  name: 'Spring news',
  subject: 'News for {{firstName}}',
  heading: 'Fresh roses',
  text: 'Hi {{firstName}}, welcome.',
  buttonLabel: '',
  buttonUrl: '',
};
const template = (
  changed: Partial<typeof TEXTS> = {},
  fallbacks = { firstName: 'there', lastName: '', fullName: 'there' },
) =>
  entry(`templates/${TEMPLATE}`, {
    ...Object.fromEntries(
      Object.entries({ ...TEXTS, ...changed }).map(([name, value]) => [name, text(value)]),
    ),
    fallbacks: map({
      firstName: text(fallbacks.firstName),
      lastName: text(fallbacks.lastName),
      fullName: text(fallbacks.fullName),
    }),
    updatedAt: time(CREATED),
  });
const customer = (email: string, firstName = '', lastName = '', groupIds: string[] = []) =>
  entry(`customers/${idOf(email)}`, {
    email: text(email),
    firstName: text(firstName),
    lastName: text(lastName),
    firstNameLower: text(firstName.toLowerCase()),
    lastNameLower: text(lastName.toLowerCase()),
    linkCode: text(codeOf(email)),
    createdAt: time(CREATED),
    groupIds: list(groupIds),
  });
const unsubscribed = (email: string) =>
  entry(`suppressions/${idOf(email)}`, {
    unsubscribedAt: time(CREATED),
    unsubscribedVia: text('owner'),
  });
const bounced = (email: string) =>
  entry(`suppressions/${idOf(email)}`, { bouncedAt: time(CREATED) });
const group = (name: string) => entry(`groups/${LOYAL}`, { name: text(name) });
interface Choice {
  name?: string;
  templateId?: string;
  everyone?: boolean;
  groupIds?: string[];
  people?: string[];
  excludedGroupIds?: string[];
}
const draft = ({ name = 'May sale', templateId = TEMPLATE, ...choice }: Choice = {}) =>
  entry(`campaigns/${ID}`, {
    name: text(name),
    status: text('draft'),
    templateId: text(templateId),
    audience: map({
      everyone: { booleanValue: choice.everyone ?? true },
      groupIds: list(choice.groupIds),
      customerIds: list(choice.people?.map(idOf)),
      linkCodes: list(choice.people?.map(codeOf)),
      excludedGroupIds: list(choice.excludedGroupIds),
    }),
    createdBy: text('owner@example.com'),
    createdAt: time(CREATED),
  });
const running = (id: string, status: string, total: number, sent: number) =>
  entry(`campaigns/${id.repeat(32)}`, {
    status: text(status),
    counts: map({
      total: number(total),
      sent: number(sent),
      failed: number(0),
      uncertain: number(0),
      skipped: number(0),
    }),
  });
const details = (changed: Partial<Record<'name' | 'address' | 'email' | 'phone', string>> = {}) => {
  const all = {
    name: 'Sunny Shop',
    address: '1 Example Street',
    email: 'shop@example.com',
    phone: '',
    ...changed,
  };
  return entry(
    'settings/business',
    Object.fromEntries(Object.entries(all).map(([name, value]) => [name, text(value)])),
  );
};
const sender = (age = 0) =>
  entry(`senders/${idOf(SENDER)}`, {
    email: text(SENDER),
    lastRunAt: time(new Date(Date.now() - age).toISOString()),
    emailsLeft: number(100),
  });
const chosen = (email = SENDER) => entry('settings/sender', { senderId: text(idOf(email)) });

const ANA = 'ana@example.com';
const ZOE = 'zoe@example.com';
const DORA = 'dora@example.com';
const EVA = 'eva@example.com';
const BOB = 'bob@example.com';
/** A complete campaign for everyone. Ana and Zoë receive it. */
const seedReady = () =>
  seed(
    template(),
    details(),
    sender(),
    chosen(),
    customer(ANA, 'Ana', 'Lopez'),
    customer(ZOE, 'Zoë'),
    draft(),
  );
/** Two more customers who unsubscribed, and one whose address bounced. */
const seedSkipped = () =>
  seed(
    customer(DORA, 'Dora', 'Stone'),
    customer(EVA, 'Eva'),
    customer(BOB, 'Bob'),
    unsubscribed(DORA),
    unsubscribed(EVA),
    bounced(BOB),
  );

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true });
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const nameField = (page: Page) => page.getByRole('textbox', { name: 'Campaign name' });
const confirmButton = (page: Page) => button(page, 'Confirm and send');
const facts = (page: Page) => page.locator('dl[aria-label="Summary"] dd');
const causes = (page: Page) => region(page, 'What stops this campaign').locator('> ul > li');
const warnings = (page: Page) => region(page, 'Warnings');
const skipped = (page: Page) => region(page, 'Skipped customers');
const mail = (page: Page) => page.frameLocator('iframe[title="Email preview"]');
const alerts = (page: Page) => page.getByRole('alert');
const oldMessage = (page: Page) => page.getByText(/^This review is more than 15 minutes old/);

const expectReady = async (page: Page) => {
  await expect(confirmButton(page)).toHaveAttribute('aria-disabled', 'false');
  await expect(confirmButton(page)).toBeEnabled();
  await expect(causes(page)).toHaveCount(0);
};
const expectBlocked = async (page: Page) => {
  await expect(confirmButton(page)).toHaveAttribute('disabled', '');
  await expect(confirmButton(page)).toHaveAttribute('aria-disabled', 'true');
};
/** Neither a number nor a button may look like an answer while there is none. */
const expectNoReview = async (page: Page) => {
  await expect(confirmButton(page)).toHaveCount(0);
  await expect(facts(page)).toHaveCount(0);
  await expect(skipped(page)).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(/\d+ (recipient|skipped)/);
};
const expectScreen = async (page: Page, address: string, heading: string) => {
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
  await expect.poll(() => new URL(page.url()).hash).toBe(address);
};
const expectNoSidewaysScroll = async (page: Page) => {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);
};
const signIn = async (page: Page, address = REVIEW) => {
  await page.goto(`/${address}`);
  await page.getByLabel('Email address').fill('owner@example.com');
  await button(page, 'Sign in for testing').click();
  await expect(page.getByRole('navigation')).toBeVisible();
};
const open = async (page: Page) => {
  await signIn(page);
  await expect(confirmButton(page)).toBeVisible();
};
const refresh = async (page: Page) => {
  await button(page, 'Refresh review').click();
  await expect(confirmButton(page)).toBeVisible();
};

test('EC-023 AC-1: "Review" shows the email with its picture, the sender, the number and the finish date', async ({
  page,
}) => {
  await seedReady();
  await seedSkipped();
  await page.goto('/');
  const picture = await draw(page, 'jpeg', 100, 50);
  await seed(
    entry(`templates/${TEMPLATE}/pictures/1`, {
      type: text('image/jpeg'),
      alt: text('A rose'),
      position: text('above'),
      data: { bytesValue: picture.toString('base64') },
      width: number(100),
      height: number(50),
    }),
    // The 3 emails that still wait and these 2 take 3 days. A finished campaign does not count.
    entry('settings/sending', { dailyLimit: number(2) }),
    running('1', 'running', 5, 2),
    running('2', 'done', 90, 10),
  );
  await signIn(page, LIST);
  await page
    .getByRole('list', { name: 'Campaigns' })
    .getByRole('link', { name: /May sale/ })
    .click();
  await button(page, 'Review').click();
  await expectScreen(page, REVIEW, 'Review campaign');
  await expect(page.getByRole('heading', { level: 2 })).toHaveText('May sale');

  await expect(facts(page).nth(0)).toHaveText('2 recipients');
  await expect(facts(page).nth(1)).toHaveText(`Sunny Shop <${SENDER}>`);
  const day = await page.evaluate(() => {
    const now = new Date();
    const last = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2);
    return last.toLocaleDateString('en-US', { dateStyle: 'full' });
  });
  await expect(facts(page).nth(2)).toContainText(day);
  await expect(facts(page).nth(2)).toContainText('at most 2 emails per day');
  await expect(facts(page).nth(2)).toContainText('It includes 3 emails of other campaigns');

  const email = region(page, 'Email to send');
  const [first, address] = idOf(ANA) < idOf(ZOE) ? ['Ana', ANA] : ['Zoë', ZOE];
  await expect(email.getByText(/^Shown for /)).toContainText(address);
  await expect(email.getByRole('definition')).toHaveText([
    `Sunny Shop <${SENDER}>`,
    `News for ${first}`,
  ]);
  await expect(mail(page).getByText(`Hi ${first}, welcome.`)).toBeVisible();
  await expect(mail(page).getByText('1 Example Street')).toBeVisible();
  const image = mail(page).getByRole('img', { name: 'A rose' });
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((node: HTMLImageElement) => [node.naturalWidth, node.naturalHeight]))
    .toEqual([100, 50]);
  await expectReady(page);
  await expect(warnings(page)).toHaveCount(0);
  await expectNoSidewaysScroll(page);

  // Only looking at the review, also again, must not change or confirm anything.
  const before = await storedCampaigns();
  expect(before.find(({ name }) => name.endsWith(ID))!.fields['status']).toEqual(text('draft'));
  await refresh(page);
  await expectReady(page);
  expect(await storedCampaigns()).toEqual(before);
  await expectScreen(page, REVIEW, 'Review campaign');
});

test('EC-023 AC-2: "3 skipped" has the number for each reason, which opens the names', async ({
  page,
}) => {
  await seedReady();
  await seedSkipped();
  await open(page);
  await expect(skipped(page).getByRole('heading')).toHaveText('3 skipped');
  await expect(skipped(page).getByRole('button')).toHaveText(['Unsubscribed: 2', 'Bounced: 1']);
  await expect(skipped(page).getByRole('list')).toHaveCount(0);
  await expect(facts(page).nth(0)).toHaveText('2 recipients');

  await button(page, 'Unsubscribed: 2').click();
  const names = skipped(page).getByRole('list', { name: 'Unsubscribed' }).getByRole('listitem');
  await expect(names).toHaveCount(2);
  await expect(names.filter({ hasText: `Dora Stone ${DORA}` })).toHaveCount(1);
  await expect(names.filter({ hasText: `Eva ${EVA}` })).toHaveCount(1);
  await pressWithKeyboard(page, 'Bounced: 1');
  await expect(
    skipped(page).getByRole('list', { name: 'Bounced' }).getByRole('listitem'),
  ).toHaveText([`Bob ${BOB}`]);
  await button(page, 'Unsubscribed: 2').click();
  await expect(names).toHaveCount(0);
  await expectReady(page);
});

test('EC-023 AC-2: 120 skipped names come 50 at a time, and the keyboard continues at the new ones', async ({
  page,
}) => {
  await seedReady();
  const people = Array.from({ length: 120 }, (_, index) => `c${index}@example.com`);
  await seed(...people.map((email) => customer(email)), ...people.map(unsubscribed));
  await open(page);
  await expect(skipped(page).getByRole('heading')).toHaveText('120 skipped');
  await button(page, 'Unsubscribed: 120').click();
  const names = skipped(page).getByRole('listitem');
  await expect(names).toHaveCount(50);
  for (const [shown, total] of [
    [50, 100],
    [100, 120],
  ] as const) {
    await button(page, 'Show more').focus();
    await page.keyboard.press('Enter');
    await expect(names).toHaveCount(total);
    await expect(names.nth(shown)).toBeFocused();
    await expect(names.nth(shown)).toBeInViewport();
  }
  await expect(button(page, 'Show more')).toHaveCount(0);
  expect(new Set(await names.allTextContents())).toEqual(new Set(people));
});

interface Blocking {
  name: string;
  break: () => Promise<unknown>;
  repair: () => Promise<unknown>;
  says: string;
  /** Every link of the cause, with the heading of the screen that it opens. */
  links: [name: string, address: string, heading: string][];
}
const toCampaign = (name: string): Blocking['links'] => [[name, CAMPAIGN, 'Edit campaign']];
const BLOCKING: Blocking[] = [
  {
    name: 'incomplete details',
    break: () => seed(details({ address: '', email: '' })),
    repair: () => seed(details()),
    says: 'These business details are missing:Mailing addressContact email address or phone number',
    links: [['Business details in Settings', SETTINGS, 'Settings']],
  },
  {
    name: 'no chosen account',
    break: () => remove('settings/sender'),
    repair: () => seed(chosen()),
    says: 'No sending account is chosen',
    links: [['Sending account in Settings', SETTINGS, 'Settings']],
  },
  {
    name: 'an account that is not connected',
    break: () => seed(chosen('other@example.com')),
    repair: () => seed(chosen()),
    says: 'The chosen sending account is not connected',
    links: [['Sending account in Settings', SETTINGS, 'Settings']],
  },
  {
    name: 'a deleted template',
    break: () => remove(`templates/${TEMPLATE}`),
    repair: () => seed(template()),
    says: 'The template of this campaign was deleted.',
    links: toCampaign('Choose another template'),
  },
  {
    name: 'a template with a problem',
    break: () => seed(template({ heading: 'Hello {{nick}}' })),
    repair: () => seed(template()),
    says: 'The heading has the unknown field "{{nick}}".',
    links: [['Edit the template', TO_TEMPLATE, 'Edit template']],
  },
  {
    name: 'a subject that is empty for one customer only',
    break: () =>
      seed(
        customer(ZOE),
        template({ subject: '{{firstName}}' }, { firstName: '', lastName: '', fullName: '' }),
      ),
    repair: () => seed(customer(ZOE, 'Zoë'), template()),
    says: 'The subject is empty. The first customer with this problem:',
    links: [
      [ZOE, `#/customers/${idOf(ZOE)}`, 'Customer'],
      ['Edit the template', TO_TEMPLATE, 'Edit template'],
    ],
  },
  {
    name: 'only skipped customers',
    break: () => seed(unsubscribed(ANA), bounced(ZOE)),
    repair: async () => {
      await remove(`suppressions/${idOf(ANA)}`);
      await remove(`suppressions/${idOf(ZOE)}`);
    },
    says: 'Every customer that you chose is skipped',
    links: toCampaign('Choose the recipients'),
  },
  {
    name: 'nobody chosen',
    break: () => seed(draft({ everyone: false })),
    repair: () => seed(draft()),
    says: 'Nobody would receive this campaign.',
    links: toCampaign('Choose the recipients'),
  },
  {
    name: 'a deleted group that was left out',
    break: () => seed(draft({ excludedGroupIds: [LOYAL] })),
    repair: () => seed(draft()),
    says: '1 group that you left out was deleted. The former members could now receive this campaign.',
    links: toCampaign('Check the groups to leave out'),
  },
  {
    name: 'no name',
    break: () => seed(draft({ name: '' })),
    repair: () => seed(draft()),
    says: 'The campaign has no name.',
    links: toCampaign('Enter a name'),
  },
  {
    name: 'no template',
    break: () => seed(draft({ templateId: '' })),
    repair: () => seed(draft()),
    says: 'No template is chosen.',
    links: toCampaign('Choose a template'),
  },
];

for (const { name, break: breakIt, repair, says, links } of BLOCKING) {
  test(`EC-023 AC-4: ${name} disables "Confirm and send", and the link leads to the right screen`, async ({
    page,
  }) => {
    await seedReady();
    await open(page);
    await expectReady(page);
    await breakIt();
    await refresh(page);
    await expect(causes(page)).toHaveCount(1);
    await expect(causes(page)).toContainText(says);
    await expect(causes(page).getByRole('link')).toHaveCount(links.length);
    await expectBlocked(page);
    for (const [linkName, address, heading] of links) {
      await causes(page).getByRole('link', { name: linkName, exact: true }).click();
      await expectScreen(page, address, heading);
      await page.goBack();
      await expectScreen(page, REVIEW, 'Review campaign');
      await expect(causes(page)).toHaveCount(1);
    }
    await repair();
    await refresh(page);
    await expectReady(page);
  });
}

test('EC-023 AC-4: all causes together are listed, each with a link', async ({ page }) => {
  await seed(
    template({ subject: '', text: 'Hi {{firstName', buttonLabel: 'Shop' }),
    customer(DORA, 'Dora'),
    unsubscribed(DORA),
    draft({ name: '', everyone: false, people: [DORA], excludedGroupIds: [LOYAL] }),
  );
  await open(page);
  await expect(causes(page)).toHaveText([
    /^The campaign has no name/,
    /^1 group that you left out was deleted/,
    /^Every customer that you chose is skipped/,
    /^No sending account is chosen/,
    /^The subject is empty/,
    /^The text has the unfinished field/,
    /^The button has a label but no address/,
    /^These business details are missing/,
  ]);
  for (const cause of await causes(page).all()) {
    await expect(cause.getByRole('link')).toHaveCount(1);
  }
  await expectBlocked(page);
  await expect(facts(page)).toHaveText([
    '0 recipients',
    'No sending account chosen',
    'None, because there are no recipients',
  ]);
  await expect(skipped(page).getByRole('button')).toHaveText(['Unsubscribed: 1']);
  await expectNoSidewaysScroll(page);
});

test('EC-023 AC-6: "[product name]" is named in a warning that does not block', async ({
  page,
}) => {
  await seedReady();
  await seed(template({ text: 'Hi {{firstName}}, look at [product name] today.' }));
  await open(page);
  await expect(warnings(page).getByRole('listitem')).toHaveText(['[product name]']);
  await expect(warnings(page)).toContainText('It does not stop you from sending');
  await expectReady(page);
  await link(page, 'Replace them in the template').click();
  await expectScreen(page, TO_TEMPLATE, 'Edit template');
  await page.getByRole('textbox', { name: 'Text', exact: true }).fill('Hi, look at roses.');
  await button(page, 'Save').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Templates');
  await page.goto(`/${REVIEW}`);
  await expectReady(page);
  await expect(warnings(page)).toHaveCount(0);
});

test('EC-023: an account that is not responding is a warning and does not block', async ({
  page,
}) => {
  await seedReady();
  await seed(sender(2 * HOUR));
  await open(page);
  await expect(warnings(page)).toContainText('The chosen sending account is not responding');
  await expect(facts(page).nth(1)).toHaveText(`Sunny Shop <${SENDER}>`);
  await expectReady(page);
  await seed(sender());
  await refresh(page);
  await expect(warnings(page)).toHaveCount(0);
});

test('EC-023: a review gets old while it is open, and refreshing makes it valid again', async ({
  page,
}) => {
  await page.clock.install();
  await seedReady();
  await open(page);
  await expectReady(page);
  await page.clock.fastForward(14 * 60_000);
  await page.waitForTimeout(300);
  await expect(oldMessage(page)).toHaveCount(0);
  await expectReady(page);
  await page.clock.fastForward(70_000);
  await expect(oldMessage(page)).toBeVisible();
  await expect(confirmButton(page)).toHaveAttribute('aria-disabled', 'true');
  await seed(draft({ name: 'June sale' }));
  await pressWithKeyboard(page, 'Refresh review');
  await expect(page.getByRole('heading', { level: 2 })).toHaveText('June sale');
  await expect(oldMessage(page)).toHaveCount(0);
  await expectReady(page);
  await expect(button(page, 'Refresh review')).toBeFocused();
});

for (const [part, address] of [
  ['the customers, groups and settings', READING],
  ['the template', SAVING],
  ['the free limit', /runAggregationQuery/],
] as const) {
  test(`EC-023: a slow and failed read of ${part} never looks like a review`, async ({
    page,
    outsideRequests,
  }) => {
    test.setTimeout(240_000);
    await seedReady();
    await open(page);
    await expectReady(page);
    const read = await hold(page, address);
    await pressWithKeyboard(page, 'Refresh review');
    await read.started();
    await expect(page.getByRole('status')).toHaveText(/^Checking the campaign/);
    await expectNoReview(page);
    // A second press does not start again.
    await pressWithKeyboard(page, 'Refresh review');
    read.fail();
    await expect(alerts(page)).toContainText('internet connection', { timeout: 90_000 });
    await expectNoReview(page);
    await expect(button(page, 'Try again')).toBeFocused();
    await read.repair();
    await expect(async () => {
      if (await button(page, 'Try again').isVisible()) await button(page, 'Try again').click();
      await expect(confirmButton(page)).toBeVisible();
    }).toPass({ timeout: 90_000 });
    await expectReady(page);
    await expect(facts(page).nth(0)).toHaveText('2 recipients');
    expectOnlyConnectionCheck(outsideRequests);
  });
}

test('EC-023: a late answer does not show up on another screen or replace a newer review', async ({
  page,
}) => {
  await seedReady();
  await signIn(page, LIST);
  const read = await hold(page, SAVING, 'reply');
  await page.goto(`/${REVIEW}`);
  await read.started();
  await expectNoReview(page);
  await link(page, 'Groups').click();
  await expectScreen(page, '#/groups', 'Groups');
  await seed(draft({ name: 'June sale' }), customer(DORA, 'Dora'));
  await page.goBack();
  await expect(page.getByRole('status')).toHaveText(/^Checking the campaign/);
  await expectNoReview(page);
  await read.finish();
  await expect(page.getByRole('heading', { level: 2 })).toHaveText('June sale');
  await expect(facts(page).nth(0)).toHaveText('3 recipients');

  const second = await hold(page, SAVING, 'reply');
  await button(page, 'Refresh review').click();
  await second.started();
  await link(page, 'Groups').click();
  await second.finish();
  await expectScreen(page, '#/groups', 'Groups');
  await expect(confirmButton(page)).toHaveCount(0);
});

test('EC-023: refreshing shows a draft that another device changed or deleted', async ({
  page,
}) => {
  await seedReady();
  await open(page);
  await expect(facts(page).nth(0)).toHaveText('2 recipients');
  await seed(draft({ name: 'June sale', everyone: false, people: [ANA] }));
  await refresh(page);
  await expect(page.getByRole('heading', { level: 2 })).toHaveText('June sale');
  await expect(facts(page).nth(0)).toHaveText('1 recipient');
  await remove(`campaigns/${ID}`);
  await button(page, 'Refresh review').click();
  await expect(page.getByText('This campaign draft does not exist.')).toBeVisible();
  await expectNoReview(page);
  await link(page, 'Back to Campaigns').click();
  await expectScreen(page, LIST, 'Campaigns');
});

test('EC-023: from a new campaign, a reload keeps the review, and Back returns to the one saved draft', async ({
  page,
}) => {
  await seedReady();
  await remove(`campaigns/${ID}`);
  await signIn(page, LIST);
  await link(page, 'New campaign').click();
  await nameField(page).fill('New sale');
  await page.getByRole('combobox', { name: 'Template' }).selectOption('Spring news');
  await page.getByRole('radio', { name: 'Everyone' }).check();
  await button(page, 'Review').click();
  await expect(page.getByRole('heading', { level: 2 })).toHaveText('New sale');
  const saved = await storedCampaigns();
  expect(saved).toHaveLength(1);
  const address = `#/campaigns/${saved[0]!.name.split('/').at(-1)!}`;
  await expectScreen(page, `${address}/review`, 'Review campaign');
  await page.reload();
  await expect(page.getByRole('heading', { level: 2 })).toHaveText('New sale');
  await expectReady(page);

  await page.goBack();
  await expectScreen(page, address, 'Edit campaign');
  await expect(nameField(page)).toHaveValue('New sale');
  await nameField(page).fill('Newer sale');
  await button(page, 'Review').click();
  await expect(page.getByRole('heading', { level: 2 })).toHaveText('Newer sale');
  expect(await storedCampaigns()).toHaveLength(1);
  await page.goBack();
  await expectScreen(page, address, 'Edit campaign');
  await expect(nameField(page)).toHaveValue('Newer sale');
  await page.goBack();
  await expectScreen(page, LIST, 'Campaigns');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('EC-023: when saving fails, the review does not open and the changes stay', async ({
  page,
  outsideRequests,
}) => {
  test.setTimeout(180_000);
  await seedReady();
  await signIn(page, CAMPAIGN);
  await nameField(page).fill('Changed sale');
  const saving = await hold(page, SAVING);
  await button(page, 'Review').click();
  await saving.started();
  await expectScreen(page, CAMPAIGN, 'Edit campaign');
  saving.fail();
  await expect(alerts(page)).toContainText('internet connection', { timeout: 90_000 });
  await expectScreen(page, CAMPAIGN, 'Edit campaign');
  await expect(nameField(page)).toHaveValue('Changed sale');
  expect((await storedCampaigns())[0]!.fields['name']).toEqual(text('May sale'));
  await saving.repair();
  await expect(async () => {
    if (await button(page, 'Review').isVisible()) await button(page, 'Review').click();
    await expect(page.getByRole('heading', { level: 2 })).toHaveText('Changed sale');
  }).toPass({ timeout: 60_000 });
  await expectScreen(page, REVIEW, 'Review campaign');
  await expectReady(page);
  expectOnlyConnectionCheck(outsideRequests);
});

test('EC-023: HTML in names is shown as text', async ({ page }) => {
  const html = '<img src=x onerror="window.top.hacked=1">';
  await seedReady();
  await seed(
    template({ name: `${html}t`, heading: `[${html}p]` }),
    details({ name: `${html}b` }),
    customer(ANA, `${html}a`),
    customer(ZOE, `${html}z`),
    customer(DORA, `${html}d`),
    unsubscribed(DORA),
    draft({ name: `${html}n` }),
  );
  await open(page);
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(`${html}n`);
  await expect(facts(page).nth(1)).toHaveText(`${html}b <${SENDER}>`);
  await expect(warnings(page).getByRole('listitem')).toHaveText([`[${html}p]`]);
  await expect(page.getByText(`Template: ${html}t`)).toBeVisible();
  await button(page, 'Unsubscribed: 1').click();
  await expect(skipped(page).getByRole('listitem')).toHaveText(`${html}d ${DORA}`);
  await expect(mail(page).getByRole('heading')).toHaveText(`[${html}p]`);
  await expect(mail(page).locator('img')).toHaveCount(0);
  await expect(page.locator('main img')).toHaveCount(0);
  await expectReady(page);
  expect(await page.evaluate(() => 'hacked' in window)).toBe(false);
});

test('EC-023: the longest names fit a phone of 320 pixels with text of 200%', async ({ page }) => {
  const long = 'W'.repeat(100);
  const [first, second] = ['v', 'w'].map((letter) => `${letter.repeat(242)}@example.com`) as [
    string,
    string,
  ];
  await seed(
    template(
      { name: long, subject: '{{firstName}}', heading: `[${'W'.repeat(140)}]` },
      { firstName: '', lastName: '', fullName: '' },
    ),
    details({ name: long, address: '' }),
    sender(2 * HOUR),
    chosen(),
    group('W'.repeat(60)),
    customer(first, '', long),
    customer(second, long, long),
    unsubscribed(second),
    draft({ name: long, excludedGroupIds: ['b'.repeat(32)] }),
  );
  await page.setViewportSize({ width: 320, height: 640 });
  await open(page);
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  await expect(causes(page)).toHaveCount(3);
  await expect(warnings(page)).toBeVisible();
  await button(page, 'Unsubscribed: 1').click();
  await expect(skipped(page).getByRole('listitem')).toBeVisible();
  for (const width of ['Phone', 'Computer']) {
    await page.getByRole('radio', { name: width }).check();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      320,
    );
  }
  for (const name of ['Confirm and send', 'Refresh review']) {
    await button(page, name).scrollIntoViewIfNeeded();
    await expect(button(page, name)).toBeInViewport({ ratio: 1 });
  }
});
