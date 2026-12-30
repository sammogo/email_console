import type { Page } from '@playwright/test';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { expect, test } from './support/test.ts';

const OWNER = 'owner@example.com';
const NAMES = ['Home', 'Customers', 'Groups', 'Templates', 'Campaigns', 'Settings'];

const menu = (page: Page) => page.getByRole('navigation', { name: 'Menu' });
const item = (page: Page, name: string) => menu(page).getByRole('link', { name, exact: true });
const signIn = async (page: Page) => {
  await page.goto('/');
  await page.getByLabel('Email address').fill(OWNER);
  await page.getByRole('button', { name: 'Sign in for testing' }).click();
  await expect(menu(page)).toBeVisible();
};
const expectScreen = async (page: Page, name: string) => {
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
  await expect(page.getByRole('heading', { level: 1 })).toBeInViewport();
};
const expectNoSidewaysScroll = async (page: Page) => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
};

test('EC-003 AC-1: every menu item opens its screen without sideways scrolling', async ({
  page,
}) => {
  await signIn(page);
  await expect(menu(page).getByRole('link')).toHaveText(NAMES);
  // Home comes last too, so that opening it is a real change.
  for (const name of [...NAMES.slice(1), 'Home']) {
    await item(page, name).click();
    await expectScreen(page, name);
    await expectNoSidewaysScroll(page);
  }
});

test('EC-003 AC-1: narrow phones and large text do not cause sideways scrolling', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page);
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  for (const name of [...NAMES.slice(1), 'Home']) {
    await item(page, name).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
    await expectNoSidewaysScroll(page);
  }
});

test('EC-003 AC-2: reload and the Back button show the expected screen', async ({ page }) => {
  await signIn(page);
  await item(page, 'Groups').click();
  await expectScreen(page, 'Groups');
  await item(page, 'Settings').click();
  await expectScreen(page, 'Settings');
  await page.reload();
  await expectScreen(page, 'Settings');
  await page.goBack();
  await expectScreen(page, 'Groups');
  await page.goBack();
  await expectScreen(page, 'Home');
  await page.goForward();
  await expectScreen(page, 'Groups');
});

test('EC-003 AC-3: every menu item is at least 44 pixels high', async ({ page }) => {
  await signIn(page);
  for (const name of NAMES) {
    const box = await item(page, name).boundingBox();
    expect(box!.height, name).toBeGreaterThanOrEqual(44);
  }
});

test('EC-003: an unknown address leads back to Home', async ({ page }) => {
  await signIn(page);
  await page.goto('/#/nothing-here');
  await expectScreen(page, 'Page not found');
  await page.getByRole('link', { name: 'Back to Home' }).click();
  await expectScreen(page, 'Home');
});

test.describe('EC-003: Firestore reports that the free limit is used up', () => {
  const DATABASE = `http://${FIRESTORE.host}:${FIRESTORE.port}`;
  const DOCUMENTS = `${DATABASE}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
  const ADMIN = { Authorization: 'Bearer owner' };
  const APPROVAL = `allowedUsers/${OWNER}`;
  const CAMPAIGN = `campaigns/${'a'.repeat(32)}`;
  const message = 'Quota exceeded for ana@example.com';
  const USED_UP = "Today's free limit is used up. Please try again tomorrow. Nothing was charged.";
  const NOT_REACHED =
    'The Email Console could not be reached. Check your internet connection and try again.';
  const LONG = { timeout: 30_000 };

  /** Collects what the browser console shows from now on. */
  const watchConsole = (page: Page) => {
    const lines: string[] = [];
    page.on('console', (line) => lines.push(line.text()));
    page.on('pageerror', (error) => lines.push(String(error)));
    return lines;
  };
  const expectNoAddress = async (page: Page, lines: string[]) => {
    await expect(page.locator('body')).not.toContainText('ana@example.com');
    expect(lines.join('\n')).not.toMatch(/(ana|owner)@example\.com/);
  };

  /**
   * Refuses every read from the next page load on, in Firestore's own format, so that the library
   * really reads the answers. The library knows two ways: Firestore refuses a single "read", or the
   * whole "connection". Counting is a request of its own and is always refused. Each path in
   * `answered` is still answered once.
   */
  const refuseReads = async (page: Page, how: 'read' | 'connection', answered: string[] = []) => {
    const left = [...answered];
    /** What the open page asked for and has no answer to yet. An earlier page can still ask too. */
    let waiting: { targetId: number; path: string | undefined }[] = [];
    let connection: string | null = null;
    const headers = () => ({
      'access-control-allow-origin': new URL(page.url()).origin,
      'access-control-allow-credentials': 'true',
    });
    const refused = { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message } };

    const answersFor = async (targetId: number, path: string | undefined): Promise<object[]> => {
      if (path !== undefined && left.includes(path)) {
        left.splice(left.indexOf(path), 1);
        const response = await fetch(`${DOCUMENTS}/${path}`, { headers: ADMIN });
        const document: unknown = await response.json();
        const targetIds = [targetId];
        const readTime = new Date().toISOString();
        return [
          { targetChange: { targetChangeType: 'ADD', targetIds } },
          { documentChange: { document, targetIds } },
          { targetChange: { targetChangeType: 'CURRENT', targetIds, readTime } },
          { targetChange: { readTime } },
        ];
      }
      if (how === 'connection') return [refused];
      const cause = { code: 8, message };
      return [{ targetChange: { targetChangeType: 'REMOVE', targetIds: [targetId], cause } }];
    };

    await page.route(/documents:(batchGet|runAggregationQuery)/, (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({ status: 429, headers: headers(), json: [refused] })
        : route.continue(),
    );
    await page.route(/Listen\/channel/, async (route) => {
      const request = route.request();
      const { searchParams } = new URL(request.url());
      const id = searchParams.get('SID');
      if (request.method() !== 'GET') {
        // A new connection asks for everything again.
        if (id === null) waiting = [];
        for (const [key, value] of new URLSearchParams(request.postData() ?? '')) {
          if (!key.endsWith('__data__')) continue;
          const { addTarget } = JSON.parse(value) as {
            addTarget?: { targetId: number; documents?: { documents: string[] } };
          };
          if (!addTarget) continue;
          const path = addTarget.documents?.documents[0]?.split('/documents/')[1];
          waiting.push({ targetId: addTarget.targetId, path });
        }
        return route.continue();
      }
      connection = id;
      const isOpen = () => connection === id && !page.isClosed();
      while (waiting.length === 0 && isOpen()) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      // Nobody listens any more, so the request can be gone already.
      if (!isOpen()) return route.abort().catch(() => undefined);
      const { targetId, path } = waiting.shift()!;
      const answers = await answersFor(targetId, path);
      // The library ignores a message whose number it already had.
      const last = Number(searchParams.get('AID'));
      const body = JSON.stringify(answers.map((answer, index) => [last + 1 + index, [answer]]));
      await route.fulfill({
        headers: { ...headers(), 'content-type': 'text/plain' },
        body: `${body.length}\n${body}`,
      });
    });
  };

  test('AC-4, AC-6: a refused read is explained without the address', async ({ page }) => {
    await signIn(page);
    const lines = watchConsole(page);
    await refuseReads(page, 'read');
    // Reads of this screen can still be running, and they must not matter after the reload.
    await item(page, 'Customers').click();
    await page.reload();
    await expect(page.getByRole('alert')).toHaveText(USED_UP);
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(menu(page)).toHaveCount(0);
    await expectNoAddress(page, lines);
  });

  // Settings reads a single entry first, Customers counts first, and the others read lists.
  for (const name of NAMES) {
    test(`AC-4, AC-6: ${name} explains a refused read`, async ({ page }) => {
      await signIn(page);
      await item(page, name).click();
      await expectScreen(page, name);
      const lines = watchConsole(page);
      await refuseReads(page, 'read', [APPROVAL]);
      await page.reload();
      await expectScreen(page, name);
      await expect(page.getByRole('main').getByRole('alert')).toHaveText(USED_UP);
      await expect(page.getByRole('status')).toHaveCount(0);
      await expectNoAddress(page, lines);
    });
  }

  for (const name of ['Home', 'Customers']) {
    test(`AC-4, AC-6: ${name} names the limit when Firestore refuses the connection`, async ({
      page,
    }) => {
      test.setTimeout(60_000);
      await signIn(page);
      await item(page, name).click();
      await expectScreen(page, name);
      const lines = watchConsole(page);
      await refuseReads(page, 'connection', [APPROVAL]);
      await page.reload();
      await expectScreen(page, name);
      await expect(page.getByRole('main').getByRole('alert')).toHaveText(USED_UP, LONG);
      await expectNoAddress(page, lines);
    });
  }

  test('AC-6: a refused connection at the start does not load without an end', async ({ page }) => {
    test.setTimeout(60_000);
    await signIn(page);
    const lines = watchConsole(page);
    await refuseReads(page, 'connection');
    await page.reload();
    // The library passes this on as a lost connection. docs/build-notes.md has a point about it.
    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible(LONG);
    expect([USED_UP, NOT_REACHED]).toContain(await alert.textContent());
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    await expectNoAddress(page, lines);
  });

  for (const how of ['read', 'connection'] as const) {
    test(`AC-4, AC-6: a campaign that is followed explains a refused ${how}`, async ({ page }) => {
      test.setTimeout(90_000);
      const text = (stringValue: string) => ({ stringValue });
      const count = (integerValue: number) => ({ integerValue });
      const now = { timestampValue: new Date().toISOString() };
      const map = (fields: object) => ({ mapValue: { fields } });
      const response = await fetch(`${DOCUMENTS}/${CAMPAIGN}`, {
        method: 'PATCH',
        headers: ADMIN,
        body: JSON.stringify({
          fields: {
            ...{ name: text('May sale'), status: text('running'), attemptId: text('c'.repeat(32)) },
            ...{ createdBy: text(OWNER), createdAt: now, confirmedBy: text(OWNER) },
            ...{ confirmedAt: now, pictureCount: count(0) },
            template: map({
              ...{ name: text('News'), subject: text('Hello'), heading: text('') },
              ...{ text: text('We have news.'), buttonLabel: text(''), buttonUrl: text('') },
              updatedAt: now,
              fallbacks: map({
                ...{ firstName: text('there'), lastName: text(''), fullName: text('there') },
              }),
            }),
            details: map({
              ...{ name: text('Shop'), address: text('1 Main Street') },
              ...{ email: text('shop@example.com'), phone: text('') },
            }),
            counts: map({
              ...{ total: count(3), sent: count(1), failed: count(0) },
              ...{ uncertain: count(0), skipped: count(0) },
            }),
          },
        }),
      });
      expect(response.status).toBe(200);

      await signIn(page);
      await page.goto(`/#/${CAMPAIGN}`);
      await expect(page.getByRole('heading', { level: 2, name: 'May sale' })).toBeVisible();
      const lines = watchConsole(page);
      // The page reads the campaign once, and then listens to it.
      await refuseReads(page, how, [APPROVAL, CAMPAIGN]);
      await page.reload();
      await expect(page.getByRole('heading', { level: 2, name: 'May sale' })).toBeVisible();
      const alert = page.getByRole('main').getByRole('alert');
      if (how === 'read') {
        await expect(alert).toHaveText(USED_UP);
        await page.getByRole('button', { name: 'Try again' }).click();
        await expect(page.getByRole('heading', { level: 2, name: 'May sale' })).toHaveCount(0);
        await expect(alert).toHaveText(USED_UP);
      } else {
        // The library passes this on as a lost connection, so the last known numbers stay.
        await expect(page.getByRole('status')).toContainText(
          'If your internet connection works, today’s free limit may be used up.',
          LONG,
        );
        await expect(page.locator('dl[aria-label="Campaign"]')).toContainText('2 waiting of 3');
      }
      await expectNoAddress(page, lines);
    });
  }

  test('AC-6: the library does not write a refused connection to the console', async ({ page }) => {
    await signIn(page);
    const lines = watchConsole(page);
    await refuseReads(page, 'connection');
    // The library ends the connection after it has read the error, which is also when it logs it.
    const ended = page.waitForRequest((request) => request.url().includes('TYPE=terminate'));
    await page.reload();
    await ended;
    await page.waitForTimeout(300);
    expect(lines.join('\n')).not.toMatch(/(ana|owner)@example\.com/);
  });
});

test.describe('EC-003: the confirmation dialog in a real browser', () => {
  /** No screen uses the dialog yet, so this shows it on its own and its action ends at the event "finish". */
  const openDialog = async (page: Page) => {
    await page.goto('/');
    await expect(page.getByLabel('Email address')).toBeVisible();
    await page.evaluate(async () => {
      const load = (url: string) => import(/* @vite-ignore */ url) as Promise<never>;
      const main = await (await fetch('/app/main.tsx')).text();
      const source = await (await fetch('/app/ConfirmDialog.tsx')).text();
      const find = (text: string, file: string) =>
        text.match(new RegExp(`"([^"]*/${file}\\.js[^"]*)"`))![1]!;
      const client: { default: typeof import('react-dom/client') } = await load(
        find(main, 'react-dom_client'),
      );
      const react: { default: typeof import('react') } = await load(find(source, 'react'));
      const { ConfirmDialog }: typeof import('../../src/app/ConfirmDialog.tsx') =
        await load('/app/ConfirmDialog.tsx');
      const { createElement, useState } = react.default;
      const Example = () => {
        const [shown, setShown] = useState(false);
        return createElement(
          'div',
          null,
          createElement('button', { onClick: () => setShown(true) }, 'Open'),
          shown &&
            createElement(ConfirmDialog, {
              title: 'Delete Ana?',
              children: 'This cannot be undone.',
              confirmLabel: 'Delete',
              action: () =>
                new Promise<void>((resolve) => {
                  window.addEventListener('finish', () => resolve(), { once: true });
                }),
              onClose: () => setShown(false),
            }),
        );
      };
      const root = document.createElement('div');
      document.body.replaceChildren(root);
      client.default.createRoot(root).render(createElement(Example));
    });
    await page.getByRole('button', { name: 'Open' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Delete Ana?' })).toBeVisible();
  };

  test('it starts on Cancel, closes with Escape and returns the focus', async ({ page }) => {
    await openDialog(page);
    await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Open' })).toBeFocused();
  });

  test('Escape, also pressed repeatedly, does not hide a running action', async ({ page }) => {
    await openDialog(page);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    // Closing is not immediate, so give a wrong close the time to happen.
    await page.waitForTimeout(300);
    await expect(page.getByRole('dialog')).toBeVisible();

    await page.evaluate(() => window.dispatchEvent(new Event('finish')));
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Open' })).toBeFocused();
  });
});
