import type { Page, Request } from '@playwright/test';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { expect, test } from './support/test.ts';

const OWNER = 'owner@example.com';
const CODE = '0123456789abcdef0123456789abcdef';
const OTHER = 'fedcba9876543210fedcba9876543210';
const UNKNOWN = '00000000000000000000000000000000';
const CUSTOMER = 'ab'.repeat(32);

const READY = 'Press the button to stop all announcements by email.';
const DONE = 'You are unsubscribed. You will get no more announcements.';
const ALREADY = 'You are already unsubscribed. You do not need to do anything.';
const WRONG_LINK = 'This link does not work. To unsubscribe, reply to the email instead.';
const FAILED = 'That did not work. Check your internet connection and try again.';

const DATABASE = `http://${FIRESTORE.host}:${FIRESTORE.port}`;
const ROOT = `projects/${PROJECT_ID}/databases/(default)/documents`;
const DOCUMENTS = `${DATABASE}/v1/${ROOT}`;
const ADMIN = { Authorization: 'Bearer owner' };

const put = async (path: string, fields: object) => {
  const response = await fetch(`${DOCUMENTS}/${path}`, {
    method: 'PATCH',
    headers: ADMIN,
    body: JSON.stringify({ fields }),
  });
  expect(response.status).toBe(200);
};

interface Saved {
  name: string;
  fields?: Record<string, { timestampValue?: string; booleanValue?: boolean }>;
}
const list = async (collection: string): Promise<Saved[]> => {
  const response = await fetch(`${DOCUMENTS}/${collection}`, { headers: ADMIN });
  expect(response.status).toBe(200);
  return ((await response.json()) as { documents?: Saved[] }).documents ?? [];
};
/** Everything in the database, so that a change in an unexpected place is noticed too. */
const everything = async () => {
  const response = await fetch(`${DOCUMENTS}:listCollectionIds`, {
    method: 'POST',
    headers: ADMIN,
    body: '{}',
  });
  expect(response.status).toBe(200);
  const { collectionIds = [] } = (await response.json()) as { collectionIds?: string[] };
  return Promise.all(collectionIds.sort().map(async (id) => [id, await list(id)] as const));
};
/** Expects exactly one request, with only the two fields and the current time. */
const expectOnlyRequest = async (code: string) => {
  const entries = await list('unsubscribes');
  expect(entries.map(({ name }) => name)).toEqual([`${ROOT}/unsubscribes/${code}`]);
  const at = entries[0]!.fields?.at?.timestampValue ?? '';
  expect(entries[0]!.fields).toEqual({
    at: { timestampValue: at },
    applied: { booleanValue: false },
  });
  expect(Math.abs(Date.now() - Date.parse(at))).toBeLessThan(60_000);
  return entries[0]!;
};

const button = (page: Page, name = 'Unsubscribe') =>
  page.getByRole('button', { name, exact: true });
const expectMessage = (page: Page, message: string) =>
  expect(page.getByRole('status')).toHaveText(message);
const expectFailed = async (page: Page) => {
  await expect(page.getByRole('status')).toContainText(FAILED);
  await expect(page.locator('body')).not.toContainText(/unsubscribed/i);
  await expect(button(page, 'Try again')).toBeVisible();
};
const expectWrongLink = async (page: Page) => {
  await expectMessage(page, WRONG_LINK);
  await expect(page.getByRole('button')).toHaveCount(0);
};
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** Opens the page anew. A changed "#" alone would not load it again. */
const open = async (page: Page, link: string) => {
  await page.goto('about:blank');
  await page.goto(`/unsubscribe${link}`);
};
const isDatabase = (request: Request) => request.url().startsWith(DATABASE);

test.beforeEach(async () => {
  await put(`customers/${CUSTOMER}`, {
    email: { stringValue: 'ana@example.com' },
    firstName: { stringValue: 'Ana' },
    linkCode: { stringValue: CODE },
  });
  for (const code of [CODE, OTHER]) {
    await put(`unsubscribeLinks/${code}`, {
      customerIds: { arrayValue: { values: [{ stringValue: CUSTOMER }] } },
    });
  }
});

test('EC-025 AC-1: opening, reloading and leaving a link saves nothing', async ({ page }) => {
  const before = await everything();
  const commits: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes(':commit')) commits.push(request.url());
  });
  await open(page, `#${CODE}`);
  await expectMessage(page, READY);
  await expect(button(page)).toBeVisible();
  await expect(page.getByText('This cannot be undone.', { exact: true })).toBeVisible();
  await page.reload();
  await expectMessage(page, READY);
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await page.goto('about:blank', { waitUntil: 'load' });
  await page.goBack();
  await expectMessage(page, READY);
  await page.close();
  expect(commits).toEqual([]);
  expect(await everything()).toEqual(before);
});

test('EC-025 AC-2, AC-3: one press saves the request, and the link then says "already"', async ({
  page,
}) => {
  const before = await everything();
  await open(page, `#${CODE}`);
  await button(page).click();
  await expectMessage(page, DONE);
  await expect(page.getByRole('button')).toHaveCount(0);
  const first = await expectOnlyRequest(CODE);
  const rest = (await everything()).filter(([name]) => name !== 'unsubscribes');
  expect(rest).toEqual(before);

  await page.reload();
  await expectMessage(page, ALREADY);
  await expect(page.getByRole('button')).toHaveCount(0);
  await open(page, `#${CODE}?utm_source=mail`);
  await expectMessage(page, ALREADY);
  expect(await list('unsubscribes')).toEqual([first]);
});

test('EC-025 AC-2: "unsubscribed" appears only after the database has answered', async ({
  page,
}) => {
  await open(page, `#${CODE}`);
  await expectMessage(page, READY);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/*:commit*', async (route) => {
    await held;
    await route.continue();
  });
  await button(page).click();
  await expectMessage(page, 'Please wait…');
  await expect(page.locator('body')).not.toContainText(/unsubscribed/i);
  expect(await list('unsubscribes')).toEqual([]);
  release();
  await expectMessage(page, DONE);
  await expectOnlyRequest(CODE);
});

test('EC-025 AC-2: a double press sends one request', async ({ page }) => {
  const commits: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes(':commit')) {
      commits.push(request.url());
    }
  });
  await open(page, `#${CODE}`);
  await button(page).dblclick();
  await expectMessage(page, DONE);
  await expectOnlyRequest(CODE);
  expect(commits).toHaveLength(1);
});

test('EC-025 AC-2: two open tabs both end at "unsubscribed" and keep the first request', async ({
  page,
  context,
}) => {
  const second = await context.newPage();
  await open(page, `#${CODE}`);
  await open(second, `#${CODE}`);
  await expectMessage(page, READY);
  await expectMessage(second, READY);
  await button(page).click();
  await expectMessage(page, DONE);
  const first = await expectOnlyRequest(CODE);
  await button(second).click();
  await expectMessage(second, DONE);
  expect(await list('unsubscribes')).toEqual([first]);
});

test('EC-025 AC-2: works with only the keyboard', async ({ page }) => {
  await open(page, `#${CODE}`);
  await expect(button(page)).toHaveAccessibleDescription('This cannot be undone.');
  await page.keyboard.press('Tab');
  await expect(button(page)).toBeFocused();
  await page.keyboard.press('Space');
  await expectMessage(page, DONE);
  await expectOnlyRequest(CODE);
});

test('EC-025 AC-2: a link of a deleted customer still works', async ({ page }) => {
  const removed = await fetch(`${DOCUMENTS}/customers/${CUSTOMER}`, {
    method: 'DELETE',
    headers: ADMIN,
  });
  expect(removed.status).toBe(200);
  await open(page, `#${CODE}`);
  await button(page).click();
  await expectMessage(page, DONE);
  await expectOnlyRequest(CODE);
});

test('EC-025 AC-6: links without a usable code say so when they open', async ({ page }) => {
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  const requests: string[] = [];
  page.on('request', (request) => {
    if (isDatabase(request)) requests.push(request.url());
  });
  const links = [
    '',
    '#',
    `#${CODE.slice(1)}`,
    `#${CODE}g`,
    `#x${CODE}`,
    '#tester',
    '#Zoë',
    `#${'x'.repeat(5000)}`,
    '#<img src=x onerror=alert(1)>',
    '#%3Cimg%20src=x%20onerror=alert(1)%3E',
    '?code=<script>alert(1)</script>',
    '#../customers/one',
  ];
  for (const link of links) {
    await open(page, link);
    await expectWrongLink(page);
    await expect(page.locator('main img, main script')).toHaveCount(0);
  }
  expect(dialogs).toEqual([]);
  expect(requests).toEqual([]);
  expect(await list('unsubscribes')).toEqual([]);
});

test('EC-025 AC-6: a wrong code is refused after pressing, without customer data', async ({
  page,
}) => {
  // The last one has one more hexadecimal character than a real code.
  for (const code of [UNKNOWN, `${CODE}a`]) {
    await open(page, `#${code}`);
    await button(page).click();
    await expectWrongLink(page);
    await expect(page.locator('body')).not.toContainText(/ana|example\.com/i);
  }
  expect(await list('unsubscribes')).toEqual([]);
});

test('EC-025: extra characters after the code do not break the link', async ({ page }) => {
  for (const extra of ['?utm_source=x', '&fbclid=abc', '.', '%20', '>', '/']) {
    await open(page, `#${CODE}${extra}`);
    await expectMessage(page, READY);
  }
  await button(page).click();
  await expectMessage(page, DONE);
  await expectOnlyRequest(CODE);
});

test('EC-025: the test link unsubscribes nobody', async ({ page }) => {
  await open(page, '#test');
  await expectMessage(page, 'This is a test link. Nobody was unsubscribed.');
  await expect(page.getByRole('button')).toHaveCount(0);
  expect(await list('unsubscribes')).toEqual([]);
});

test('EC-025: another link in the same tab starts again', async ({ page }) => {
  await open(page, `#${CODE}`);
  await button(page).click();
  await expectMessage(page, DONE);
  await page.evaluate((code) => (window.location.hash = code), OTHER);
  await expectMessage(page, READY);
  await expectOnlyRequest(CODE);
  await page.evaluate(() => (window.location.hash = 'nonsense'));
  await expectWrongLink(page);
  await page.goBack();
  await button(page).click();
  await expectMessage(page, DONE);
  expect(await list('unsubscribes')).toHaveLength(2);
});

test('EC-025 AC-7: a connection lost before pressing is explained, and trying again works', async ({
  page,
  context,
}) => {
  await open(page, `#${CODE}`);
  await expectMessage(page, READY);
  await context.setOffline(true);
  await button(page).click();
  await expectFailed(page);
  await expect(button(page, 'Try again')).toBeFocused();
  await button(page, 'Try again').click();
  await expectFailed(page);
  expect(await list('unsubscribes')).toEqual([]);

  await context.setOffline(false);
  // Nothing may be sent by itself later.
  await page.waitForTimeout(1000);
  expect(await list('unsubscribes')).toEqual([]);
  await button(page, 'Try again').click();
  await expectMessage(page, DONE);
  await expectOnlyRequest(CODE);
});

test('EC-025 AC-7: without a connection when the page opens, the button explains it', async ({
  page,
}) => {
  await page.route(`${DATABASE}/**`, (route) => route.abort('internetdisconnected'));
  await open(page, `#${CODE}`);
  await expectMessage(page, READY);
  await button(page).click();
  await expectFailed(page);
  expect(await list('unsubscribes')).toEqual([]);

  await page.unroute(`${DATABASE}/**`);
  await button(page, 'Try again').click();
  await expectMessage(page, DONE);
  await expectOnlyRequest(CODE);
});

test('EC-025 AC-7: a lost reply after saving never claims too much, and trying again works', async ({
  page,
}) => {
  await open(page, `#${CODE}`);
  await expectMessage(page, READY);
  await page.route(`${DATABASE}/**`, async (route) => {
    if (route.request().url().includes(':commit')) await route.fetch();
    await route.abort('connectionreset');
  });
  await button(page).click();
  await expectFailed(page);
  const first = await expectOnlyRequest(CODE);

  await page.unroute(`${DATABASE}/**`);
  await button(page, 'Try again').click();
  await expectMessage(page, DONE);
  expect(await list('unsubscribes')).toEqual([first]);
});

test('EC-025: the page asks only for its own request and loads no panel code', async ({ page }) => {
  const files: string[] = [];
  const asked: string[] = [];
  const messages: string[] = [];
  page.on('console', (message) => messages.push(message.text()));
  page.on('request', (request) => {
    if (isDatabase(request)) asked.push(`${request.url()} ${request.postData() ?? ''}`);
    else files.push(request.url());
  });
  await open(page, `#${CODE}`);
  await button(page).click();
  await expectMessage(page, DONE);
  await open(page, `#${UNKNOWN}`);
  await button(page).click();
  await expectWrongLink(page);

  expect(asked.length).toBeGreaterThan(0);
  for (const request of asked) {
    expect(request).not.toMatch(/customers|unsubscribeLinks|suppressions|allowedUsers/);
  }
  expect(files.some((url) => url.includes('/unsubscribe/UnsubscribePage.tsx'))).toBe(true);
  expect(files.filter((url) => /\/app\/|firebase_auth|firebase-customers/.test(url))).toEqual([]);
  // The code is a secret, so it may not reach the server of the page.
  expect(files.filter((url) => url.includes(CODE))).toEqual([]);
  expect(messages.filter((text) => text.includes(CODE) || text.includes(UNKNOWN))).toEqual([]);
});

test('EC-025: an owner who is signed in is only a visitor here', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Email address').fill(OWNER);
  await page.getByRole('button', { name: 'Sign in for testing' }).click();
  await expect(page.getByText(`Signed in as ${OWNER}`)).toBeVisible();

  const accounts: (string | undefined)[] = [];
  page.on('request', (request) => {
    if (isDatabase(request) && request.url().includes('documents:')) {
      accounts.push(request.headers().authorization);
    }
  });
  await page.goto(`/unsubscribe#${CODE}`);
  await button(page).click();
  await expectMessage(page, DONE);
  await expect(page.locator('body')).not.toContainText(OWNER);
  await expectOnlyRequest(CODE);
  expect(accounts.length).toBeGreaterThan(0);
  expect(accounts.filter((account) => account !== undefined)).toEqual([]);

  await page.goto('/');
  await expect(page.getByText(`Signed in as ${OWNER}`)).toBeVisible();
});

/** Holds the matching requests before they reach the database. Each entry lets one of them go. */
const holdRequests = async (page: Page, url: string) => {
  const held: (() => void)[] = [];
  await page.route(url, async (route) => {
    // The browser can ask for permission first. Only the request itself matters here.
    if (route.request().method() !== 'OPTIONS') {
      await new Promise<void>((resolve) => held.push(resolve));
    }
    await route.continue();
  });
  return held;
};
const COMMIT = '**/*:commit*';
const READ = '**/*:batchGet*';

test('EC-025 AC-1, AC-3: the button appears after 4 seconds without an answer, and a late "already" replaces it', async ({
  page,
}) => {
  await put(`unsubscribes/${CODE}`, { applied: { booleanValue: false } });
  const before = await everything();
  await page.clock.install();
  const reads = await holdRequests(page, READ);
  await open(page, `#${CODE}`);
  await expectMessage(page, 'Loading…');
  await expect(page.getByRole('button')).toHaveCount(0);
  await expect.poll(() => reads.length).toBe(1);
  await page.clock.fastForward(4_000);
  await expectMessage(page, READY);
  await expect(button(page)).toBeVisible();
  await expect(page.getByText('This cannot be undone.', { exact: true })).toBeVisible();
  reads[0]!();
  await expectMessage(page, ALREADY);
  await expect(page.getByRole('button')).toHaveCount(0);
  expect(await everything()).toEqual(before);
});

test('EC-025 AC-7: a press gives up after 15 seconds, and a retry of a saved press ends at "unsubscribed"', async ({
  page,
}) => {
  await page.clock.install();
  await open(page, `#${CODE}`);
  await expectMessage(page, READY);
  // The database saves the first press, but its answer does not arrive in time.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let commits = 0;
  await page.route(COMMIT, async (route) => {
    if (route.request().method() === 'OPTIONS') return route.continue();
    commits += 1;
    if (commits > 1) return route.continue();
    const response = await route.fetch();
    await held;
    return route.fulfill({ response });
  });
  await button(page).click();
  await expectMessage(page, 'Please wait…');
  await expect.poll(async () => (await list('unsubscribes')).length).toBe(1);
  const first = await expectOnlyRequest(CODE);
  await page.clock.fastForward(15_000);
  await expectFailed(page);

  await button(page, 'Try again').click();
  await expectMessage(page, DONE);
  expect(commits).toBe(2);
  release();
  await page.waitForTimeout(500);
  await expectMessage(page, DONE);
  expect(await list('unsubscribes')).toEqual([first]);
});

test('EC-025 AC-7: an old press that is saved during a newer one never ends at a wrong link', async ({
  page,
}) => {
  await page.clock.install();
  await open(page, `#${CODE}`);
  await expectMessage(page, READY);
  const commits = await holdRequests(page, COMMIT);
  await button(page).click();
  await expect.poll(() => commits.length).toBe(1);
  await page.clock.fastForward(15_000);
  await expectFailed(page);
  await button(page, 'Try again').click();
  await expect.poll(() => commits.length).toBe(2);
  await expectMessage(page, 'Please wait…');

  commits[0]!();
  await expectMessage(page, DONE);
  const first = await expectOnlyRequest(CODE);
  // The database refuses the newer press, because the older one is saved.
  const refused = page.waitForResponse(
    (response) => response.url().includes(':commit') && response.status() === 403,
  );
  commits[1]!();
  await refused;
  await page.waitForTimeout(500);
  await expectMessage(page, DONE);
  await page.clock.fastForward(15_000);
  await expectMessage(page, DONE);
  expect(await list('unsubscribes')).toEqual([first]);
});

test('EC-025 AC-6: a wrong code is recognized when the answer comes late', async ({ page }) => {
  await page.clock.install();
  await open(page, `#${UNKNOWN}`);
  await expectMessage(page, READY);
  const commits = await holdRequests(page, COMMIT);
  await button(page).click();
  await expect.poll(() => commits.length).toBe(1);
  await page.clock.fastForward(15_000);
  await expectFailed(page);
  commits[0]!();
  await expectWrongLink(page);
  expect(await list('unsubscribes')).toEqual([]);
});

const SCREENS = [
  { width: 320, height: 640, text: 200 },
  { width: 320, height: 640, text: 100 },
  { width: 412, height: 839, text: 200 },
  { width: 1280, height: 720, text: 200 },
  { width: 1280, height: 720, text: 100 },
];

/** Lists what does not fit: a page that is too wide, narrow sides, and split or cut-off words. */
const layoutProblems = (page: Page, width: number) =>
  page.evaluate((expected) => {
    const problems: string[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > root.clientWidth) {
      problems.push(`scrolls ${root.scrollWidth - root.clientWidth} pixels sideways`);
    }
    if (window.innerWidth !== expected) problems.push(`the page is ${window.innerWidth} wide`);
    for (const element of document.querySelectorAll('h1, p, button')) {
      const name = `${element.tagName} "${element.textContent}"`;
      const box = element.getBoundingClientRect();
      if (box.left < 12 || box.right > expected - 12) {
        problems.push(`${name} is at ${box.left} to ${box.right}`);
      }
      if (element.scrollWidth > element.clientWidth) problems.push(`${name} is cut off`);
      const text = document.createRange();
      text.selectNodeContents(element);
      const lines = new Set([...text.getClientRects()].map(({ top }) => Math.round(top)));
      if (element.tagName !== 'P' && lines.size !== 1) {
        problems.push(`${name} has ${lines.size} lines`);
      }
    }
    return problems;
  }, width);

test('EC-025: every message fits on phones and computers, also with large text', async ({
  page,
}) => {
  const problems: string[] = [];
  const show = async (width: number, height: number, text: number) => {
    await page.setViewportSize({ width, height });
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = `${size}%`;
    }, text);
  };
  const check = async (message: string) => {
    for (const { width, height, text } of SCREENS) {
      await show(width, height, text);
      for (const problem of await layoutProblems(page, width)) {
        problems.push(`"${message}", ${width} pixels, ${text}% text: ${problem}`);
      }
    }
    // The message may not have changed meanwhile. The next press is on the smallest screen.
    await expect(page.getByRole('status')).toContainText(message);
    await show(320, 640, 200);
  };

  await open(page, '');
  await expectWrongLink(page);
  await check(WRONG_LINK);
  await open(page, '#test');
  await check('This is a test link. Nobody was unsubscribed.');

  const reads = await holdRequests(page, READ);
  await open(page, `#${CODE}`);
  await expectMessage(page, 'Loading…');
  await check('Loading…');
  await expect.poll(() => reads.length).toBe(1);
  reads[0]!();
  await expectMessage(page, READY);
  await page.unroute(READ);
  await check(READY);

  await page.route(`${DATABASE}/**`, (route) => route.abort('internetdisconnected'));
  await button(page).click();
  await expectFailed(page);
  await check(FAILED);
  await page.unroute(`${DATABASE}/**`);

  const commits = await holdRequests(page, COMMIT);
  await button(page, 'Try again').click();
  await expect.poll(() => commits.length).toBe(1);
  await check('Please wait…');
  commits[0]!();
  await expectMessage(page, DONE);
  await check(DONE);

  await page.reload();
  await expectMessage(page, ALREADY);
  await check(ALREADY);
  expect(problems).toEqual([]);
});
