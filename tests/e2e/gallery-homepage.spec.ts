import { expect, test } from '@playwright/test';

test('visitors can jump to the gallery and copy a public song link', async ({ context, page }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');

  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Where cover art meets music');
  await page.getByRole('link', { name: 'Explore the gallery', exact: true }).click();
  await expect(page).toHaveURL(/\/#gallery$/);

  const gallery = page.locator('#gallery');
  await expect(gallery.getByRole('link', { name: 'Open First Track' })).toBeVisible();
  await gallery.getByRole('button', { name: 'Copy link to First Track' }).click();

  const expectedUrl = new URL('/first-smol', page.url()).href;
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(expectedUrl);
  await expect(page.getByText('Song link copied.')).toBeVisible();
});
