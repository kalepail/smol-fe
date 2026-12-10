import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

const fixture = readFileSync(new URL('../fixtures/tone.mp3', import.meta.url));

test.describe('Desktop pointer card overlays', () => {
  test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });

  test('homepage hides card overlays at rest, reveals Play & Share on hover, keeps active card visible, and copies song links', async ({
    context,
    page,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.route('**/song/*.mp3', async (route) => {
      await route.fulfill({
        status: 200,
        headers: { 'accept-ranges': 'bytes' },
        body: fixture,
        contentType: 'audio/mpeg',
      });
    });

    await page.goto('/');

    const firstCard = page.locator('article').filter({ hasText: 'First Track' }).first();
    const playWrap = firstCard.locator('[data-card-play]');
    const shareWrap = firstCard.locator('[data-card-share]');
    await expect(firstCard.getByRole('link', { name: 'Open First Track' })).toBeVisible();

    // At rest on pointer devices, Play and Share stay hidden so cover art is unobstructed.
    await page.mouse.move(8, 8);
    await expect(playWrap).toHaveCSS('opacity', '0');
    await expect(shareWrap).toHaveCSS('opacity', '0');

    // Hovering the card reveals both overlays cleanly.
    await firstCard.hover();
    await expect(playWrap).toHaveCSS('opacity', '1');
    await expect(shareWrap).toHaveCSS('opacity', '1');

    // Share copies the public song link.
    await firstCard.getByRole('button', { name: 'Copy link to First Track' }).click();
    const expectedUrl = new URL('/first-smol', page.url()).href;
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(expectedUrl);
    await expect(page.getByText('Song link copied.')).toBeVisible();

    // Once playing, the active card keeps its Pause/Play overlay visible even after pointer leaves.
    await firstCard.getByRole('button', { name: 'Play First Track' }).click();
    await page.mouse.move(8, 8);
    await expect(playWrap).toHaveCSS('opacity', '1');
    await expect(shareWrap).toHaveCSS('opacity', '0');

    await page.getByRole('contentinfo').getByRole('link', { name: 'About', exact: true }).click();
    await expect(page).toHaveURL(/\/about$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('AI songs, mixtapes, and onchain tracks on Stellar');
  });
});

test('touch homepage keeps a 44px Play target visible and hides cover Share clutter', async ({ page }) => {
  await page.goto('/');

  const firstCard = page.locator('article').filter({ hasText: 'First Track' }).first();
  const playWrap = firstCard.locator('[data-card-play]');
  const shareWrap = firstCard.locator('[data-card-share]');

  await expect(playWrap).toBeVisible();
  await expect(playWrap).toHaveCSS('opacity', '1');
  await expect(shareWrap).toBeHidden();

  const box = await firstCard.getByRole('button', { name: 'Play First Track' }).boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(box!.height).toBeGreaterThanOrEqual(44);
});
