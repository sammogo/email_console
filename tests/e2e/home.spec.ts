import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import { toRestFields } from '../../src/adapters/apps-script/firestore-values.ts';
import type { Fields } from '../../src/modules/sending/job-database.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { expectOnlyConnectionCheck } from './support/slow.ts';
import { expect, test } from './support/test.ts';

const DATABASE = `http://${FIRESTORE.host}:${FIRESTORE.port}`;
const DOCUMENTS = `${DATABASE}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const ADMIN = { Authorization: 'Bearer owner' };
const OWNER = 'owner@example.com';
const ACCOUNT = 'shop@example.com';
const MAY = 'a'.repeat(32);
const JUNE = 'b'.repeat(32);
const TEMPLATE = 'e'.repeat(32);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const LONG = { timeout: 90_000 };
const STEPS = [
  { label: 'Enter business details', screen: 'Settings', shows: 'Business name' },
  { label: 'Add customers', screen: 'Customers', shows: 'First name (optional)' },
  { label: 'Create a template', screen: 'Templates', shows: undefined },
  { label: 'Choose the sending account', screen: 'Settings', shows: 'Business name' },
  { label: 'Send a campaign', screen: 'Campaigns', shows: undefined },
];

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
/** Writes a whole entry, past the security rules. */
const put = async (path: string, fields: Fields) => {
  const response = await fetch(`${DOCUMENTS}/${path}`, {
    method: 'PATCH',
    headers: { ...ADMIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: toRestFields(fields) }),
  });
  expect(response.status).toBe(200);
};
const remove = async (path: string) => {
  const response = await fetch(`${DOCUMENTS}/${path}`, { method: 'DELETE', headers: ADMIN });
  expect(response.status).toBe(200);
};

const putDetails = (change: Fields = {}) =>
  put('settings/business', {
    ...{ name: 'Example Shop', address: '1 Main Street', email: '', phone: '555 0100' },
    ...change,
  });
const putCustomer = (email: string, firstName: string, lastName = '', index = 0) =>
  put(`customers/${sha256(email)}`, {
    ...{ email, firstName, lastName },
    ...{ firstNameLower: firstName.toLowerCase(), lastNameLower: lastName.toLowerCase() },
    linkCode: index.toString(16).padStart(32, '0'),
    createdAt: new Date(Date.UTC(2026, 0, 5) - index),
  });
const putTemplate = (name = 'Spring news', subject = 'Hello') =>
  put(`templates/${TEMPLATE}`, {
    ...{ name, subject, heading: '', text: 'We have news.', buttonLabel: '', buttonUrl: '' },
    fallbacks: { firstName: 'there', lastName: '', fullName: 'there' },
    updatedAt: new Date(),
  });
/** An account that ran this many milliseconds ago. */
const connectAccount = (age = 0, email = ACCOUNT, change: Fields = {}) =>
  put(`senders/${sha256(email)}`, {
    ...{ email, lastRunAt: new Date(Date.now() - age), emailsLeft: 100 },
    ...change,
  });
const chooseAccount = (email = ACCOUNT) => put('settings/sender', { senderId: sha256(email) });
const putCampaign = (id: string, name: string, counts: Fields, change: Fields = {}) =>
  put(`campaigns/${id}`, {
    ...{ name, status: 'running', createdBy: OWNER, createdAt: new Date() },
    ...{ confirmedBy: OWNER, confirmedAt: new Date(), attemptId: 'c'.repeat(32) },
    template: { name: 'News', subject: 'Hello' },
    counts: { sent: 0, failed: 0, uncertain: 0, skipped: 0, ...counts },
    pictureCount: 0,
    ...change,
  });

const main = (page: Page) => page.getByRole('main');
const alert = (page: Page) => main(page).getByRole('alert');
const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const menu = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name, exact: true });
const steps = (page: Page) =>
  page.getByRole('list', { name: 'Next steps', exact: true }).getByRole('listitem');
const current = (page: Page) =>
  page.getByRole('list', { name: 'Current campaigns', exact: true }).getByRole('listitem');
const last = (page: Page) =>
  page.getByRole('list', { name: 'Last campaign', exact: true }).getByRole('listitem');
const signIn = async (page: Page, account = OWNER) => {
  await page.goto('/');
  await page.getByLabel('Email address').fill(account);
  await page.getByRole('button', { name: 'Sign in for testing' }).click();
  await expect(heading(page)).toHaveText('Home');
};
const longDate = (time: number) =>
  new Date(time).toLocaleDateString('en-US', { dateStyle: 'full' });
/** The steps with their mark, such as "done", "next" or "open". */
const expectSteps = async (page: Page, ...marks: string[]) => {
  await expect(steps(page)).toHaveCount(5);
  const shown = await steps(page).evaluateAll((all) =>
    all.map((item) => {
      const text = item.textContent;
      const isNext = item.getAttribute('aria-current') === 'step';
      if (isNext !== text.includes('Next')) return 'mixed';
      return text.includes('✓ Done') ? (isNext ? 'mixed' : 'done') : isNext ? 'next' : 'open';
    }),
  );
  expect(shown).toEqual(marks);
};

test('EC-037: AC-1 an empty app shows five steps, and the first is next', async ({ page }) => {
  await signIn(page);
  await expect(steps(page).getByRole('link')).toHaveText(STEPS.map(({ label }) => label));
  await expectSteps(page, 'next', 'open', 'open', 'open', 'open');
  await expect(steps(page).first().getByText('Next', { exact: true })).toBeVisible();
  await expect(main(page)).not.toContainText('Coming soon');
  await expect(alert(page)).toHaveCount(0);
});

test('EC-037: AC-2 details and a customer are ticked, and the template is next', async ({
  page,
}) => {
  await putDetails();
  await putCustomer('ana@example.com', 'Ana');
  await signIn(page);
  await expectSteps(page, 'done', 'done', 'next', 'open', 'open');
  await expect(steps(page).nth(0)).toContainText('✓ Done');
  await expect(steps(page).nth(2)).toContainText('Next');
});

test('EC-037: a step opens again when its data is deleted or no longer complete', async ({
  page,
}) => {
  await putDetails();
  await putCustomer('ana@example.com', 'Ana');
  await putTemplate();
  await connectAccount();
  await chooseAccount();
  await signIn(page);
  await expectSteps(page, 'done', 'done', 'done', 'done', 'next');

  // She deletes her only template in the app.
  await steps(page).nth(2).getByRole('link').click();
  await page.getByRole('button', { name: 'Delete Spring news', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(main(page)).toContainText('There are no templates yet');
  await menu(page, 'Home').click();
  await expectSteps(page, 'done', 'done', 'next', 'done', 'open');

  await putDetails({ phone: '' });
  await remove(`customers/${sha256('ana@example.com')}`);
  await remove(`senders/${sha256(ACCOUNT)}`);
  await page.reload();
  await expectSteps(page, 'next', 'open', 'open', 'open', 'open');
  await expect(steps(page).nth(3)).toContainText('The chosen sending account is not connected');
});

test('EC-037: AC-3 every step opens its screen, with the mouse and when it is done', async ({
  page,
}) => {
  const openAll = async () => {
    for (const [index, { label, screen, shows }] of STEPS.entries()) {
      const link = steps(page).nth(index).getByRole('link', { name: label, exact: true });
      expect((await link.boundingBox())!.height, label).toBeGreaterThanOrEqual(44);
      await link.click();
      await expect(heading(page), label).toHaveText(screen);
      await expect(menu(page, screen)).toHaveAttribute('aria-current', 'page');
      if (shows) await expect(main(page).getByLabel(shows, { exact: true })).toBeVisible();
      else await expect(main(page).getByRole('link', { name: /^New / })).toBeVisible();
      await page.goBack();
      await expect(heading(page)).toHaveText('Home');
    }
  };
  await signIn(page);
  await expectSteps(page, 'next', 'open', 'open', 'open', 'open');
  await openAll();
  await putDetails();
  await putCustomer('ana@example.com', 'Ana');
  await putTemplate();
  await connectAccount();
  await chooseAccount();
  await page.reload();
  await expectSteps(page, 'done', 'done', 'done', 'done', 'next');
  await openAll();
});

test('EC-037: AC-4 a running campaign comes first, with progress and finish date', async ({
  page,
}) => {
  await connectAccount(5 * MINUTE);
  await chooseAccount();
  const before = Date.now();
  // 250 of 300 are waiting. With 100 a day, today is the first of 3 days.
  await putCampaign(MAY, 'May sale', { total: 300, sent: 45, failed: 2, uncertain: 1, skipped: 2 });
  await signIn(page);
  await expect(current(page)).toHaveCount(1);
  await expect(current(page)).toContainText(
    '45 of 300 sent, 2 failed, 1 uncertain, 2 skipped, 250 waiting',
  );
  await expect(current(page)).toContainText(`Expected finish: ${longDate(before + 2 * DAY)}.`);
  await expect(current(page)).toContainText('at most 100 emails per day');
  await expect(steps(page)).toHaveCount(0);
  await expect(alert(page)).toHaveCount(0);
  // First: directly below the name of the screen, and visible without scrolling.
  const firstLines = (await main(page).innerText()).split('\n').filter((line) => line.trim());
  expect(firstLines.slice(0, 3)).toEqual(['Home', 'Current campaign', 'May sale']);
  await expect(current(page).getByText('Expected finish:')).toBeInViewport();
  await current(page).getByRole('link', { name: 'May sale', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'May sale' })).toBeVisible();
  await expect(main(page)).toContainText('250 remaining');
});

test('EC-037: AC-4 two running campaigns are shown in the order of sending', async ({ page }) => {
  await connectAccount();
  await chooseAccount();
  const before = Date.now();
  // The names and IDs are in the other order.
  await putCampaign(
    MAY,
    'A later sale',
    { total: 100 },
    { confirmedAt: new Date(before - MINUTE) },
  );
  await putCampaign(
    JUNE,
    'The older sale',
    { total: 150 },
    { confirmedAt: new Date(before - DAY) },
  );
  await signIn(page);
  await expect(current(page).getByRole('link')).toHaveText(['The older sale', 'A later sale']);
  await expect(current(page).nth(0)).toContainText(`Expected finish: ${longDate(before + DAY)}.`);
  await expect(current(page).nth(1)).toContainText(
    `Expected finish: ${longDate(before + 2 * DAY)}.`,
  );
});

test('EC-037: after the last email, Home shows the last campaign and no steps', async ({
  page,
}) => {
  await putCampaign(MAY, 'May sale', { total: 10, sent: 10 }, { status: 'finished' });
  await signIn(page);
  await expect(last(page)).toContainText('May sale');
  await expect(last(page)).toContainText('Finished');
  await expect(last(page)).toContainText('10 of 10 sent');
  await expect(steps(page)).toHaveCount(0);
  await main(page).getByRole('link', { name: 'New campaign', exact: true }).click();
  await expect(heading(page)).toHaveText('New campaign');
});

/** Campaigns that are being prepared, with IDs that come before all others. */
const putPreparing = async (count: number) => {
  for (let index = 0; index < count; index++) {
    await put(`campaigns/${`${index}`.padStart(32, '0')}`, {
      ...{ name: `Preparing ${index}`, status: 'preparing', createdBy: OWNER },
      ...{ createdAt: new Date(), attemptId: 'c'.repeat(32), progressAt: new Date() },
    });
  }
};

test('EC-037: AC-4 a paused campaign is shown next to many that are being prepared', async ({
  page,
}) => {
  await connectAccount();
  await chooseAccount();
  await putPreparing(9);
  await putCampaign(MAY, 'May sale', { total: 300, sent: 45, failed: 5 }, { status: 'paused' });
  await signIn(page);
  await expect(current(page)).toHaveCount(1);
  await expect(current(page).getByRole('link')).toHaveText('May sale');
  await expect(current(page).getByText('Paused', { exact: true })).toBeVisible();
  await expect(current(page)).toContainText('45 of 300 sent, 5 failed, 250 waiting');
  await expect(current(page)).toContainText('This campaign waits until you resume it.');
  await expect(main(page)).not.toContainText(/Expected finish|Preparing|There can be more/);
  await expect(steps(page)).toHaveCount(0);
  await expect(alert(page)).toHaveCount(0);

  // A running one comes first, and does not wait for the paused one.
  const before = Date.now();
  const older = { confirmedAt: new Date(before - DAY) };
  await putCampaign(MAY, 'May sale', { total: 300 }, { status: 'paused', ...older });
  await putCampaign(JUNE, 'June sale', { total: 150 });
  await page.reload();
  await expect(current(page).getByRole('link')).toHaveText(['June sale', 'May sale']);
  await expect(current(page).nth(0)).toContainText(`Expected finish: ${longDate(before + DAY)}.`);
  await expect(current(page).nth(0)).not.toContainText('Paused');
  await expect(current(page).nth(1)).toContainText('Paused');
  await expect(current(page).nth(1)).not.toContainText('Expected finish');
});

test('EC-037: with 8 paused campaigns and none running, Home shows 6 and links to all', async ({
  page,
}) => {
  await putPreparing(3);
  for (let id = 1; id <= 8; id++) {
    await putCampaign(`${id}`.repeat(32), `Sale ${id}`, { total: 10 }, { status: 'paused' });
  }
  await signIn(page);
  await expect(current(page)).toHaveCount(6);
  await expect(current(page).getByText('Paused', { exact: true })).toHaveCount(6);
  await expect(main(page)).toContainText('There can be more campaigns.');
  await expect(main(page)).not.toContainText(/Expected finish|Preparing/);
  // Without an account, too: nothing is being sent that could have stopped.
  await expect(alert(page)).toHaveCount(0);
  await main(page).getByRole('link', { name: 'See all campaigns', exact: true }).click();
  await expect(heading(page)).toHaveText('Campaigns');
  const all = page.getByRole('list', { name: 'Campaigns' }).getByRole('link');
  await expect(all.filter({ hasText: 'Sale' })).toHaveCount(8);
});

test('EC-037: a cancelled campaign is shown as the last one, not as a current one', async ({
  page,
}) => {
  await putPreparing(8);
  const older = { status: 'finished', confirmedAt: new Date(Date.now() - DAY) };
  await putCampaign(MAY, 'May sale', { total: 10, sent: 10 }, older);
  await putCampaign(JUNE, 'June sale', { total: 10, sent: 4 }, { status: 'cancelled' });
  await signIn(page);
  await expect(last(page)).toHaveCount(1);
  await expect(last(page).getByRole('link')).toHaveText('June sale');
  await expect(last(page).getByText('Cancelled', { exact: true })).toBeVisible();
  await expect(last(page)).toContainText('4 of 10 sent');
  await expect(main(page)).toContainText('You have no current campaign.');
  await expect(main(page)).not.toContainText(/waiting|Expected finish|Preparing|May sale/);
  await expect(current(page)).toHaveCount(0);
  await expect(steps(page)).toHaveCount(0);
});

test('EC-037: a stopped account and damaged entries promise no finish date', async ({ page }) => {
  await putCampaign(MAY, 'May <b>sale</b>', { total: 'many' });
  await putCampaign(JUNE, 'June sale', { total: 10 }, { confirmedAt: null });
  await put('settings/sending', { dailyLimit: 'a lot' });
  await signIn(page);
  await expect(alert(page)).toContainText('Sending has stopped. No sending account is chosen');
  await expect(current(page)).toHaveCount(2);
  const may = current(page).filter({ hasText: 'May <b>sale</b>' });
  await expect(may).toContainText('The saved numbers of this campaign are damaged');
  await expect(main(page).locator('b')).toHaveCount(0);
  await expect(main(page)).not.toContainText(/Expected finish|Invalid Date|NaN|undefined/);
  await alert(page).getByRole('link').click();
  await expect(heading(page)).toHaveText('Settings');
});

test('EC-037: damaged details, account and choice open the steps again', async ({ page }) => {
  await put('settings/business', { name: ' ' });
  await put(`senders/${sha256(ACCOUNT)}`, { email: 7, lastRunAt: 'now', emailsLeft: 'many' });
  await put('settings/sender', { senderId: 12 });
  await signIn(page);
  await expectSteps(page, 'next', 'open', 'open', 'open', 'open');
  await expect(main(page)).not.toContainText(/Invalid Date|NaN|undefined/);
});

test('EC-037: a wrong clock on this device is explained, and promises no date', async ({
  page,
}) => {
  await connectAccount();
  await chooseAccount();
  await page.clock.setFixedTime(new Date(Date.now() + 2 * 60 * MINUTE));
  await signIn(page);
  await expectSteps(page, 'next', 'open', 'open', 'done', 'open');
  const advice = 'Check that the date and time on this device are right';
  await expect(steps(page).nth(3)).toContainText(advice);
  await putCampaign(MAY, 'May sale', { total: 10, sent: 4 });
  await page.reload();
  await expect(alert(page)).toContainText(advice);
  await expect(current(page)).toContainText('4 of 10 sent, 6 waiting');
  await expect(main(page)).not.toContainText('Expected finish');
});

test('EC-037: a failed read shows no steps, and Home can try again', async ({
  page,
  outsideRequests,
}) => {
  test.setTimeout(240_000);
  await putDetails();
  await signIn(page);
  await expectSteps(page, 'done', 'next', 'open', 'open', 'open');
  await menu(page, 'Groups').click();
  await expect(main(page)).toContainText('There are no groups yet');
  await page.route(`${DATABASE}/**`, (route) => route.abort('internetdisconnected'));
  await menu(page, 'Home').click();
  await expect(alert(page)).toContainText('Check your internet connection', LONG);
  await expect(steps(page)).toHaveCount(0);
  await expect(main(page)).not.toContainText(/No campaign|Last campaign/);
  await page.unroute(`${DATABASE}/**`);
  await expect(async () => {
    const again = page.getByRole('button', { name: 'Try again', exact: true });
    if (await again.isVisible()) await again.click();
    await expect(steps(page)).toHaveCount(5, { timeout: 10_000 });
  }).toPass(LONG);
  await expectSteps(page, 'done', 'next', 'open', 'open', 'open');
  expectOnlyConnectionCheck(outsideRequests);
});

test.describe('EC-037: AC-6 long names on a phone', () => {
  const wide = (count: number) => 'W'.repeat(count);
  const longAddress = (letter: string) =>
    `${letter.repeat(64)}@${`${letter.repeat(60)}.`.repeat(2)}example.com`;
  const LONG_OWNER = longAddress('o');
  const LONG_ACCOUNT = longAddress('s');

  const expectFits = async (page: Page, where: string) => {
    const problems = await page.evaluate(() => {
      const root = document.documentElement;
      const found: string[] = [];
      const width = root.clientWidth;
      if (root.scrollWidth > width) found.push(`scrolls sideways: ${root.scrollWidth} > ${width}`);
      const pressable = document.querySelectorAll<HTMLElement>('button, a, [role="button"]');
      if (pressable.length === 0) found.push('there is nothing to press');
      for (const one of pressable) {
        const { left, right, height } = one.getBoundingClientRect();
        const name = one.innerText.trim();
        const { visibility, color, fontSize } = getComputedStyle(one);
        const isReadable =
          visibility === 'visible' && height > 0 && parseFloat(fontSize) >= 12 && color !== '';
        if (!name || !isReadable) found.push(`no visible name: ${one.outerHTML.slice(0, 200)}`);
        if (left < 0 || right > width) found.push(`outside the screen: ${name.slice(0, 40)}`);
        // Text that is wider than its button is cut off or covers something else.
        if (one.scrollWidth > one.clientWidth + 1 && one.clientWidth > 0) {
          found.push(`the name does not fit: ${name.slice(0, 40)}`);
        }
      }
      return found;
    });
    expect(problems, where).toEqual([]);
  };
  const seedLists = async () => {
    await putDetails({
      ...{ name: wide(100), address: wide(500), phone: '5'.repeat(50) },
      email: longAddress('b'),
    });
    for (let index = 0; index < 3; index++) {
      await putCustomer(longAddress('xyz'[index]!), wide(100), wide(100), index);
    }
    await put(`groups/${'c'.repeat(32)}`, { name: wide(60) });
    await putTemplate(wide(100), wide(200));
    await connectAccount(0, LONG_ACCOUNT);
    await connectAccount(0, longAddress('t'));
    await put(`allowedUsers/${LONG_OWNER}`, {});
  };
  /** The screens of the menu, with something that shows that each has loaded. */
  const openScreens = async (page: Page, size: string) => {
    const screens = [
      ['Customers', main(page).getByRole('list', { name: 'Customers' }).getByRole('link')],
      ['Groups', main(page).getByRole('list', { name: 'Groups' }).getByRole('link')],
      ['Templates', main(page).getByRole('list', { name: 'Templates' }).getByRole('link')],
      ['Campaigns', main(page).getByRole('list', { name: 'Campaigns' }).getByRole('link')],
      ['Settings', main(page).getByRole('list', { name: 'Connected Gmail accounts' })],
    ] as const;
    for (const [name, content] of screens) {
      await menu(page, name).click();
      await expect(heading(page)).toHaveText(name);
      await expect(content.first()).toContainText(/W{60}|s{64}/);
      if (name === 'Settings') {
        await expect(page.getByRole('button', { name: 'Save limit', exact: true })).toBeVisible();
        await expect(page.getByRole('region', { name: 'Footer preview' })).toContainText(wide(100));
      }
      await expectFits(page, `${name}, ${size}`);
    }
  };

  for (const [size, viewport, fontSize] of [
    ['a normal phone', { width: 390, height: 800 }, '100%'],
    ['a narrow phone', { width: 320, height: 640 }, '100%'],
    ['a narrow phone with text of 200%', { width: 320, height: 640 }, '200%'],
  ] as const) {
    test(`no screen scrolls sideways, and every button has a name, on ${size}`, async ({
      page,
    }) => {
      test.setTimeout(90_000);
      await page.setViewportSize(viewport);
      await seedLists();
      const draft = {
        ...{ name: wide(100), status: 'draft', templateId: TEMPLATE, createdBy: OWNER },
        createdAt: new Date(),
        audience: {
          ...{ everyone: true, groupIds: [], customerIds: [], linkCodes: [] },
          excludedGroupIds: [],
        },
      };
      await put(`campaigns/${'d'.repeat(32)}`, draft);
      await signIn(page, LONG_OWNER);
      await page.addStyleTag({ content: `html { font-size: ${fontSize} }` });

      // Home: the steps without an account, with a silent one, and with a missing one.
      const openHome = async () => {
        await menu(page, 'Groups').click();
        await expect(heading(page)).toHaveText('Groups');
        await menu(page, 'Home').click();
      };
      await openHome();
      await expect(steps(page).nth(3)).toContainText('date and time on this device');
      await expectFits(page, `Home, no account, ${size}`);
      await chooseAccount('nobody@example.com');
      await openHome();
      await expect(steps(page).nth(3)).toContainText('is not connected');
      await expectFits(page, `Home, missing account, ${size}`);
      await chooseAccount(LONG_ACCOUNT);
      await connectAccount(90 * MINUTE, LONG_ACCOUNT);
      await openHome();
      await expect(steps(page).nth(3)).toContainText('is not responding');
      await expectFits(page, `Home, silent account, ${size}`);
      await connectAccount(0, LONG_ACCOUNT);

      await openScreens(page, size);

      // Home: the last campaign, and then as many running ones as it shows.
      const big = { total: 999_999, sent: 111_111, failed: 111_111, uncertain: 1, skipped: 9 };
      await putCampaign(MAY, wide(100), big, { status: 'finished' });
      await openHome();
      await expect(last(page)).toContainText(wide(100));
      await expectFits(page, `Home, last campaign, ${size}`);
      await putCampaign(MAY, wide(100), big);
      await putCampaign(JUNE, wide(100), big, { problem: 'damaged-pictures' });
      await openHome();
      await expect(current(page)).toHaveCount(2);
      await expect(main(page)).toContainText('Expected finish');
      await expectFits(page, `Home, two campaigns, ${size}`);
      for (let id = 1; id <= 6; id++) await putCampaign(`${id}`.repeat(32), wide(100), big);
      await chooseAccount('nobody@example.com');
      await openHome();
      await expect(current(page)).toHaveCount(7);
      await expect(main(page)).toContainText('There can be more campaigns.');
      await expectFits(page, `Home, many campaigns, ${size}`);
      await menu(page, 'Campaigns').click();
      await expect(page.getByRole('list', { name: 'Campaigns' }).getByRole('link')).toHaveCount(9);
      await expectFits(page, `Campaigns, all statuses, ${size}`);
    });
  }
});

test.describe('EC-037: AC-7 only a keyboard', () => {
  /** What is wrong with the focus now, or an empty text. */
  const focusProblem = (page: Page) =>
    page.evaluate(() => {
      const focused = document.activeElement;
      if (!focused || focused === document.body || focused === document.documentElement) {
        return 'the focus is lost';
      }
      const name = focused.outerHTML.slice(0, 120);
      const { left, right, top, bottom, width, height } = focused.getBoundingClientRect();
      if (width === 0 || height === 0) return `not visible: ${name}`;
      const isOnScreen =
        bottom > 0 && right > 0 && top < window.innerHeight && left < window.innerWidth;
      if (!isOnScreen) return `outside the screen: ${name}`;
      const { outlineStyle, outlineWidth, outlineColor, visibility, opacity } =
        getComputedStyle(focused);
      if (visibility !== 'visible' || Number(opacity) < 0.5) return `not visible: ${name}`;
      const isMarked =
        focused.matches(':focus-visible') &&
        outlineStyle !== 'none' &&
        parseFloat(outlineWidth) >= 2 &&
        outlineColor !== 'rgba(0, 0, 0, 0)' &&
        outlineColor !== getComputedStyle(document.body).backgroundColor;
      if (!isMarked) return `no focus mark: ${name}`;
      const x = (left + right) / 2;
      const y = (top + bottom) / 2;
      const onTop = document.elementFromPoint(x, y);
      const isCovered = onTop && !focused.contains(onTop) && !onTop.contains(focused);
      return isCovered ? `covered: ${name}` : '';
    });
  const expectFocus = async (page: Page, after: string) => {
    await expect.poll(() => focusProblem(page), { message: after, timeout: 5000 }).toBe('');
  };
  const press = async (page: Page, key: string) => {
    await page.keyboard.press(key);
    await expectFocus(page, `after ${key}`);
  };
  /** Presses Tab until this has the focus. It fails when Tab never reaches it. */
  const tabTo = async (page: Page, role: 'link' | 'button' | 'textbox' | 'radio', name: string) => {
    await tabToElement(page, page.getByRole(role, { name, exact: true }), name);
  };
  const tabToElement = async (page: Page, target: ReturnType<Page['locator']>, name: string) => {
    await expect(target, name).toHaveCount(1);
    for (let count = 0; count < 60; count++) {
      if (await target.evaluate((one) => one === document.activeElement)) return;
      // Behind the last element, the focus goes to the browser's own buttons and then starts again.
      await page.keyboard.press('Tab');
      if (await page.evaluate(() => document.activeElement === document.body)) {
        await page.keyboard.press('Tab');
      }
      await expectFocus(page, `on the way to ${name}`);
    }
    throw new Error(`The Tab key does not reach ${name}.`);
  };
  const type = async (page: Page, name: string, text: string) => {
    await tabTo(page, 'textbox', name);
    await page.keyboard.type(text);
    await expectFocus(page, `after typing in ${name}`);
  };
  const goHome = async (page: Page) => {
    await tabTo(page, 'link', 'Home');
    await press(page, 'Enter');
    await expect(heading(page)).toHaveText('Home');
    await expect(steps(page)).toHaveCount(5);
    await expectFocus(page, 'after Home has loaded');
  };
  const openStep = async (page: Page, label: string, screen: string) => {
    await tabTo(page, 'link', label);
    await press(page, 'Enter');
    await expect(heading(page)).toHaveText(screen);
    // The pressed link is gone, so the heading of the new screen has the focus.
    await expect(heading(page)).toBeFocused();
    await expectFocus(page, `after ${screen} has opened`);
  };

  test('the whole way from an empty app to a saved campaign draft', async ({ page }) => {
    test.setTimeout(180_000);
    await connectAccount();
    await signIn(page);
    await expectSteps(page, 'next', 'open', 'open', 'open', 'open');

    await openStep(page, 'Enter business details', 'Settings');
    await expect(page.getByRole('button', { name: 'Save limit', exact: true })).toBeVisible();
    await type(page, 'Business name', 'Example Shop');
    await type(page, 'Mailing address', '1 Main Street');
    await type(page, 'Contact phone number', '555 0100');
    await tabTo(page, 'button', 'Save');
    await press(page, 'Enter');
    await expect(main(page)).toContainText('The business details were saved.');
    await expectFocus(page, 'after saving the details');
    await goHome(page);
    await expectSteps(page, 'done', 'next', 'open', 'open', 'open');

    await openStep(page, 'Add customers', 'Customers');
    await expect(main(page)).toContainText('There are no customers yet.');
    await type(page, 'First name (optional)', 'Ana');
    await type(page, 'Email address', 'ana@example.com');
    await press(page, 'Enter');
    await expect(main(page)).toContainText('Ana was added.');
    await expectFocus(page, 'after adding a customer');
    await goHome(page);
    await expectSteps(page, 'done', 'done', 'next', 'open', 'open');

    await openStep(page, 'Create a template', 'Templates');
    await tabTo(page, 'link', 'New template');
    await press(page, 'Enter');
    await expect(heading(page)).toBeFocused();
    await type(page, 'Template name', 'Spring news');
    await type(page, 'Subject', 'Hello');
    await type(page, 'Text', 'We have news.');
    await tabTo(page, 'button', 'Save');
    await press(page, 'Enter');
    await expect(heading(page)).toHaveText('Templates');
    await expect(main(page)).toContainText('Spring news');
    await expectFocus(page, 'after saving the template');
    await goHome(page);
    await expectSteps(page, 'done', 'done', 'done', 'next', 'open');

    await openStep(page, 'Choose the sending account', 'Settings');
    await tabTo(page, 'button', `Choose ${ACCOUNT}`);
    await press(page, 'Enter');
    await expect(page.getByRole('dialog')).toBeVisible();
    await expectFocus(page, 'after the question opened');
    await tabTo(page, 'button', 'Send from this account');
    await press(page, 'Enter');
    await expect(main(page)).toContainText(`Your emails now come from ${ACCOUNT}.`);
    await expectFocus(page, 'after choosing the account');
    await goHome(page);
    await expectSteps(page, 'done', 'done', 'done', 'done', 'next');

    await openStep(page, 'Send a campaign', 'Campaigns');
    await tabTo(page, 'link', 'New campaign');
    await press(page, 'Enter');
    await expect(heading(page)).toHaveText('New campaign');
    await expect(heading(page)).toBeFocused();
    await type(page, 'Campaign name', 'May sale');
    const template = page.getByRole('combobox', { name: 'Template', exact: true });
    await tabToElement(page, template, 'Template');
    await press(page, 'S');
    await expect(template).toHaveValue(/^[0-9a-f]{32}$/);
    await tabTo(page, 'radio', 'Everyone');
    await press(page, 'Space');
    await expect(page.getByRole('radio', { name: 'Everyone', exact: true })).toBeChecked();
    await tabTo(page, 'button', 'Count recipients');
    await press(page, 'Enter');
    await expect(main(page)).toContainText('1 recipient');
    await expectFocus(page, 'after counting');
    await tabTo(page, 'button', 'Save');
    await press(page, 'Enter');
    await expect(heading(page)).toHaveText('Campaigns');
    const saved = page.getByRole('list', { name: 'Campaigns' }).getByRole('listitem');
    await expect(saved).toHaveCount(1);
    await expect(saved).toContainText('May sale');
    await expect(saved).toContainText('Draft');
    await expectFocus(page, 'after saving the draft');
    await tabToElement(page, saved.getByRole('link'), 'the saved draft');
    await press(page, 'Enter');
    await expect(heading(page)).toHaveText('Edit campaign');
    await expect(page.getByLabel('Campaign name')).toHaveValue('May sale');
    await expectFocus(page, 'after the draft has opened');
  });

  test('selecting customers by hand, also after the last page of the list', async ({ page }) => {
    test.setTimeout(180_000);
    await putTemplate();
    const all = Array.from({ length: 51 }, (_, index) => index);
    await Promise.all(all.map((index) => putCustomer(`c${index}@example.com`, 'Ana', '', index)));
    await signIn(page);
    await openStep(page, 'Send a campaign', 'Campaigns');
    await tabTo(page, 'link', 'New campaign');
    await press(page, 'Enter');
    await expect(heading(page)).toHaveText('New campaign');
    await tabTo(page, 'radio', 'Everyone');
    await press(page, 'ArrowDown');
    await press(page, 'ArrowDown');
    await expect(
      page.getByRole('radio', { name: 'Selected customers', exact: true }),
    ).toBeChecked();
    const customers = page.getByRole('list', { name: 'Customers' }).getByRole('listitem');
    await expect(customers).toHaveCount(50);
    const more = page.getByRole('button', { name: 'Show more', exact: true });
    await more.focus();
    await press(page, 'Enter');
    await expect(customers).toHaveCount(51);
    await expect(more).toHaveCount(0);
    await expect(customers.last()).toBeFocused();
    await expectFocus(page, 'after the last page');
    await press(page, 'Tab');
    await press(page, 'Space');
    await expect(customers.last().getByRole('checkbox')).toBeChecked();
    await tabTo(page, 'button', 'Save');
    await press(page, 'Enter');
    await expect(page.getByRole('list', { name: 'Campaigns' })).toContainText('Untitled campaign');
    await expectFocus(page, 'after saving the draft');
  });

  test('the Try again button of Home keeps a visible focus', async ({ page, outsideRequests }) => {
    test.setTimeout(240_000);
    await signIn(page);
    await expect(steps(page)).toHaveCount(5);
    await tabTo(page, 'link', 'Groups');
    await press(page, 'Enter');
    await expect(main(page)).toContainText('There are no groups yet');
    await page.route(`${DATABASE}/**`, (route) => route.abort('internetdisconnected'));
    await tabTo(page, 'link', 'Home');
    await press(page, 'Enter');
    await expect(alert(page)).toBeVisible(LONG);
    await page.unroute(`${DATABASE}/**`);
    await tabTo(page, 'button', 'Try again');
    expectOnlyConnectionCheck(outsideRequests);
    await press(page, 'Enter');
    expectOnlyConnectionCheck(outsideRequests);
  });

  test('removing deleted groups from a draft keeps a visible focus', async ({ page }) => {
    await putCustomer('ana@example.com', 'Ana');
    await putTemplate();
    await put(`campaigns/${MAY}`, {
      ...{ name: 'May sale', status: 'draft', templateId: TEMPLATE, createdBy: OWNER },
      createdAt: new Date(),
      audience: {
        ...{ everyone: true, groupIds: [], customerIds: [], linkCodes: [] },
        excludedGroupIds: ['f'.repeat(32)],
      },
    });
    await signIn(page);
    await openStep(page, 'Send a campaign', 'Campaigns');
    await tabToElement(
      page,
      page.getByRole('list', { name: 'Campaigns' }).getByRole('link'),
      'the draft',
    );
    await press(page, 'Enter');
    await tabTo(page, 'button', 'Remove deleted groups');
    await page.keyboard.press('Enter');
    await expect(main(page)).not.toContainText('was deleted');
    await expectFocus(page, 'after removing the deleted groups');
  });
});
