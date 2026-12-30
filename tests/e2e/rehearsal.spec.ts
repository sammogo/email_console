/**
 * EC-036: the rehearsal of whole campaigns, with the real panel, the local database and the file that
 * will run in the cloud. Only the mailbox and the clock of the job are made up.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { inspect } from 'node:util';
import type { Browser, Page } from '@playwright/test';
import { isLocalHost } from '../../harness/lib/block-internet.ts';
import { loadWorker, runOnTimer } from '../../harness/lib/worker-simulator.ts';
import { FirestoreRest } from '../../src/adapters/apps-script/firestore-rest.ts';
import { toRestFields } from '../../src/adapters/apps-script/firestore-values.ts';
import type { MailOptions } from '../../src/adapters/apps-script/globals.ts';
import { FakeAppsScript } from '../../src/adapters/fakes/fake-apps-script.ts';
import type { Fields } from '../../src/modules/sending/job-database.ts';
import { EMULATOR_TOKEN, fetchFromEmulator } from '../rules/apps-script-emulator.ts';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { CORNERS, draw, look } from './support/photos.ts';
import { expect, test } from './support/test.ts';

const ROOT = `projects/${PROJECT_ID}/databases/(default)/documents`;
const DOCUMENTS = `http://${FIRESTORE.host}:${FIRESTORE.port}/v1/${ROOT}`;
const ADMIN = { Authorization: 'Bearer owner', 'Content-Type': 'application/json' };
const OWNER = 'owner@example.com';
const SHOP = 'shop@example.com';
const OTHER = 'other@example.com';
const TEMPLATE = 'a'.repeat(32);
const MAY = 'b'.repeat(32);
const JUNE = 'c'.repeat(32);
const JULY = 'd'.repeat(32);
const DAY_IN_MINUTES = 24 * 60;

interface Person {
  first: string;
  last: string;
  email: string;
}
const person = (first: string, last: string, address: string): Person => ({
  ...{ first, last, email: `${address}@example.com` },
});
/** Names that are in no path or text of this project, so a search for them finds only customers. */
const PHILIPPA = person('Philippa', 'Quillfeather', 'pq.first');
const ROSALIND = person('Rosalind', 'Winterbourne', 'rw.second');
const ZOE = person('Zoë', 'Núñez-Überall', 'zn.third');
const CLEMENTINE = person('Clementine', 'Oakhollow', 'co.fourth');
const THEODORA = person('Theodora', 'Vandersloot', 'tv.fifth');
const EVERYBODY = [PHILIPPA, ROSALIND, ZOE, CLEMENTINE, THEODORA];

const idOf = (email: string) => createHash('sha256').update(email).digest('hex');
/** Not a part of her ID. */
const codeOf = ({ email }: Person) => idOf(`code of ${email}`).slice(0, 32);
/** Every name and address of a customer in this text. */
const customersIn = (text: string) =>
  EVERYBODY.flatMap(({ first, last, email }) => [first, last, email]).filter((detail) =>
    text.toLowerCase().includes(detail.toLowerCase()),
  );

// ---------------------------------------------------------------------------------------------
// The database, past the security rules

const seed = async (records: Record<string, Fields>) => {
  const writes = Object.entries(records).map(([path, fields]) => ({
    update: { name: `${ROOT}/${path}`, fields: toRestFields(fields) },
  }));
  const body = JSON.stringify({ writes });
  const response = await fetch(`${DOCUMENTS}:commit`, { method: 'POST', headers: ADMIN, body });
  expect(response.status).toBe(200);
};
const askFirestore = async (address: string, change?: { method: string; body: string }) => {
  const response = await fetch(`${DOCUMENTS}${address}`, { ...change, headers: ADMIN });
  expect(response.status).toBe(200);
  return (await response.json()) as {
    collectionIds?: string[];
    documents?: { name: string }[];
    nextPageToken?: string;
  };
};
/** Every record below this one with its path, also in collections that this test does not know. */
const readAllBelow = async (parent = ''): Promise<{ path: string; text: string }[]> => {
  const question = { method: 'POST', body: '{}' };
  const { collectionIds = [] } = await askFirestore(`${parent}:listCollectionIds`, question);
  const all: { path: string; text: string }[] = [];
  for (const id of collectionIds) {
    // With "showMissing", also those that only have records below them.
    const answer = await askFirestore(`${parent}/${id}?pageSize=300&showMissing=true`);
    expect(answer.nextPageToken).toBeUndefined();
    for (const document of answer.documents ?? []) {
      const path = document.name.slice(ROOT.length);
      all.push({ path, text: JSON.stringify(document) }, ...(await readAllBelow(path)));
    }
  }
  return all;
};

const CONTENT = {
  ...{ subject: 'News for {{firstName}}', heading: '', text: 'Hi {{fullName}}, we have news.' },
  ...{ buttonLabel: '', buttonUrl: '' },
  fallbacks: { firstName: 'there', lastName: '', fullName: 'there' },
};
const DETAILS = { name: 'Shop', address: '1 Main Street', email: SHOP, phone: '' };
/** Everything that the owner has before her first campaign, for these customers. */
const seedShop = (people: Person[]) =>
  seed({
    'settings/business': DETAILS,
    'settings/sender': { senderId: idOf(SHOP) },
    [`senders/${idOf(SHOP)}`]: { email: SHOP, lastRunAt: new Date(), emailsLeft: 100 },
    [`templates/${TEMPLATE}`]: { ...CONTENT, name: 'News', updatedAt: new Date() },
    ...Object.fromEntries(
      people.flatMap((one): [string, Fields][] => {
        const { first: firstName, last: lastName, email } = one;
        const linkCode = codeOf(one);
        const search = {
          ...{ firstNameLower: firstName.toLowerCase(), lastNameLower: lastName.toLowerCase() },
          createdAt: new Date(),
        };
        return [
          [`customers/${idOf(email)}`, { email, firstName, lastName, linkCode, ...search }],
          [`unsubscribeLinks/${linkCode}`, { customerIds: [idOf(email)] }],
        ];
      }),
    ),
  });
/** A draft for everyone. */
const seedDraft = (id: string, name: string) =>
  seed({
    [`campaigns/${id}`]: {
      ...{ name, status: 'draft', templateId: TEMPLATE, createdBy: OWNER, createdAt: new Date() },
      audience: {
        everyone: true,
        ...{ groupIds: [], customerIds: [], linkCodes: [], excludedGroupIds: [] },
      },
    },
  });

// ---------------------------------------------------------------------------------------------
// The cloud job

const BUILT = 'dist/worker/Code.js';
let code = '';
/** Builds the job now. An old file is removed first, so a failed build cannot go unnoticed. */
test.beforeAll(() => {
  rmSync(BUILT, { force: true });
  execFileSync(process.execPath, ['harness/bin/build-worker.ts']);
  code = readFileSync(BUILT, 'utf8');
});

/** What Google's log would hold: what the job writes itself, and every error that ends a run. */
let log: string[] = [];
test.beforeEach(() => {
  log = [];
});
test.afterEach(() => {
  // EC-036 AC-7: in the whole rehearsal, not only in the test that looks for it.
  expect(customersIn(log.join('\n'))).toEqual([]);
});
/** Takes the place of `console` and `Logger`, whichever of their functions is used. */
const logger = new Proxy(
  {},
  {
    get:
      (_, level) =>
      (...values: unknown[]) => {
        log.push(`${String(level)}: ${values.map((value) => inspect(value)).join(' ')}`);
      },
  },
);

/** The time for all copies of the job, because they all run on Google's servers. */
const makeClock = () => {
  let later = 0;
  const now = () => Date.now() + later * 60_000;
  class MovedDate extends Date {
    constructor(value?: number | string) {
      super(value ?? now());
    }
    static override now() {
      return now();
    }
  }
  const advanceMinutes = (minutes: number) => {
    later += minutes;
  };
  return { MovedDate, now, advanceMinutes };
};
type Clock = ReturnType<typeof makeClock>;

/** The copy of the job in one Google account, with its own mailbox. */
const connectJob = (address = SHOP, clock: Clock = makeClock()) => {
  const apps = new FakeAppsScript();
  apps.token = EMULATOR_TOKEN;
  apps.ownAddress = address;
  apps.properties = { ...apps.properties, PROJECT_ID };
  apps.UrlFetchApp.fetch = fetchFromEmulator;
  const { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp } = apps;
  const { Session, Utilities } = apps;
  const services = { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp };
  const { runQueue } = loadWorker(code, {
    ...{ ...services, Session, Utilities, Date: clock.MovedDate },
    ...{ console: logger, Logger: logger },
  });
  /** One run by the timer. */
  const run = () => {
    try {
      return runQueue();
    } catch (error) {
      // With the stack, the cause and every other field.
      log.push(inspect(error, { depth: null }));
      throw error;
    }
  };
  const sentTo = () => apps.emails.map(({ to }) => to).sort();
  return { apps, run, sentTo, ...clock };
};
const addressesOf = (people: Person[]) => people.map(({ email }) => email).sort();

// ---------------------------------------------------------------------------------------------
// The panel

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });
const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const facts = (page: Page) => page.locator('dl[aria-label="Campaign"] dd');
const numbers = (page: Page) =>
  page.getByRole('list', { name: 'Progress', exact: true }).locator(':scope > li');
const signIn = async (page: Page) => {
  await page.goto('/');
  await page.getByLabel('Email address').fill(OWNER);
  await button(page, 'Sign in for testing').click();
  await expect(page.getByRole('navigation')).toBeVisible();
};
/** Presses "Confirm and send" on the review that is open. */
const confirmReview = async (page: Page, waiting: number) => {
  await expect(button(page, 'Confirm and send')).toHaveAttribute('aria-disabled', 'false');
  await button(page, 'Confirm and send').click();
  await expect(facts(page).nth(0)).toHaveText('Sending');
  await expect(facts(page).nth(1)).toHaveText(`${waiting} waiting of ${waiting}`);
};
/** Saves a draft for everyone, and confirms it. */
const confirmCampaign = async (page: Page, id: string, name: string, waiting: number) => {
  await seedDraft(id, name);
  await page.goto(`/#/campaigns/${id}/review`);
  await confirmReview(page, waiting);
};
/** The campaign as the panel shows it when it is opened now. */
const expectCampaign = async (page: Page, id: string, status: string, progress: string[]) => {
  // A changed "#" alone would not load the panel again.
  await page.goto('about:blank');
  await page.goto(`/#/campaigns/${id}`);
  await expect(facts(page).nth(0)).toHaveText(status);
  await expect(numbers(page)).toHaveText(progress);
};
const people = (page: Page, status: string) =>
  page.getByRole('list', { name: `Customers: ${status}` }).getByRole('listitem');

// ---------------------------------------------------------------------------------------------

test('EC-036: AC-1 from a CSV file to the last email, 3 of 5 customers get one email with their name and the picture', async ({
  page,
}) => {
  await seed({ 'settings/business': DETAILS });
  const job = connectJob();
  // This connects the account.
  expect(job.run()).toEqual({ sent: 0 });
  await signIn(page);
  await page.goto('/#/settings');
  await button(page, `Choose ${SHOP}`).click();
  await button(page, 'Send from this account').click();
  await expect(page.getByText(`Your emails now come from ${SHOP}.`)).toBeVisible();

  await page.goto('/#/customers');
  await page.getByRole('link', { name: 'Check a file with customers' }).click();
  const rows = EVERYBODY.map(({ first, last, email }) =>
    [email, first, last, email === CLEMENTINE.email ? 'Unsubscribed' : 'Subscribed'].join(','),
  );
  await page.getByLabel('Customer file (CSV)').setInputFiles({
    ...{ name: 'customers.csv', mimeType: 'text/csv' },
    buffer: Buffer.from(['Email,First name,Last name,Status', ...rows].join('\n')),
  });
  await button(page, 'Import customers').click();
  await expect(page.getByText('Import finished: 5 added, 0 updated, 0 unchanged.')).toBeVisible();
  await page.goto(`/#/customers/${idOf(THEODORA.email)}`);
  await button(page, 'Mark as bounced').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Mark as bounced' }).click();
  await expect(page.getByText(/^Bounced on /)).toBeVisible();

  await page.goto('/#/templates/new');
  await field(page, 'Template name').fill('Spring news');
  await field(page, 'Subject').fill('News for {{firstName}}');
  await field(page, 'Text').fill('Hi {{fullName}}, look at this.');
  await page.getByLabel(/^New picture \(/).setInputFiles({
    ...{ name: 'photo.jpg', mimeType: 'image/jpeg' },
    buffer: await draw(page, 'jpeg', 400, 300),
  });
  await field(page, 'What the new picture shows').fill('Four colors');
  await button(page, 'Add picture').click();
  const pictures = page.getByRole('list', { name: 'Pictures', exact: true }).getByRole('img');
  await expect(pictures).toHaveCount(1);
  await button(page, 'Save').click();
  await expect(heading(page)).toHaveText('Templates');

  await page.goto('/#/campaigns/new');
  await field(page, 'Campaign name').fill('Spring sale');
  await page.getByRole('combobox', { name: 'Template' }).selectOption('Spring news');
  await page.getByRole('radio', { name: 'Everyone', exact: true }).check();
  await button(page, 'Save').click();
  await expect(heading(page)).toHaveText('Campaigns');
  await page.getByRole('list', { name: 'Campaigns' }).getByRole('link').click();
  await button(page, 'Review').click();
  const skipped = page.getByRole('region', { name: 'Skipped customers' });
  await expect(skipped.getByRole('button')).toHaveText(['Unsubscribed: 1', 'Bounced: 1']);
  await confirmReview(page, 3);

  expect(job.run()).toEqual({ sent: 3 });
  // The open page follows the job.
  await expect(facts(page).nth(0)).toHaveText('Finished');
  await expect(facts(page).nth(1)).toHaveText('3 sent of 3');
  expect(job.run()).toEqual({ sent: 0 });

  const receivers = [PHILIPPA, ROSALIND, ZOE];
  expect(job.sentTo()).toEqual(addressesOf(receivers));
  for (const { first, last, email } of receivers) {
    const message = job.apps.emails.find(({ to }) => to === email)!;
    expect(message.subject).toBe(`News for ${first}`);
    expect(message.body).toContain(`Hi ${first} ${last}, look at this.`);
    expect(message.htmlBody).toContain(`Hi ${first} ${last}, look at this.`);
    // Her own name, and nobody else's.
    expect(customersIn(JSON.stringify(message))).toEqual([first, last, email]);
    expect(message.htmlBody.match(/<img [^>]*src="[^"]*"/g)).toHaveLength(1);
    expect(message.htmlBody).toContain('src="cid:picture1"');
    expect(Object.keys(message.inlineImages!)).toEqual(['picture1']);
    const picture = message.inlineImages!['picture1']!;
    expect(picture.getContentType()).toBe('image/jpeg');
    const bytes = Buffer.from(new Uint8Array(picture.getBytes()));
    // It really opens, and shows what she chose.
    expect((await look(page, bytes)).colors).toEqual([...CORNERS]);
  }
});

test('EC-036: AC-2 a limit of 2 sends 2, 2 and 1 emails on 3 days, and the panel then shows "Finished"', async ({
  page,
}) => {
  await seedShop(EVERYBODY);
  await seed({ 'settings/sending': { dailyLimit: 2 } });
  await signIn(page);
  await confirmCampaign(page, MAY, 'May sale', 5);
  // The panel is closed on all days.
  await page.goto('about:blank');

  const job = connectJob();
  const start = job.now();
  const days: number[] = [];
  const send = job.apps.MailApp.sendEmail;
  job.apps.MailApp.sendEmail = (options: MailOptions) => {
    send(options);
    days.push(Math.floor((job.now() - start) / (DAY_IN_MINUTES * 60_000)));
  };
  // The real timer runs every 10 minutes. Each request starts a program here, so 2 runs a day keep
  // this test short. whole-campaign.test.ts plays all runs of a campaign without a database.
  const everyMinutes = 12 * 60;
  const result = runOnTimer(() => void job.run(), job, { everyMinutes, forDays: 3 });
  expect(result).toEqual({ runs: 6, errors: [] });
  expect(days).toEqual([0, 0, 1, 1, 2]);
  expect(job.sentTo()).toEqual(addressesOf(EVERYBODY));

  await expectCampaign(page, MAY, 'Finished', [
    ...['5 sent', '0 failed', '0 uncertain', '0 skipped', '0 remaining'],
  ]);
});

/** Opens a link of an email as the customer does, in a browser that nobody signed in to. */
const unsubscribe = async (browser: Browser, address: string) => {
  const context = await browser.newContext();
  const outside: string[] = [];
  await context.route(
    (url) => url.protocol.startsWith('http') && !isLocalHost(url.hostname),
    async (route) => {
      outside.push(route.request().url());
      await route.abort('blockedbyclient');
    },
  );
  const page = await context.newPage();
  await page.goto(address);
  await button(page, 'Unsubscribe').click();
  await expect(page.getByRole('status')).toContainText('You are unsubscribed.');
  await context.close();
  expect(outside).toEqual([]);
};

test('EC-036: AC-3 the link in an email unsubscribes without a sign-in, and the next campaigns skip her as "Unsubscribed"', async ({
  page,
  browser,
}) => {
  await seedShop([PHILIPPA, ROSALIND]);
  await signIn(page);
  await confirmCampaign(page, MAY, 'May sale', 2);
  const job = connectJob();
  expect(job.run()).toEqual({ sent: 2 });

  const { body, htmlBody } = job.apps.emails.find(({ to }) => to === ROSALIND.email)!;
  const links = /https:\/\/shop\.example\.com\/unsubscribe[^\s"<]*/g;
  const [link, ...others] = body.match(links)!;
  expect(others).toEqual([]);
  expect(htmlBody.match(links)).toEqual([link]);
  const { pathname, hash } = new URL(link);
  await unsubscribe(browser, pathname + hash);

  // The owner is faster than the job, which has not seen the request yet.
  await confirmCampaign(page, JUNE, 'June sale', 2);
  expect(job.run()).toEqual({ sent: 1 });
  await expectCampaign(page, JUNE, 'Finished', [
    ...['1 sent', '0 failed', '0 uncertain', '1 skipped', '0 remaining'],
  ]);
  await page.getByText('1 skipped', { exact: true }).click();
  await expect(people(page, 'skipped')).toHaveCount(1);
  await expect(people(page, 'skipped')).toContainText(ROSALIND.email);
  await expect(people(page, 'skipped')).toContainText('Unsubscribed before this email was sent.');

  // From now on, she is not even a recipient.
  await seedDraft(JULY, 'July sale');
  await page.goto(`/#/campaigns/${JULY}/review`);
  const skipped = page.getByRole('region', { name: 'Skipped customers' });
  await skipped.getByRole('button', { name: 'Unsubscribed: 1', exact: true }).click();
  await expect(skipped.getByRole('listitem')).toHaveCount(1);
  await expect(skipped.getByRole('listitem')).toContainText(ROSALIND.email);
  await confirmReview(page, 1);
  expect(job.run()).toEqual({ sent: 1 });
  expect(job.sentTo()).toEqual([
    ...[PHILIPPA.email, PHILIPPA.email, PHILIPPA.email, ROSALIND.email],
  ]);
});

test('EC-036: AC-4 a crash after an email was sent shows 1 uncertain, and nobody gets a second email', async ({
  page,
}) => {
  await seedShop([PHILIPPA, ROSALIND]);
  await signIn(page);
  await confirmCampaign(page, MAY, 'May sale', 2);
  const job = connectJob();
  const { UrlFetchApp, MailApp } = job.apps;
  const { fetch } = UrlFetchApp;
  const send = MailApp.sendEmail;
  MailApp.sendEmail = (options: MailOptions) => {
    send(options);
    // Google stops the program here, so it cannot save anything any more.
    UrlFetchApp.fetch = () => {
      throw new Error('The program is gone.');
    };
  };
  expect(job.run).toThrow();
  expect(job.sentTo()).toHaveLength(1);
  const [crashed] = [PHILIPPA, ROSALIND].filter(({ email }) => job.sentTo().includes(email));

  Object.assign(UrlFetchApp, { fetch });
  Object.assign(MailApp, { sendEmail: send });
  expect(job.run()).toEqual({ sent: 1 });
  // The next run can come before anybody knows that the first one ended.
  await expectCampaign(page, MAY, 'Sending', [
    ...['1 sent', '0 failed', '0 uncertain', '0 skipped', '1 remaining'],
  ]);
  job.advanceMinutes(11);
  expect(job.run()).toEqual({ sent: 0 });
  await expectCampaign(page, MAY, 'Finished', [
    ...['1 sent', '0 failed', '1 uncertain', '0 skipped', '0 remaining'],
  ]);
  await page.getByText('1 uncertain', { exact: true }).click();
  await expect(people(page, 'uncertain')).toHaveCount(1);
  await expect(people(page, 'uncertain')).toContainText(crashed!.email);

  job.advanceMinutes(DAY_IN_MINUTES);
  expect(job.run()).toEqual({ sent: 0 });
  expect(job.sentTo()).toEqual(addressesOf([PHILIPPA, ROSALIND]));
});

test('EC-036: AC-5 each email comes from the account that was chosen at that moment, and everybody gets one', async ({
  page,
}) => {
  await seedShop(EVERYBODY);
  await seed({ 'settings/sending': { dailyLimit: 2 } });
  const clock = makeClock();
  const [shop, other] = [connectJob(SHOP, clock), connectJob(OTHER, clock)];
  const database = new FirestoreRest(shop.apps, PROJECT_ID);
  const readChoice = () => database.read(['settings/sender'])[0]!;
  /** Which account sent each email, and which one was chosen when Gmail got it. */
  const sent: { from: string; chosen: unknown; to: string }[] = [];
  /** What happens while Gmail has the next email of the other account. */
  let meanwhile = () => {};
  for (const { apps } of [shop, other]) {
    const send = apps.MailApp.sendEmail;
    apps.MailApp.sendEmail = (options: MailOptions) => {
      const chosen = readChoice().data['senderId'];
      sent.push({ from: idOf(apps.ownAddress), chosen, to: options.to });
      send(options);
      if (apps === other.apps) meanwhile();
    };
  }

  // This connects the other account.
  expect(other.run()).toEqual({ sent: 0 });
  await signIn(page);
  await confirmCampaign(page, MAY, 'May sale', 5);
  expect([shop.run(), other.run()]).toEqual([{ sent: 2 }, { sent: 0 }]);

  await page.goto('/#/settings');
  await button(page, `Choose ${OTHER}`).click();
  await button(page, 'Send from this account').click();
  await expect(page.getByText(`Your emails now come from ${OTHER}.`)).toBeVisible();
  clock.advanceMinutes(DAY_IN_MINUTES + 10);
  // The owner changes her mind on another device while an email leaves.
  meanwhile = () => {
    const change = { ...readChoice(), data: { senderId: idOf(SHOP) } };
    expect(database.save([change]).status).toBe('saved');
  };
  expect([shop.run(), other.run()]).toEqual([{ sent: 0 }, { sent: 1 }]);
  expect([other.run(), shop.run()]).toEqual([{ sent: 0 }, { sent: 1 }]);
  clock.advanceMinutes(DAY_IN_MINUTES + 10);
  expect([other.run(), shop.run()]).toEqual([{ sent: 0 }, { sent: 1 }]);

  expect(sent.map(({ from }) => from)).toEqual([SHOP, SHOP, OTHER, SHOP, SHOP].map(idOf));
  expect(sent.map(({ chosen }) => chosen)).toEqual(sent.map(({ from }) => from));
  expect(sent.map(({ to }) => to).sort()).toEqual(addressesOf(EVERYBODY));
  await expectCampaign(page, MAY, 'Finished', [
    ...['5 sent', '0 failed', '0 uncertain', '0 skipped', '0 remaining'],
  ]);
});

test('EC-036: AC-7 the log names no customer, whatever goes wrong', async ({ page }) => {
  await seedShop([PHILIPPA, ROSALIND, ZOE]);
  await signIn(page);
  await confirmCampaign(page, MAY, 'May sale', 3);
  /** What Google or Firestore could say. */
  const details = EVERYBODY.map(({ first, last, email }) => `${first} ${last} <${email}>`).join();
  const secret = new Error(`Invalid value for ${details}`);
  // The same search finds every name and address in it, so an empty result means something.
  expect(customersIn(inspect(secret))).toHaveLength(15);

  const job = connectJob();
  const { UrlFetchApp, MailApp, PropertiesService } = job.apps;
  const { fetch } = UrlFetchApp;
  const { sendEmail, getRemainingDailyQuota } = MailApp;
  const { getScriptProperties } = PropertiesService;
  const repair = () => {
    Object.assign(UrlFetchApp, { fetch });
    Object.assign(MailApp, { sendEmail, getRemainingDailyQuota });
    Object.assign(PropertiesService, { getScriptProperties });
  };
  const fail = () => {
    throw secret;
  };
  const answer = (code: number, text: string) => () => ({
    ...{ getResponseCode: () => code, getContentText: () => text },
  });
  const refusal = JSON.stringify({
    error: { code: 400, status: 'INVALID_ARGUMENT', message: secret.message },
  });
  /** Each of these ends a run with an error. */
  const problems: [string, () => void][] = [
    ['Firestore did not answer properly', () => (UrlFetchApp.fetch = fail)],
    ['Firestore did not answer properly', () => (UrlFetchApp.fetch = answer(500, details))],
    ['could not be understood', () => (UrlFetchApp.fetch = answer(200, details))],
    ['Firestore did not accept', () => (UrlFetchApp.fetch = answer(400, refusal))],
    ['Gmail did not tell', () => (MailApp.getRemainingDailyQuota = fail)],
    ['an unexpected problem', () => (PropertiesService.getScriptProperties = fail)],
  ];
  for (const [index, [message, breakIt]] of problems.entries()) {
    breakIt();
    expect(job.run).toThrow(message);
    repair();
    // It is really in the log, with the place in the program.
    expect(log).toHaveLength(index + 1);
    expect(log[index]).toContain(message);
    expect(log[index]).toContain('Code.js');
  }
  expect(job.apps.emails).toEqual([]);

  // Gmail answers with her address, once clearly and once not, and one entry is damaged.
  const damaged = [PHILIPPA, ROSALIND, ZOE].sort((a, b) =>
    idOf(a.email) < idOf(b.email) ? -1 : 1,
  )[2]!;
  await seed({ [`suppressions/${idOf(damaged.email)}`]: { bouncedAt: damaged.email } });
  const answers = [`Invalid email: ${details}`, secret.message];
  MailApp.sendEmail = ({ to }: MailOptions) => {
    throw new Error(`${answers.shift()!} ${to}`);
  };
  expect(job.run).toThrow('A record of a customer is damaged.');
  expect(answers).toEqual([]);
  expect(log).toHaveLength(problems.length + 1);
  expect(customersIn(log.join('\n'))).toEqual([]);
  await expectCampaign(page, MAY, 'Sending', [
    ...['0 sent', '1 failed', '1 uncertain', '0 skipped', '1 remaining'],
  ]);
});

test('EC-036: AC-8 after the owner deleted a customer who got an email, no record names her', async ({
  page,
}) => {
  await seedShop([PHILIPPA, ROSALIND]);
  await signIn(page);
  await confirmCampaign(page, MAY, 'May sale', 2);
  const job = connectJob();
  expect(job.run()).toEqual({ sent: 2 });
  // An old test email that was made with her name. Only after the first run, because the job stops
  // for a day when it finds a sent email without the count of the last 24 hours.
  await seed({
    'testEmails/one': {
      ...{ to: OWNER, template: CONTENT, details: DETAILS, customerId: idOf(ROSALIND.email) },
      ...{ firstName: ROSALIND.first, lastName: ROSALIND.last, pictureCount: 0, status: 'sent' },
      ...{ attempts: 1, needsJob: false, requestedAt: new Date() },
    },
  });
  const recipient = `/campaigns/${MAY}/recipients/${idOf(ROSALIND.email)}`;
  const hers = [ROSALIND.first, ROSALIND.last, ROSALIND.email];
  const before = await readAllBelow();
  const naming = before.filter(({ text }) => hers.some((detail) => text.includes(detail)));
  expect(naming.map(({ path }) => path).sort()).toEqual([
    recipient,
    `/customers/${idOf(ROSALIND.email)}`,
    '/testEmails/one',
  ]);

  await page.goto(`/#/customers/${idOf(ROSALIND.email)}/edit`);
  await button(page, 'Delete customer').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(heading(page)).toHaveText('Customers');
  expect(job.run()).toEqual({ sent: 0 });

  const after = await readAllBelow();
  // Her entry still counts, and the other customer keeps her name.
  expect(after.map(({ path }) => path)).toContain(recipient);
  const everything = after.map(({ text }) => text).join('\n');
  expect(customersIn(everything)).toEqual([PHILIPPA.first, PHILIPPA.last, PHILIPPA.email]);
  await expectCampaign(page, MAY, 'Finished', [
    ...['2 sent', '0 failed', '0 uncertain', '0 skipped', '0 remaining'],
  ]);
});
