import type { Page } from '@playwright/test';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import { expect, test } from './support/test.ts';

const OWNER = 'owner@example.com';
const STRANGER = 'stranger@example.com';
const NO_ACCESS = 'This account does not have access';

const addressField = (page: Page) => page.getByLabel('Email address');
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const signIn = async (page: Page, address: string) => {
  await addressField(page).fill(address);
  await button(page, 'Sign in for testing').click();
};
const expectSignInPage = async (page: Page) => {
  await expect(addressField(page)).toBeVisible();
  await expect(page.getByText('Signed in as')).toHaveCount(0);
  await expect(button(page, 'Sign out')).toHaveCount(0);
};
const expectNoAccess = async (page: Page) => {
  await expect(page.getByText(NO_ACCESS)).toBeVisible();
  await expect(page.getByText('Signed in as')).toHaveCount(0);
  await expect(page.getByRole('button')).toHaveText(['Use another account']);
};

test('AC-4: an approved account opens the panel and signs out', async ({ page }) => {
  await page.goto('/');
  await expectSignInPage(page);
  await signIn(page, OWNER);
  await expect(page.getByText(`Signed in as ${OWNER}`)).toBeVisible();
  await expect(addressField(page)).toHaveCount(0);

  await button(page, 'Sign out').click();
  await expectSignInPage(page);
  await page.reload();
  await expectSignInPage(page);
});

test('AC-4: capital letters work, and the account stays signed in after a reload', async ({
  page,
}) => {
  await page.goto('/');
  await signIn(page, 'OWNER@Example.COM');
  await expect(page.getByText(`Signed in as ${OWNER}`)).toBeVisible();
  await page.reload();
  await expect(page.getByText(`Signed in as ${OWNER}`)).toBeVisible();
});

test('AC-5: another account sees no panel and can switch accounts', async ({ page }) => {
  await page.goto('/');
  await signIn(page, STRANGER);
  await expectNoAccess(page);
  await page.reload();
  await expectNoAccess(page);

  await button(page, 'Use another account').click();
  await expectSignInPage(page);
  await signIn(page, OWNER);
  await expect(page.getByText(`Signed in as ${OWNER}`)).toBeVisible();
});

test('AC-5: an account loses the panel when its approval is removed', async ({ page }) => {
  await page.goto('/');
  await signIn(page, OWNER);
  await expect(page.getByText(`Signed in as ${OWNER}`)).toBeVisible();

  const removed = await fetch(
    `http://${FIRESTORE.host}:${FIRESTORE.port}/v1/projects/${PROJECT_ID}/databases/(default)/documents/allowedUsers/${OWNER}`,
    { method: 'DELETE', headers: { Authorization: 'Bearer owner' } },
  );
  expect(removed.status).toBe(200);
  await page.reload();
  await expectNoAccess(page);
});

test('a lost connection while signing in is explained, and trying again works', async ({
  page,
}) => {
  await page.goto('/');
  await expectSignInPage(page);
  await page.context().setOffline(true);
  await signIn(page, OWNER);
  await expect(page.getByRole('alert')).toContainText('Signing in did not work');
  await expectSignInPage(page);

  await page.context().setOffline(false);
  await button(page, 'Sign in for testing').click();
  await expect(page.getByText(`Signed in as ${OWNER}`)).toBeVisible();
});

test('no panel is shown while the approval cannot be checked', async ({
  page,
  outsideRequests,
}) => {
  await page.goto('/');
  await signIn(page, OWNER);
  await expect(page.getByText(`Signed in as ${OWNER}`)).toBeVisible();

  const database = `http://${FIRESTORE.host}:${FIRESTORE.port}/**`;
  await page.route(database, (route) => route.abort('internetdisconnected'));
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('could not be reached', { timeout: 20_000 });
  await expect(page.getByText('Signed in as')).toHaveCount(0);

  await page.unroute(database);
  await button(page, 'Try again').click();
  await expect(page.getByText(`Signed in as ${OWNER}`)).toBeVisible({ timeout: 20_000 });

  // After a lost connection, the Firestore library itself asks Google for this empty picture to
  // see whether the internet works. It stays blocked. Any other address still fails the test.
  const others = outsideRequests
    .splice(0)
    .filter((url) => !url.startsWith('https://www.google.com/images/cleardot.gif?'));
  expect(others).toEqual([]);
});
