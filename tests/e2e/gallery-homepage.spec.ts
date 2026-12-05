import { expect, test } from '@playwright/test';

test('homepage leads directly with the feed, supports copying a public song link, and links to /about in the footer', async ({
  context,
  page,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');

  await expect(page.getByRole('link', { name: 'Open First Track' })).toBeVisible();
  await page.getByRole('button', { name: 'Copy link to First Track' }).click();

  const expectedUrl = new URL('/first-smol', page.url()).href;
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(expectedUrl);
  await expect(page.getByText('Song link copied.')).toBeVisible();

  await page.getByRole('contentinfo').getByRole('link', { name: 'About', exact: true }).click();
  await expect(page).toHaveURL(/\/about$/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('AI songs, mixtapes, and onchain tracks on Stellar');
});
