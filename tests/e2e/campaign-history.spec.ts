import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { loadWorker } from '../../harness/lib/worker-simulator.ts';
import { toRestFields, type RestFields } from '../../src/adapters/apps-script/firestore-values.ts';
import { FakeAppsScript } from '../../src/adapters/fakes/fake-apps-script.ts';
import type { Fields } from '../../src/modules/sending/job-database.ts';
import { EMULATOR_TOKEN, fetchFromEmulator } from '../rules/apps-script-emulator.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { draw } from './support/photos.ts';
import { expectOnlyConnectionCheck } from './support/slow.ts';
import { expect, test } from './support/test.ts';

const DATABASE = `http://${FIRESTORE.host}:${FIRESTORE.port}`;
const DOCUMENTS = `${DATABASE}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const ADMIN = { Authorization: 'Bearer owner' };
const ID = 'a'.repeat(32);
const TEMPLATE = 'e'.repeat(32);
const SHOP = 'shop@example.com';
const ANA = 'ana@example.com';
/** Confirmed a campaign, and is not in the list of people with access. */
const FORMER = 'former@example.com';
const LINK_CODE = 'd'.repeat(32);
const HISTORY = '/#/campaigns/history';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const LONG = { timeout: 90_000 };

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const numbered = (number: number) => `${number}`.padStart(32, '0');
/** Writes a whole entry, past the security rules. */
const put = async (path: string, fields: Fields, others: RestFields = {}) => {
  const response = await fetch(`${DOCUMENTS}/${path}`, {
    method: 'PATCH',
    headers: { ...ADMIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { ...toRestFields(fields), ...others } }),
  });
  expect(response.status).toBe(200);
};
const remove = async (path: string) => {
  const response = await fetch(`${DOCUMENTS}/${path}`, { method: 'DELETE', headers: ADMIN });
  expect(response.status).toBe(200);
};
/** Reads the database itself. */
const storedTime = async (name: string) => {
  const response = await fetch(`${DOCUMENTS}/campaigns/${ID}`, { headers: ADMIN });
  expect(response.status).toBe(200);
  const { fields } = (await response.json()) as {
    fields: Record<string, { timestampValue?: string } | undefined>;
  };
  return Date.parse(fields[name]?.timestampValue ?? '');
};

const template = (change: Fields = {}): Fields => ({
  ...{ name: 'News', subject: 'Hello', heading: '', text: 'We have news.' },
  ...{ buttonLabel: '', buttonUrl: '', updatedAt: new Date() },
  fallbacks: { firstName: 'there', lastName: '', fullName: 'there' },
  ...change,
});
const DETAILS = { name: 'Sunny Shop', address: '1 Main Street', email: SHOP, phone: '' };
const CONFIRMED = Date.now() - 3 * DAY;

/** A finished campaign with 10 sent emails, unless `counts` and `change` say something else. */
const putCampaign = (counts: Fields = {}, change: Fields = {}, id = ID) =>
  put(`campaigns/${id}`, {
    ...{ name: 'May sale', status: 'finished', attemptId: 'c'.repeat(32) },
    ...{ createdBy: 'owner@example.com', createdAt: new Date(CONFIRMED - DAY) },
    ...{ confirmedBy: 'owner@example.com', confirmedAt: new Date(CONFIRMED) },
    finishedAt: new Date(CONFIRMED + DAY),
    ...{ template: template(), details: DETAILS, pictureCount: 0 },
    counts: { total: 10, sent: 10, failed: 0, uncertain: 0, skipped: 0, ...counts },
    ...change,
  });
const putDraft = (id: string, name: string) =>
  put(`campaigns/${id}`, {
    ...{ name, status: 'draft', templateId: TEMPLATE, createdBy: 'owner@example.com' },
    createdAt: new Date(),
    audience: {
      ...{ everyone: true, groupIds: [], customerIds: [], linkCodes: [], excludedGroupIds: [] },
    },
  });
const putMany = (count: number) =>
  Promise.all(
    Array.from({ length: count }, (_, index) =>
      putCampaign(
        {},
        { name: `Sale ${index + 1}`, confirmedAt: new Date(CONFIRMED + index * MINUTE) },
        numbered(index + 1),
      ),
    ),
  );
const connectAccount = async () => {
  await put(`senders/${sha256(SHOP)}`, { email: SHOP, lastRunAt: new Date(), emailsLeft: 100 });
  await put('settings/sender', { senderId: sha256(SHOP) });
};

/** Builds the job now. An old file is removed first, so a failed build cannot go unnoticed. */
const buildJob = () => {
  const built = 'dist/worker/Code.js';
  rmSync(built, { force: true });
  execFileSync(process.execPath, ['harness/bin/build-worker.ts']);
  const apps = new FakeAppsScript();
  apps.token = EMULATOR_TOKEN;
  apps.ownAddress = SHOP;
  apps.properties = { ...apps.properties, PROJECT_ID };
  apps.UrlFetchApp.fetch = fetchFromEmulator;
  const { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp } = apps;
  const { Session, Utilities } = apps;
  const services = { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp };
  const { runQueue } = loadWorker(readFileSync(built, 'utf8'), { ...services, Session, Utilities });
  return { apps, runQueue };
};

const main = (page: Page) => page.getByRole('main');
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const list = (page: Page) => page.getByRole('list', { name: 'Campaign history', exact: true });
const rows = (page: Page) => list(page).getByRole('listitem');
/** The lines of one campaign: name, status, numbers, confirmed, finish date. */
const lines = (page: Page, index = 0) => rows(page).nth(index).locator('a > div');
const names = (page: Page) => rows(page).locator('a > div:first-child');
const facts = (page: Page) => page.locator('dl[aria-label="Campaign"] dd');
const email = (page: Page) => page.getByRole('region', { name: 'Email of this campaign' });
const mail = (page: Page) => page.frameLocator('iframe[title="Email preview"]');
const signIn = async (page: Page, address: string) => {
  await page.goto(address);
  await page.getByLabel('Email address').fill('owner@example.com');
  await button(page, 'Sign in for testing').click();
  await expect(page.getByRole('navigation')).toBeVisible();
};
/** As the browser writes it. */
const timeText = (page: Page, time: number) =>
  page.evaluate(
    (value) => new Date(value).toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'short' }),
    time,
  );
const expectNoSidewaysScroll = async (page: Page) => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
};
const saleNames = (from: number, to: number) =>
  Array.from({ length: from - to + 1 }, (_, index) => `Sale ${from - index}`);

test('EC-033: AC-1 after the built job sent the last email, the history shows both dates, who confirmed it and how many were sent', async ({
  page,
}) => {
  await connectAccount();
  const running = { status: 'running', confirmedBy: FORMER, finishedAt: null };
  await putCampaign({ total: 2, sent: 1 }, running);
  // An email was sent before, so the job does not send without this list.
  await put('worker/state', { sentAt: [] });
  const ana = { email: ANA, firstName: 'Ana', lastName: 'Example', linkCode: LINK_CODE };
  await put(`campaigns/${ID}/recipients/ana`, { ...ana, status: 'waiting', attempts: 0 });
  await put('customers/ana', { linkCode: LINK_CODE });

  await signIn(page, '/#/campaigns');
  await page.getByRole('link', { name: 'Campaign history', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Campaign history');
  const confirmed = `Confirmed: ${await timeText(page, CONFIRMED)} by ${FORMER}`;
  await expect(lines(page)).toHaveText([
    ...['May sale', 'Sending', '1 sent of 2, 1 remaining', confirmed],
    'Finish date: Not finished yet',
  ]);

  const before = Date.now();
  expect(buildJob().runQueue()).toEqual({ sent: 1 });
  const finished = await storedTime('finishedAt');
  expect(finished).toBeGreaterThanOrEqual(before);
  expect(finished).toBeLessThanOrEqual(Date.now());
  await page.reload();
  const finishDate = await timeText(page, finished);
  await expect(lines(page)).toHaveText([
    ...['May sale', 'Finished', '2 sent of 2', confirmed],
    `Finish date: ${finishDate}`,
  ]);
  await expectNoSidewaysScroll(page);

  await rows(page).getByRole('link').click();
  await expect(facts(page).first()).toHaveText('Finished');
  await expect(facts(page).last()).toHaveText(finishDate);
  await expect(main(page)).toContainText(`by ${FORMER}`);
  await page.goBack();
  await expect(rows(page)).toHaveCount(1);
});

test('EC-033: AC-2 a campaign that was cancelled after 4 emails shows "Cancelled" and "4 sent"', async ({
  page,
}) => {
  await putCampaign({ sent: 4 }, { status: 'running', finishedAt: null });
  await signIn(page, `/#/campaigns/${ID}`);
  await button(page, 'Cancel').click();
  await button(page, 'Cancel campaign').click();
  await expect(facts(page).first()).toHaveText('Cancelled');
  await page.goto(HISTORY);
  await expect(lines(page, 0)).toHaveText([
    ...['May sale', 'Cancelled', '4 sent of 10, 6 cancelled', /^Confirmed: /],
    'Finish date: None, because the campaign was cancelled',
  ]);
});

for (const happens of ['changed', 'deleted'] as const) {
  test(`EC-033: AC-3 shows the email as Gmail got it, after its template was ${happens}`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await connectAccount();
    const words = `Hi {{firstName}}, <img src=x onerror="top.document.title='hacked'"> <script>top.document.title='hacked'</script>`;
    await put(
      `templates/${TEMPLATE}`,
      template({
        ...{ subject: 'News for {{firstName}}', heading: '<b>Roses</b>', text: words },
        ...{ buttonLabel: 'Shop now', buttonUrl: 'https://example.com/sale' },
      }),
    );
    await page.goto('/');
    const alts = ['A rose', `"><script>top.document.title='hacked'</script>`];
    const pictures = [await draw(page, 'jpeg', 100, 50), await draw(page, 'jpeg', 60, 60)];
    for (const [index, picture] of pictures.entries()) {
      await put(
        `templates/${TEMPLATE}/pictures/${index + 1}`,
        {
          ...{ type: 'image/jpeg', alt: alts[index]!, position: index === 0 ? 'above' : 'below' },
          ...{ width: index === 0 ? 100 : 60, height: index === 0 ? 50 : 60 },
        },
        { data: { bytesValue: picture.toString('base64') } },
      );
    }
    await put('settings/business', DETAILS);
    // The same name as the example customer on the screen.
    await put(`customers/${sha256(ANA)}`, {
      ...{ email: ANA, firstName: 'Ana', lastName: 'Example', linkCode: LINK_CODE },
      ...{ firstNameLower: 'ana', lastNameLower: 'example', createdAt: new Date() },
    });
    await putDraft(ID, 'May sale');
    await signIn(page, `/#/campaigns/${ID}/review`);
    await expect(button(page, 'Confirm and send')).toHaveAttribute('aria-disabled', 'false');
    await button(page, 'Confirm and send').click();
    await expect(facts(page).first()).toHaveText('Sending');
    const { apps, runQueue } = buildJob();
    expect(runQueue()).toEqual({ sent: 1 });
    await expect(facts(page).first()).toHaveText('Finished');

    if (happens === 'changed') {
      await put(`templates/${TEMPLATE}`, template({ subject: 'Other', text: 'Other words' }));
    } else {
      await remove(`templates/${TEMPLATE}`);
    }
    await remove(`templates/${TEMPLATE}/pictures/1`);
    await remove(`templates/${TEMPLATE}/pictures/2`);
    await put('settings/business', { ...DETAILS, name: 'Other Shop', address: 'Other Street' });

    await page.goto(HISTORY);
    await page.reload();
    await rows(page).getByRole('link').click();
    await expect(email(page).getByRole('definition')).toHaveText(['Sunny Shop', 'News for Ana']);
    const images = mail(page).getByRole('img');
    await expect(images).toHaveCount(2);
    for (const [index, picture] of pictures.entries()) {
      await expect(images.nth(index)).toHaveAttribute('alt', alts[index]!);
      await expect(images.nth(index)).toBeVisible();
      const source = await images.nth(index).getAttribute('src');
      expect(source).toBe(`data:image/jpeg;base64,${picture.toString('base64')}`);
      await expect
        .poll(() => images.nth(index).evaluate((one: HTMLImageElement) => one.naturalWidth))
        .toBe(index === 0 ? 100 : 60);
    }

    // Apart from the pictures' addresses and the links, it is exactly what Gmail got.
    const [sent] = apps.emails;
    expect(sent!.subject).toBe('News for Ana');
    const plain = (html: string) =>
      html
        .replace(/<style>a\{.*<\/style>\n/, '')
        .replace(/<a (href="[^"]*"|role="link" aria-disabled="true")/g, '<a')
        .replace(/src="(cid:|data:)[^"]*"/g, 'src=""');
    const shown = await page.locator('iframe[title="Email preview"]').getAttribute('srcdoc');
    expect(plain(shown!)).toBe(plain(sent!.htmlBody));
    expect(shown).toContain('1 Main Street');

    // Typed HTML is only text, and nothing runs or opens.
    await expect(mail(page).getByRole('heading')).toHaveText('<b>Roses</b>');
    await expect(mail(page).locator('script, [onerror], [href]')).toHaveCount(0);
    for (const link of await mail(page).locator('a').all()) await link.click({ force: true });
    await page.waitForTimeout(300);
    expect(await page.title()).not.toContain('hacked');
    expect(new URL(page.url()).hash).toBe(`#/campaigns/${ID}`);
    expect(page.context().pages()).toHaveLength(1);
    await expect(main(page)).not.toContainText('A part of the saved email is missing');
    await expectNoSidewaysScroll(page);
  });
}

test('EC-033: AC-4 the newest confirmed campaign is first, and drafts are not in the history', async ({
  page,
}) => {
  // The order of the IDs and of creating them is different, so neither can be used by mistake.
  const at = (days: number) => ({
    confirmedAt: new Date(CONFIRMED - days * DAY),
    createdAt: new Date(CONFIRMED - (100 - days) * DAY),
  });
  await putCampaign({}, { name: 'May sale', ...at(20) }, numbered(3));
  await putCampaign({}, { name: 'June sale', ...at(1) }, numbered(1));
  await putCampaign({}, { name: 'May sale', ...at(10) }, numbered(2));
  await putDraft(numbered(4), 'A draft');
  await put(`campaigns/${numbered(5)}`, {
    ...{ name: 'Being saved', status: 'preparing', attemptId: 'c'.repeat(32) },
    ...{ createdAt: new Date(), progressAt: new Date() },
  });
  await signIn(page, HISTORY);
  await expect(names(page)).toHaveText(['June sale', 'May sale', 'May sale']);
  const dates = await Promise.all(
    [1, 10, 20].map((days) => timeText(page, CONFIRMED - days * DAY)),
  );
  for (const [index, date] of dates.entries()) {
    await expect(lines(page, index).nth(3)).toContainText(date);
  }
  await expect(main(page)).not.toContainText(/A draft|Being saved/);
  // Two campaigns with the same name open their own pages.
  await rows(page).nth(2).getByRole('link').click();
  await expect.poll(() => new URL(page.url()).hash).toBe(`#/campaigns/${numbered(3)}`);
});

test('EC-033: AC-6 without sent campaigns, it says so and links to "New campaign"', async ({
  page,
}) => {
  await putDraft(ID, 'A draft');
  await signIn(page, HISTORY);
  await expect(main(page)).toContainText('No campaigns have been sent yet.');
  await expect(list(page)).toHaveCount(0);
  await expect(button(page, 'Show more')).toHaveCount(0);
  await expectNoSidewaysScroll(page);
  await main(page).getByRole('link', { name: 'New campaign', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('New campaign');
});

test('EC-033: AC-5 "Show more" works with the keyboard, also when a campaign is confirmed meanwhile', async ({
  page,
}) => {
  await putMany(45);
  await signIn(page, HISTORY);
  await expect(names(page)).toHaveText(saleNames(45, 26));
  await putCampaign({}, { name: 'Brand new', confirmedAt: new Date() }, numbered(99));
  // The Tab key goes from each campaign to the next, and then to the button.
  await rows(page).first().getByRole('link').focus();
  for (let index = 1; index < 20; index++) {
    await page.keyboard.press('Tab');
    await expect(rows(page).nth(index).getByRole('link')).toBeFocused();
  }
  await page.keyboard.press('Tab');
  await expect(button(page, 'Show more')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(names(page)).toHaveText(saleNames(45, 6));
  await expect(button(page, 'Show more')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(names(page)).toHaveText(saleNames(45, 1));
  await expect(button(page, 'Show more')).toHaveCount(0);
  // The button is gone, so the keyboard continues at the first new campaign.
  await expect(rows(page).nth(40)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(rows(page).nth(40).getByRole('link')).toBeFocused();
  await page.reload();
  await expect(names(page).first()).toHaveText('Brand new');
});

test('EC-033: problems, old campaigns and damaged entries never look like a full success', async ({
  page,
}) => {
  const at = (minutes: number) => ({ confirmedAt: new Date(CONFIRMED - minutes * MINUTE) });
  await putCampaign({ sent: 7, failed: 1, uncertain: 2 }, at(1), numbered(1));
  // It finished before the finish date was saved.
  await putCampaign({ sent: 9, skipped: 1 }, { finishedAt: null, ...at(2) }, numbered(2));
  await putCampaign({ total: 0 }, { confirmedBy: 5, ...at(3) }, numbered(3));
  await put(`campaigns/${numbered(4)}`, { status: 'made-up', ...at(4) });
  await signIn(page, HISTORY);
  await expect(rows(page)).toHaveCount(3);
  await expect(lines(page, 0).nth(2)).toHaveText('7 sent of 10, 1 failed, 2 uncertain');
  await expect(lines(page, 1).nth(2)).toHaveText('9 sent of 10, 1 skipped');
  await expect(lines(page, 1).nth(4)).toHaveText('Finish date: Unknown, because it was not saved');
  await expect(lines(page, 2).nth(2)).toHaveText('The saved numbers of this campaign are damaged');
  await expect(lines(page, 2).nth(3)).toContainText('by an unknown address');
  await expect(main(page)).toContainText('because their saved entries are damaged: 1');
});

test('EC-033: long names and addresses fit a phone of 320 pixels with text of 200%', async ({
  page,
}) => {
  const long = { name: 'n'.repeat(100), confirmedBy: `${'o'.repeat(64)}@${'e'.repeat(60)}.com` };
  await putCampaign({ total: 1400, sent: 1200, failed: 100, uncertain: 100 }, long);
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page, HISTORY);
  await expect(lines(page).nth(2)).toHaveText('1,200 sent of 1,400, 100 failed, 100 uncertain');
  await expectNoSidewaysScroll(page);
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  await expectNoSidewaysScroll(page);
  expect((await rows(page).getByRole('link').boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await rows(page).getByRole('link').click();
  await expect(email(page)).toBeVisible();
  await expectNoSidewaysScroll(page);
});

test('EC-033: a failed read claims nothing and keeps the list, and she can try again', async ({
  page,
  outsideRequests,
}) => {
  test.setTimeout(300_000);
  await putMany(21);
  await signIn(page, '/#/campaigns');
  const history = page.getByRole('link', { name: 'Campaign history', exact: true });
  await expect(history).toBeVisible();
  const cut = () => page.route(`${DATABASE}/**`, (route) => route.abort('internetdisconnected'));
  const alert = main(page).getByRole('alert');
  /** Firestore can need a moment to notice that the connection is back. */
  const pressUntil = async (name: string, count: number) => {
    await page.unroute(`${DATABASE}/**`);
    await expect(async () => {
      if (await button(page, name).isVisible()) await button(page, name).click();
      await expect(rows(page)).toHaveCount(count, { timeout: 10_000 });
    }).toPass(LONG);
    await expect(alert).toHaveCount(0);
  };

  await cut();
  await history.click();
  await expect(alert).toContainText('Check your internet connection', LONG);
  await expect(main(page)).not.toContainText(/No campaigns|sent/);
  await pressUntil('Try again', 20);

  await cut();
  await button(page, 'Show more').click();
  await expect(alert).toContainText('Check your internet connection', LONG);
  await expect(names(page)).toHaveText(saleNames(21, 2));
  await pressUntil('Show more', 21);
  await expect(names(page)).toHaveText(saleNames(21, 1));
  expectOnlyConnectionCheck(outsideRequests);
});
