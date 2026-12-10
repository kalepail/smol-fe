import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

const fixture = readFileSync(new URL('../fixtures/tone.mp3', import.meta.url));
const api = 'http://127.0.0.1:4329';
const OWNER_CONTRACT = 'CFIXTUREUSER0000000000000000000000000000000000000000000001';

function fakeSmolJwt() {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ sub: OWNER_CONTRACT, key: 'fixture-key-1', exp: Math.floor(Date.now() / 1000) + 3600 })
  ).toString('base64url');
  return `${header}.${payload}.sig`;
}

async function interceptAudio(page: Page, body: Buffer = fixture) {
  await page.route('**/song/*.mp3', async (route) => {
    const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? '');
    const headers = { 'accept-ranges': 'bytes' };
    if (!range) {
      await route.fulfill({ headers, body, contentType: 'audio/mpeg' });
      return;
    }
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
    await route.fulfill({
      status: 206,
      headers: { ...headers, 'content-range': `bytes ${start}-${end}/${body.length}` },
      body: body.subarray(start, end + 1),
      contentType: 'audio/mpeg',
    });
  });
}

async function setRangeValue(slider: Locator, value: number, commit = true) {
  await slider.evaluate((el, args) => {
    const input = el as HTMLInputElement;
    input.value = String(args.value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    if (args.commit) {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }, { value, commit });
}

test('desktop dock volume, mute/unmute, burst-free unmute ordering, keyboard, persistence, and sheet sync', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await interceptAudio(page);

  // Record the exact order of audio.volume and audio.muted writes to verify no burst on unmute.
  await page.addInitScript(() => {
    const writes: { prop: 'volume' | 'muted'; value: number | boolean }[] = [];
    (window as unknown as { __volumeWrites: typeof writes }).__volumeWrites = writes;
    const volDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'volume')!;
    const mutedDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'muted')!;
    Object.defineProperty(HTMLMediaElement.prototype, 'volume', {
      configurable: true,
      get() {
        return volDesc.get!.call(this);
      },
      set(v: number) {
        if ((this as HTMLElement).isConnected) writes.push({ prop: 'volume', value: v });
        volDesc.set!.call(this, v);
      },
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'muted', {
      configurable: true,
      get() {
        return mutedDesc.get!.call(this);
      },
      set(v: boolean) {
        if ((this as HTMLElement).isConnected) writes.push({ prop: 'muted', value: v });
        mutedDesc.set!.call(this, v);
      },
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Play First Track' }).click();

  const dock = page.getByRole('region', { name: 'Audio player' });
  await expect(dock).toBeVisible();

  // Inner desktop dock row stays strictly 72px (outer section adds 1px border-t = 73px) and keeps a single status region.
  const dockMetrics = await dock.evaluate((el) => ({
    rowHeight: Math.round(el.firstElementChild!.getBoundingClientRect().height),
    outerHeight: Math.round(el.getBoundingClientRect().height),
  }));
  expect(dockMetrics.rowHeight).toBe(72);
  expect(dockMetrics.outerHeight).toBe(73);
  await expect(dock.getByRole('status')).toHaveCount(1);

  const muteBtn = dock.getByRole('button', { name: 'Mute', exact: true });
  const slider = dock.getByRole('slider', { name: 'Playback volume' });
  await expect(muteBtn).toBeVisible();
  await expect(slider).toBeVisible();
  await expect(muteBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(slider).toHaveValue('100');
  await expect(slider).toHaveAttribute('aria-valuetext', '100%');

  // Touch target >= 44x44px
  const btnBox = await muteBtn.boundingBox();
  expect(btnBox!.width).toBeGreaterThanOrEqual(43.5);
  expect(btnBox!.height).toBeGreaterThanOrEqual(43.5);

  // Dragging (input only) updates live audio without writing localStorage yet
  await setRangeValue(slider, 40, false);
  await expect(slider).toHaveValue('40');
  expect(await page.evaluate(() => document.querySelector('audio')!.volume)).toBeCloseTo(0.4, 2);
  expect(await page.evaluate(() => localStorage.getItem('smol:volume'))).toBeNull();

  // Committing (change) persists to localStorage
  await setRangeValue(slider, 27, true);
  await expect(slider).toHaveValue('27');
  await expect(slider).toHaveAttribute('aria-valuetext', '27%');
  expect(await page.evaluate(() => document.querySelector('audio')!.volume)).toBeCloseTo(0.27, 2);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('smol:volume')!))).toMatchObject({
    volume: 0.27,
    muted: false,
    lastNonZeroVolume: 0.27,
  });

  // Mute -> Unmute restores 27%
  await muteBtn.click();
  const unmuteBtn = dock.getByRole('button', { name: 'Unmute', exact: true });
  await expect(unmuteBtn).toBeVisible();
  await expect(unmuteBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(slider).toHaveValue('0');
  await expect(slider).toHaveAttribute('aria-valuetext', 'Muted');
  expect(await page.evaluate(() => document.querySelector('audio')!.muted)).toBe(true);

  // Reload preserves muted state + remembered 27%
  await page.reload();
  await page.getByRole('button', { name: 'Play First Track' }).click();
  await expect(dock.getByRole('button', { name: 'Unmute', exact: true })).toBeVisible();
  await expect(dock.getByRole('slider', { name: 'Playback volume' })).toHaveValue('0');
  expect(await page.evaluate(() => document.querySelector('audio')!.muted)).toBe(true);

  // Clear write log, then unmute: volume must be set BEFORE muted=false
  await page.evaluate(() => {
    (window as unknown as { __volumeWrites: unknown[] }).__volumeWrites.length = 0;
  });
  await dock.getByRole('button', { name: 'Unmute', exact: true }).click();
  await expect(dock.getByRole('button', { name: 'Mute', exact: true })).toBeVisible();
  await expect(dock.getByRole('slider', { name: 'Playback volume' })).toHaveValue('27');
  const unmuteWrites = await page.evaluate(
    () => (window as unknown as { __volumeWrites: { prop: string; value: number | boolean }[] }).__volumeWrites
  );
  const volIdx = unmuteWrites.findIndex((w) => w.prop === 'volume' && Math.abs((w.value as number) - 0.27) < 0.001);
  const unmuteIdx = unmuteWrites.findIndex((w) => w.prop === 'muted' && w.value === false);
  expect(volIdx).toBeGreaterThanOrEqual(0);
  expect(unmuteIdx).toBeGreaterThan(volIdx);

  // Drag to 0 mutes; drag up to 18% immediately unmutes with volume applied before muted=false
  const activeSlider = dock.getByRole('slider', { name: 'Playback volume' });
  await setRangeValue(activeSlider, 0, true);
  await expect(dock.getByRole('button', { name: 'Unmute', exact: true })).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { __volumeWrites: unknown[] }).__volumeWrites.length = 0;
  });
  await setRangeValue(activeSlider, 18, false);
  await expect(dock.getByRole('button', { name: 'Mute', exact: true })).toBeVisible();
  await expect(activeSlider).toHaveValue('18');
  const dragUpWrites = await page.evaluate(
    () => (window as unknown as { __volumeWrites: { prop: string; value: number | boolean }[] }).__volumeWrites
  );
  const dragVolIdx = dragUpWrites.findIndex((w) => w.prop === 'volume' && Math.abs((w.value as number) - 0.18) < 0.001);
  const dragUnmuteIdx = dragUpWrites.findIndex((w) => w.prop === 'muted' && w.value === false);
  expect(dragVolIdx).toBeGreaterThanOrEqual(0);
  expect(dragUnmuteIdx).toBeGreaterThan(dragVolIdx);

  // Keyboard arrow adjustment works
  await activeSlider.focus();
  await page.keyboard.press('ArrowRight');
  await expect(activeSlider).toHaveValue('19');

  // Open NowPlayingSheet on desktop: syncs with dock and dragging slider out to backdrop keeps sheet open
  await dock.getByRole('button', { name: 'Expand player', exact: true }).click();
  const sheet = page.locator('dialog[open]');
  await expect(sheet.getByRole('heading', { name: 'Now playing' })).toBeVisible();
  const sheetSlider = sheet.getByRole('slider', { name: 'Playback volume' });
  await expect(sheetSlider).toHaveValue('19');
  const box = (await sheetSlider.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(10, 10);
  await page.mouse.up();
  await expect(sheet).toBeVisible();
});

test('volume survives track switches, take swaps, error recovery, and Astro navigation on the single audio element', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });

  let allowAlternate = false;
  await page.route('**/song/*.mp3', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (!allowAlternate && path.includes('/alternate')) {
      await route.fulfill({ status: 503 });
      return;
    }
    await route.fulfill({
      headers: { 'accept-ranges': 'bytes' },
      body: fixture,
      contentType: 'audio/mpeg',
    });
  });

  await page.addInitScript(() => {
    document.addEventListener('playing', (event) => {
      const el = event.target;
      if (el instanceof HTMLAudioElement) {
        (window as unknown as { __origAudio?: HTMLAudioElement }).__origAudio ??= el;
      }
    }, true);
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Play First Track' }).click();
  const dock = page.getByRole('region', { name: 'Audio player' });
  const slider = dock.getByRole('slider', { name: 'Playback volume' });
  await setRangeValue(slider, 35, true);

  const checkAudioState = async () =>
    page.evaluate(() => {
      const a = document.querySelector('audio')!;
      return {
        sameElement: a === (window as unknown as { __origAudio?: HTMLAudioElement }).__origAudio,
        volume: Math.round(a.volume * 100),
        muted: a.muted,
      };
    });

  await expect.poll(checkAudioState).toEqual({ sameElement: true, volume: 35, muted: false });

  // Next track
  await dock.getByRole('button', { name: 'Next track', exact: true }).click();
  await expect.poll(checkAudioState).toEqual({ sameElement: true, volume: 35, muted: false });
  await expect(slider).toHaveValue('35');

  // Navigate to song detail -> play take 1 -> trigger failure on take 2 -> retry
  await page.locator('a[href="/first-smol"]').first().click();
  await expect(page).toHaveURL('/first-smol');
  await page.getByRole('button', { name: 'Play take 1' }).click();
  await expect.poll(checkAudioState).toEqual({ sameElement: true, volume: 35, muted: false });

  await page.getByRole('button', { name: 'Play take 2' }).click();
  await expect(dock.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  await expect(dock.getByRole('status')).toHaveText('Playback couldn’t continue.');
  allowAlternate = true;
  await dock.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect.poll(checkAudioState).toEqual({ sameElement: true, volume: 35, muted: false });
  await expect(slider).toHaveValue('35');
});

test('hostile localStorage payloads and SecurityError/QuotaExceededError fail safely', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await interceptAudio(page);
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  // Case 1: Hostile JSON with muted: true and invalid volume -> starts muted, unmutes to 50%
  await page.addInitScript(() => {
    try {
      localStorage.setItem('smol:volume', '{"muted":true,"volume":"bad"}');
    } catch {
      // ignore
    }
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Play First Track' }).click();
  const dock = page.getByRole('region', { name: 'Audio player' });
  await expect(dock.getByRole('button', { name: 'Unmute', exact: true })).toBeVisible();
  await dock.getByRole('button', { name: 'Unmute', exact: true }).click();
  await expect(dock.getByRole('slider', { name: 'Playback volume' })).toHaveValue('50');
  expect(await page.evaluate(() => document.querySelector('audio')!.volume)).toBeCloseTo(0.5, 2);

  // Case 2: Blocked localStorage getter (SecurityError)
  const blockedContext = await page.context().browser()!.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const blockedPage = await blockedContext.newPage();
  const blockedErrors: string[] = [];
  blockedPage.on('pageerror', (err) => blockedErrors.push(err.message));
  await interceptAudio(blockedPage);
  await blockedPage.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('Blocked storage', 'SecurityError');
      },
    });
  });
  await blockedPage.goto('/');
  await blockedPage.getByRole('button', { name: 'Play First Track' }).click();
  const blockedSlider = blockedPage.getByRole('region', { name: 'Audio player' }).getByRole('slider', {
    name: 'Playback volume',
  });
  await expect(blockedSlider).toHaveValue('100');
  await setRangeValue(blockedSlider, 60, true);
  expect(await blockedPage.evaluate(() => document.querySelector('audio')!.volume)).toBeCloseTo(0.6, 2);
  expect(blockedErrors).toEqual([]);
  await blockedContext.close();

  // Case 3: QuotaExceededError on setItem
  const quotaContext = await page.context().browser()!.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const quotaPage = await quotaContext.newPage();
  const quotaErrors: string[] = [];
  quotaPage.on('pageerror', (err) => quotaErrors.push(err.message));
  await interceptAudio(quotaPage);
  await quotaPage.addInitScript(() => {
    Storage.prototype.setItem = function () {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    };
  });
  await quotaPage.goto('/');
  await quotaPage.getByRole('button', { name: 'Play First Track' }).click();
  const quotaSlider = quotaPage.getByRole('region', { name: 'Audio player' }).getByRole('slider', {
    name: 'Playback volume',
  });
  await setRangeValue(quotaSlider, 45, true);
  expect(await quotaPage.evaluate(() => document.querySelector('audio')!.volume)).toBeCloseTo(0.45, 2);
  expect(quotaErrors).toEqual([]);
  await quotaContext.close();

  expect(pageErrors).toEqual([]);
});

test('iOS Safari read-only volume and Safari 26 :volume-locked omit slider and keep working mute + helper text', async ({
  page,
}) => {
  await interceptAudio(page);

  // Classic iOS Safari: volume always reads 1 and ignores writes
  await page.addInitScript(() => {
    Object.defineProperty(HTMLMediaElement.prototype, 'volume', {
      configurable: true,
      get() {
        return 1;
      },
      set() {
        // Read-only no-op on iOS Safari
      },
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Play First Track' }).tap();
  const dock = page.getByRole('region', { name: 'Audio player' });
  await dock.getByRole('button', { name: 'Open now playing for First Track' }).tap();

  const sheet = page.locator('dialog[open]');
  await expect(sheet.getByRole('slider', { name: 'Playback volume' })).toHaveCount(0);
  await expect(sheet.getByText('Use your device’s volume buttons')).toBeVisible();
  const muteBtn = sheet.getByRole('button', { name: 'Mute', exact: true });
  await expect(muteBtn).toBeVisible();
  const box = (await muteBtn.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(43.5);
  expect(box.height).toBeGreaterThanOrEqual(43.5);

  await muteBtn.tap();
  await expect(sheet.getByRole('button', { name: 'Unmute', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.querySelector('audio')!.muted)).toBe(true);

  // Safari 26 :volume-locked pseudo-class even when volume property appears writable
  const lockedContext = await page.context().browser()!.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const lockedPage = await lockedContext.newPage();
  await interceptAudio(lockedPage);
  await lockedPage.addInitScript(() => {
    const origMatches = Element.prototype.matches;
    Element.prototype.matches = function (selector: string) {
      if (selector === ':volume-locked') return true;
      return origMatches.call(this, selector);
    };
  });
  await lockedPage.goto('/');
  await lockedPage.getByRole('button', { name: 'Play First Track' }).click();
  const lockedDock = lockedPage.getByRole('region', { name: 'Audio player' });
  await expect(lockedDock.getByRole('button', { name: 'Mute', exact: true })).toBeVisible();
  await expect(lockedDock.getByRole('slider', { name: 'Playback volume' })).toHaveCount(0);
  await lockedDock.getByRole('button', { name: 'Expand player', exact: true }).click();
  const lockedSheet = lockedPage.locator('dialog[open]');
  await expect(lockedSheet.getByRole('slider', { name: 'Playback volume' })).toHaveCount(0);
  await expect(lockedSheet.getByText('Use your device’s volume buttons')).toBeVisible();
  await lockedContext.close();

  // Probe restore failure (ignored restore & thrown restore on the dock audio element) suppresses slider
  for (const mode of ['ignored', 'thrown'] as const) {
    const restoreContext = await page.context().browser()!.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const restorePage = await restoreContext.newPage();
    await interceptAudio(restorePage);
    await restorePage.addInitScript((restoreMode) => {
      const volDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'volume')!;
      const writeCounts = new WeakMap<HTMLMediaElement, number>();
      Object.defineProperty(HTMLMediaElement.prototype, 'volume', {
        configurable: true,
        get() {
          return volDesc.get!.call(this);
        },
        set(v: number) {
          if ((this as HTMLElement).isConnected) {
            const count = (writeCounts.get(this) ?? 0) + 1;
            writeCounts.set(this, count);
            if (count === 2) {
              if (restoreMode === 'thrown') throw new Error('Restore failed');
              return; // ignored restore
            }
          }
          volDesc.set!.call(this, v);
        },
      });
    }, mode);
    await restorePage.goto('/');
    await restorePage.getByRole('button', { name: 'Play First Track' }).click();
    const restoreDock = restorePage.getByRole('region', { name: 'Audio player' });
    await expect(restoreDock.getByRole('button', { name: 'Mute', exact: true })).toBeVisible();
    await expect(restoreDock.getByRole('slider', { name: 'Playback volume' })).toHaveCount(0);
    await restoreContext.close();
  }
});

test('failed gain write while muted keeps audio muted, hides slider, and requires explicit Unmute', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await interceptAudio(page);

  await page.addInitScript(() => {
    (window as unknown as { __ignoreVolumeWrites: boolean }).__ignoreVolumeWrites = false;
    const volDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'volume')!;
    Object.defineProperty(HTMLMediaElement.prototype, 'volume', {
      configurable: true,
      get() {
        if ((window as unknown as { __ignoreVolumeWrites: boolean }).__ignoreVolumeWrites && (this as HTMLElement).isConnected) {
          return 1;
        }
        return volDesc.get!.call(this);
      },
      set(v: number) {
        if ((window as unknown as { __ignoreVolumeWrites: boolean }).__ignoreVolumeWrites && (this as HTMLElement).isConnected) {
          return;
        }
        volDesc.set!.call(this, v);
      },
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Play First Track' }).click();
  const dock = page.getByRole('region', { name: 'Audio player' });
  const slider = dock.getByRole('slider', { name: 'Playback volume' });
  await expect(slider).toHaveValue('100');

  // Mute at 100%
  await dock.getByRole('button', { name: 'Mute', exact: true }).click();
  await expect(dock.getByRole('button', { name: 'Unmute', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.querySelector('audio')!.muted)).toBe(true);

  // Now the element starts ignoring volume writes (always returning 1)
  await page.evaluate(() => {
    (window as unknown as { __ignoreVolumeWrites: boolean }).__ignoreVolumeWrites = true;
  });

  // Drag slider to 18% (both input and trailing change)
  await setRangeValue(slider, 18, true);

  // Must stay muted (no sudden burst at 100%), slider disappears, saved prefs are not overwritten with 0.18
  await expect(dock.getByRole('slider', { name: 'Playback volume' })).toHaveCount(0);
  await expect(dock.getByRole('button', { name: 'Unmute', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.querySelector('audio')!.muted)).toBe(true);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('smol:volume')!))).toMatchObject({
    volume: 1,
    muted: true,
    lastNonZeroVolume: 1,
  });

  // NowPlayingSheet shows hardware-controls fallback
  await dock.getByRole('button', { name: 'Expand player', exact: true }).click();
  const sheet = page.locator('dialog[open]');
  await expect(sheet.getByRole('slider', { name: 'Playback volume' })).toHaveCount(0);
  await expect(sheet.getByText('Use your device’s volume buttons')).toBeVisible();

  // Explicit Unmute works in fallback mode
  await sheet.getByRole('button', { name: 'Unmute', exact: true }).click();
  await expect(sheet.getByRole('button', { name: 'Mute', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.querySelector('audio')!.muted)).toBe(false);
});

test('mobile PlayerDock stays untouched while NowPlayingSheet exposes full volume control without overflow', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await interceptAudio(page);

  await page.goto('/');
  await page.getByRole('button', { name: 'Play First Track' }).tap();
  const dock = page.getByRole('region', { name: 'Audio player' });
  await expect(dock).toBeVisible();

  // Mobile dock has no visible volume controls
  await expect(dock.getByRole('slider', { name: 'Playback volume' })).toBeHidden();
  await expect(dock.getByRole('button', { name: /^(Mute|Unmute)$/ })).toBeHidden();

  // Open NowPlayingSheet -> full slider + mute button + tabular percentage readout
  await dock.getByRole('button', { name: 'Open now playing for First Track' }).tap();
  const sheet = page.locator('dialog[open]');
  const slider = sheet.getByRole('slider', { name: 'Playback volume' });
  const muteBtn = sheet.getByRole('button', { name: 'Mute', exact: true });
  await expect(slider).toBeVisible();
  await expect(muteBtn).toBeVisible();

  await setRangeValue(slider, 64, true);
  await expect(slider).toHaveValue('64');
  await expect(slider).toHaveAttribute('aria-valuetext', '64%');
  expect(await page.evaluate(() => document.querySelector('audio')!.volume)).toBeCloseTo(0.64, 2);

  // Zero horizontal overflow on 375px screen
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test('docked MixtapeBuilderOverlay across 1024/1100/1220/1440px has zero overlap with Seek scrubber and zero overflow', async ({
  page,
  context,
}) => {
  await interceptAudio(page);
  await context.addCookies([
    { name: 'smol_token', httpOnly: true, value: fakeSmolJwt(), url: 'http://127.0.0.1:4328' },
  ]);

  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Play First Track' }).click();
  const dock = page.getByRole('region', { name: 'Audio player' });
  await expect(dock).toBeVisible();

  // Wait for the seekable desktop scrubber to render so overlap checks test the full center column.
  const seekSlider = dock.getByRole('slider', { name: 'Seek audio' });
  await expect(seekSlider).toBeVisible();

  // Standard 1024px undocked: dock width is 1024px (>= 860px), slider + mute visible with 0 overflow
  await expect(dock.getByRole('slider', { name: 'Playback volume' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

  // Dock the mixtape builder panel (440px right sidebar)
  await page.getByRole('button', { name: /New mixtape|Mixtape draft/ }).click();
  await expect(page.locator('aside[data-mixtape-panel]')).toBeVisible();
  await expect(page.locator('html')).toHaveClass(/builder-docked/);

  const cases = [
    { viewportWidth: 1024, dockWidth: 584, expectMute: false, expectSlider: false },
    { viewportWidth: 1100, dockWidth: 660, expectMute: true, expectSlider: false },
    { viewportWidth: 1220, dockWidth: 780, expectMute: true, expectSlider: false },
    { viewportWidth: 1440, dockWidth: 1000, expectMute: true, expectSlider: true },
  ];

  for (const c of cases) {
    await page.setViewportSize({ width: c.viewportWidth, height: 900 });
    await expect(seekSlider).toBeVisible();

    const muteLocator = dock.getByRole('button', { name: /^(Mute|Unmute)$/ });
    const volumeSlider = dock.getByRole('slider', { name: 'Playback volume' });
    const lyricsBtn = dock.getByRole('button', { name: 'Lyrics', exact: true });
    const expandBtn = dock.getByRole('button', { name: 'Expand player', exact: true });

    if (c.expectMute) await expect(muteLocator).toBeVisible();
    else await expect(muteLocator).toBeHidden();

    if (c.expectSlider) await expect(volumeSlider).toBeVisible();
    else await expect(volumeSlider).toBeHidden();

    await expect(lyricsBtn).toBeVisible();
    await expect(expandBtn).toBeVisible();

    const metrics = await page.evaluate(() => {
      const dockEl = document.querySelector('#audio-player')!;
      const grid = dockEl.firstElementChild as HTMLElement;
      const [leftCol, centerCol, rightCol] = Array.from(grid.children) as HTMLElement[];
      const rect = dockEl.getBoundingClientRect();
      const leftRect = leftCol.getBoundingClientRect();
      const centerRect = centerCol.getBoundingClientRect();
      const seekEl = dockEl.querySelector('input[aria-label="Seek audio"]') as HTMLElement;
      const seekRowRect = seekEl.parentElement!.getBoundingClientRect();
      const rightControls = Array.from(
        rightCol.querySelectorAll('button, input[type="range"]')
      ).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }) as HTMLElement[];

      const rightOverlapsSeek = rightControls
        .map((el) => {
          const r = el.getBoundingClientRect();
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          const topHit = document.elementFromPoint(cx, cy);
          const hitMatches = Boolean(topHit && (el === topHit || el.contains(topHit)));
          return {
            label: el.getAttribute('aria-label') || el.tagName,
            overlapsSeekRow: r.left < seekRowRect.right - 0.5,
            overlapsCenterCol: r.left < centerRect.right - 0.5,
            hitMatches,
          };
        });

      const seekRect = seekEl.getBoundingClientRect();
      const seekCenterHit = document.elementFromPoint(
        seekRect.left + seekRect.width / 2,
        seekRect.top + seekRect.height / 2
      );

      return {
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        dockWidth: Math.round(rect.width),
        dockRowHeight: Math.round(grid.getBoundingClientRect().height),
        dockOuterHeight: Math.round(rect.height),
        dockScrollOverflow: dockEl.scrollWidth - dockEl.clientWidth,
        leftOverlapsCenter: leftRect.right > centerRect.left + 0.5,
        seekHitMatches: seekCenterHit === seekEl,
        rightOverlapsSeek,
      };
    });

    expect(metrics.overflow, `page overflow at ${c.viewportWidth}px`).toBeLessThanOrEqual(0);
    expect(metrics.dockWidth, `dock width at ${c.viewportWidth}px`).toBe(c.dockWidth);
    expect(metrics.dockRowHeight, `dock row height at ${c.viewportWidth}px`).toBe(72);
    expect(metrics.dockOuterHeight, `dock outer height at ${c.viewportWidth}px`).toBe(73);
    expect(metrics.dockScrollOverflow, `dock inner overflow at ${c.viewportWidth}px`).toBeLessThanOrEqual(0);
    expect(metrics.leftOverlapsCenter, `left/center overlap at ${c.viewportWidth}px`).toBe(false);
    expect(metrics.seekHitMatches, `Seek audio hit-test blocked at ${c.viewportWidth}px`).toBe(true);
    for (const ctrl of metrics.rightOverlapsSeek) {
      expect(ctrl.overlapsSeekRow, `${ctrl.label} overlaps Seek row at ${c.viewportWidth}px`).toBe(false);
      expect(ctrl.overlapsCenterCol, `${ctrl.label} overlaps center col at ${c.viewportWidth}px`).toBe(false);
      expect(ctrl.hitMatches, `${ctrl.label} click hit-test blocked at ${c.viewportWidth}px`).toBe(true);
    }

    // Real Playwright click hit-test on Mute when visible (and restore unmuted)
    if (c.expectMute) {
      await muteLocator.click();
      await expect(dock.getByRole('button', { name: 'Unmute', exact: true })).toBeVisible();
      await dock.getByRole('button', { name: 'Unmute', exact: true }).click();
      await expect(dock.getByRole('button', { name: 'Mute', exact: true })).toBeVisible();
    }
  }

  // At narrow 1024px docked, full volume control remains accessible via NowPlayingSheet
  await page.setViewportSize({ width: 1024, height: 900 });
  await dock.getByRole('button', { name: 'Expand player', exact: true }).click();
  const sheet = page.locator('dialog[open]');
  await expect(sheet.getByRole('slider', { name: 'Playback volume' })).toBeVisible();
});

test('volume and mute gestures cause zero regression to 4s play beacon accounting', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const rawFrames = fixture.subarray(227);
  const longFixture = Buffer.concat(Array.from({ length: 5 }, () => rawFrames));
  await interceptAudio(page, longFixture);

  const beaconRequests: { url: string; method: string; smolIdHeader: string | null }[] = [];
  await page.route('**/plays/*', async (route) => {
    const corsHeaders = {
      'Access-Control-Allow-Origin': 'http://127.0.0.1:4328',
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Smol-Id',
    };
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: corsHeaders });
      return;
    }
    beaconRequests.push({
      url: route.request().url(),
      method: route.request().method(),
      smolIdHeader: route.request().headers()['x-smol-id'] ?? null,
    });
    await route.fulfill({ status: 204, headers: corsHeaders });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Play First Track' }).click();
  const dock = page.getByRole('region', { name: 'Audio player' });
  const slider = dock.getByRole('slider', { name: 'Playback volume' });

  await expect.poll(async () => page.evaluate(() => {
    const a = document.querySelector('audio');
    return Boolean(a && !a.paused && a.currentTime > 0);
  })).toBe(true);

  // Accrue ~1.5s, adjust volume + mute, pause 2s -> still 0 beacons
  await page.waitForTimeout(1500);
  await setRangeValue(slider, 25, true);
  await dock.getByRole('button', { name: 'Mute', exact: true }).click();
  await page.evaluate(() => document.querySelector('audio')!.pause());
  await page.waitForTimeout(2000);
  expect(beaconRequests).toHaveLength(0);

  // Resume while muted -> crossing 4s cumulative playing fires exactly once
  await page.evaluate(() => document.querySelector('audio')!.play());
  await expect.poll(() => beaconRequests.length, { timeout: 7000 }).toBe(1);
  expect(beaconRequests[0]).toMatchObject({
    method: 'POST',
    url: `${api}/plays/first`,
    smolIdHeader: 'first-smol',
  });

  // Subsequent volume gestures fire zero extra beacons
  await dock.getByRole('button', { name: 'Unmute', exact: true }).click();
  await setRangeValue(slider, 80, true);
  await page.waitForTimeout(1000);
  expect(beaconRequests).toHaveLength(1);
});
