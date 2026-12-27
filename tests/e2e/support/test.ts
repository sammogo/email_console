import { test as base } from '@playwright/test';
import { isLocalHost } from '../../../harness/lib/block-internet.ts';
import { resetEmulators } from '../../support/emulators.ts';

interface Fixtures {
  cleanData: void;
  /** Addresses outside this computer that the page tried to use. They are always blocked. */
  outsideRequests: string[];
}

/** Use this instead of Playwright's own "test". It resets data and blocks the internet. */
export const test = base.extend<Fixtures>({
  cleanData: [
    async ({ context: _context }, use) => {
      await resetEmulators();
      await use();
    },
    { auto: true },
  ],
  outsideRequests: [
    async ({ context }, use) => {
      const outside: string[] = [];
      await context.route(
        (url) => url.protocol.startsWith('http') && !isLocalHost(url.hostname),
        async (route) => {
          outside.push(route.request().url());
          await route.abort('blockedbyclient');
        },
      );
      await use(outside);
      if (outside.length > 0) {
        throw new Error(`The page tried to contact: ${outside.join(', ')}`);
      }
    },
    { auto: true },
  ],
});

export { expect } from '@playwright/test';
