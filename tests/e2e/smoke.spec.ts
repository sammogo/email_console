import { expect, test } from './support/test.ts';

test('the admin panel opens and fits the screen', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Email Console' })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test('the unsubscribe page opens', async ({ page }) => {
  await page.goto('/unsubscribe.html');
  await expect(page.getByRole('heading', { name: 'Unsubscribe' })).toBeVisible();
});

test('requests to the internet are blocked and noticed', async ({ page, outsideRequests }) => {
  await page.goto('/');
  const result = await page.evaluate(() =>
    fetch('https://example.com/').then(
      () => 'reached',
      () => 'blocked',
    ),
  );
  expect(result).toBe('blocked');
  // Taking the address off the list stops the automatic failure for this test only.
  expect(outsideRequests.splice(0)).toEqual(['https://example.com/']);
});
