import { expect, type Page } from '@playwright/test';

/** Lists of customers are read with these requests. */
export const READING = /Listen\/channel/;
/** Changes are saved with these requests. */
export const SAVING = /documents:(batchGet|commit)/;

export interface Held {
  /** Waits until the app has sent a request that is held back. */
  started: () => Promise<void>;
  /** Lets the held requests and all later ones through. */
  finish: () => Promise<void>;
  /** Lets the held requests and all later ones fail, until `repair` is called. */
  fail: () => void;
  repair: () => Promise<void>;
}

/**
 * Holds back requests, as a slow connection does. With `'reply'`, the database already handles
 * them, and only the answer is late.
 */
export const hold = async (
  page: Page,
  address: RegExp,
  part: 'request' | 'reply' = 'request',
  /** Requests for which this gives true are not held back. */
  letThrough: (url: string) => boolean = () => false,
): Promise<Held> => {
  const end = Promise.withResolvers<'finish' | 'fail'>();
  let ended = false;
  let failing = false;
  let waiting = 0;
  const settle = (how: 'finish' | 'fail') => {
    ended = true;
    failing = how === 'fail';
    end.resolve(how);
  };
  await page.route(address, async (route) => {
    if (failing) return route.abort('internetdisconnected');
    // The other methods ask for permission or listen for answers.
    if (ended || route.request().method() !== 'POST') return route.continue();
    if (letThrough(route.request().url())) return route.continue();
    const response = part === 'reply' ? await route.fetch() : undefined;
    waiting += 1;
    if ((await end.promise) === 'fail') return route.abort('internetdisconnected');
    return response ? route.fulfill({ response }) : route.continue();
  });
  return {
    started: () => expect.poll(() => waiting).toBeGreaterThan(0),
    finish: async () => {
      settle('finish');
      // Long enough for a late answer to arrive and, if there is a mistake, to change the screen.
      await page.waitForTimeout(1500);
    },
    fail: () => settle('fail'),
    repair: () => page.unroute(address),
  };
};

/** The Firestore library asks for this picture after a lost connection. It stays blocked. */
export const expectOnlyConnectionCheck = (outsideRequests: string[]) => {
  const others = outsideRequests
    .splice(0)
    .filter((url) => !url.startsWith('https://www.google.com/images/cleardot.gif?'));
  expect(others).toEqual([]);
};

/** Presses a button with the keyboard, also one that is waiting. It must keep the focus. */
export const pressWithKeyboard = async (page: Page, name: string) => {
  const button = page.getByRole('button', { name, exact: true });
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(button).toBeFocused();
};
