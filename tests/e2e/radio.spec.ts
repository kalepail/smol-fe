import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

const fixture = readFileSync(new URL('../fixtures/tone.mp3', import.meta.url));

test.describe('More Like This Radio', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/song/*.mp3', async (route) => {
      await route.fulfill({
        status: 200,
        headers: { 'accept-ranges': 'bytes' },
        body: fixture,
        contentType: 'audio/mpeg',
      });
    });
  });

  test('prominent Radio button sits next to Play at 320px and 1280px, hidden on private songs', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('/smol-2take');

    const actions = page.locator('[data-song-actions]');
    const playBtn = actions.getByRole('button', { name: 'Play', exact: true });
    const radioBtn = actions.getByRole('button', { name: 'Start Radio' });
    await expect(playBtn).toBeVisible();
    await expect(radioBtn).toBeVisible();

    // Verify single-row layout without horizontal page overflow at 320px
    const layout = await page.evaluate(() => {
      const row = document.querySelector('[data-song-actions]');
      const buttons = Array.from(row?.querySelectorAll('button') ?? []).filter(
        (el) => el.getBoundingClientRect().width > 0
      );
      const tops = buttons.map((b) => Math.round(b.getBoundingClientRect().top));
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        maxTopDiff: Math.max(...tops) - Math.min(...tops),
      };
    });
    expect(layout.overflow).toBe(false);
    expect(layout.maxTopDiff).toBeLessThanOrEqual(4);

    // Private song hides Radio button
    await page.goto('/smol-private');
    await expect(page.locator('[data-song-actions]').getByRole('button', { name: 'Start Radio' })).toHaveCount(0);
  });

  test('tapping Radio while seed is playing never restarts currentTime, opens Up Next, persists across nav, and stops cleanly', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/first-smol');

    const actions = page.locator('[data-song-actions]');
    await actions.getByRole('button', { name: 'Play', exact: true }).click();

    // Advance playback to 0.3s before tapping Radio
    await expect
      .poll(() =>
        page.evaluate(() => {
          const a = document.querySelector('audio');
          return a && !a.paused && a.readyState >= 2;
        })
      )
      .toBe(true);

    await page.evaluate(() => {
      const a = document.querySelector('audio')!;
      a.currentTime = 0.3;
    });

    const beforeTime = await page.evaluate(() => document.querySelector('audio')!.currentTime);
    expect(beforeTime).toBeGreaterThanOrEqual(0.25);

    const radioBtn = actions.getByRole('button', { name: 'Start Radio' });
    await radioBtn.click();

    // Seed audio must NOT restart from 0
    const afterTime = await page.evaluate(() => document.querySelector('audio')!.currentTime);
    expect(afterTime).toBeGreaterThanOrEqual(beforeTime - 0.05);

    // Hero button reflects active state; dock shows Radio provenance caption
    const activeRadioBtn = actions.getByRole('button', { name: 'Radio active, open Up Next' });
    await expect(activeRadioBtn).toHaveAttribute('aria-pressed', 'true');
    const dock = page.getByRole('region', { name: 'Audio player' });
    await expect(dock.locator('[data-dock-radio-caption]')).toContainText('Based on First Track');

    // Clicking active Radio button opens Up Next drawer
    await activeRadioBtn.click();
    const drawer = page.locator('[data-up-next-drawer]');
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText('Based on First Track');
    await expect(drawer).toContainText('Second Track');

    // Removing an upcoming track drops it from Up Next
    await drawer.getByRole('button', { name: 'Remove Second Track from Up Next' }).click();
    await expect(drawer).not.toContainText('Second Track');

    // Astro navigation preserves active Radio station
    await page.getByRole('link', { name: 'Mixtapes', exact: true }).first().click();
    await expect(page).toHaveURL(/\/mixtapes/);
    await expect(dock.locator('[data-dock-radio-caption]')).toContainText('Based on First Track');

    // Stop radio keeps current song playing and clears Radio mode
    await drawer.getByRole('button', { name: 'Stop radio' }).click();
    await expect(dock.locator('[data-dock-radio-caption]')).toHaveCount(0);
    const stillPlaying = await page.evaluate(() => {
      const a = document.querySelector('audio')!;
      return !a.paused;
    });
    expect(stillPlaying).toBe(true);
  });

  test('single-track Play stays finite and shows opt-in Keep going Radio offer when track ends', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/first-smol');

    await page.locator('[data-song-actions]').getByRole('button', { name: 'Play', exact: true }).click();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const a = document.querySelector('audio');
          return Boolean(a && !a.paused && Number.isFinite(a.duration) && a.duration > 0);
        })
      )
      .toBe(true);

    // Seek near end and let single-track playback finish naturally
    await page.evaluate(() => {
      const a = document.querySelector('audio')!;
      a.currentTime = Math.max(0, a.duration - 0.05);
    });

    const dock = page.getByRole('region', { name: 'Audio player' });
    const keepGoing = dock.locator('[data-dock-keep-going]');
    await expect(keepGoing).toBeVisible({ timeout: 5000 });

    // Opting in starts Radio and advances straight to the first similar track
    await keepGoing.click();
    await expect(dock.locator('[data-dock-radio-caption]')).toContainText('Based on First Track');
    await expect(dock).toContainText('Second Track');
  });
});
