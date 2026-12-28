import type { Page } from '@playwright/test';
import { FIRESTORE } from '../support/emulators.ts';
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
  const message = 'Quota exceeded for ana@example.com';
  /** Collects what the browser console shows from now on. */
  const watchConsole = (page: Page) => {
    const lines: string[] = [];
    page.on('console', (line) => lines.push(line.text()));
    page.on('pageerror', (error) => lines.push(String(error)));
    return lines;
  };
  /** Replaces Firestore's answers, in its own format, so that the library really reads them. */
  const answerWith = (page: Page, answer: (targetId: number) => object) => {
    let targetId = 0;
    return page.route(`http://${FIRESTORE.host}:${FIRESTORE.port}/**`, async (route) => {
      const request = route.request();
      const sent = decodeURIComponent(request.postData() ?? '');
      targetId ||= Number(/"targetId":(\d+)/.exec(sent)?.[1] ?? 0);
      if (request.method() !== 'GET') return route.continue();
      const body = JSON.stringify([[1, [answer(targetId)]]]);
      await route.fulfill({
        headers: {
          'access-control-allow-origin': new URL(page.url()).origin,
          'access-control-allow-credentials': 'true',
          'content-type': 'text/plain',
        },
        body: `${body.length}\n${body}`,
      });
    });
  };

  test('AC-4, AC-6: a refused read is explained without the address', async ({ page }) => {
    await signIn(page);
    const lines = watchConsole(page);
    await answerWith(page, (targetId) => ({
      targetChange: {
        targetChangeType: 'REMOVE',
        targetIds: [targetId],
        cause: { code: 8, message },
      },
    }));
    await page.reload();
    await expect(page.getByRole('alert')).toHaveText(
      "Today's free limit is used up. Please try again tomorrow. Nothing was charged.",
    );
    await expect(page.locator('body')).not.toContainText('ana@example.com');
    expect(lines.join('\n')).not.toMatch(/(ana|owner)@example\.com/);
  });

  test('AC-6: the library does not write a refused connection to the console', async ({ page }) => {
    await signIn(page);
    const lines = watchConsole(page);
    await answerWith(page, () => ({
      error: { code: 429, status: 'RESOURCE_EXHAUSTED', message },
    }));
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
