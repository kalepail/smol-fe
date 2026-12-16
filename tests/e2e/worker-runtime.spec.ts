// Built-Worker smoke test (playwright.worker.config.ts only; `pnpm test:e2e` ignores this file):
// the production `astro build` in workerd, Workers Static Assets + public/_headers, and SSR data
// over the real SMOL_API service binding (stubbed smol-workflow -> tests/fixtures/api.mjs).
import { readdirSync, readFileSync } from 'node:fs';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const FIXTURE_API = 'http://127.0.0.1:4339';
const PUBLIC_SONG = '/025d00727202437e4a2cba22ed3e0b9a5e39daaa09ed7fc550e6b0ff742f00eb';

const bindingRequests = async (request: APIRequestContext): Promise<string[]> =>
  (await request.get(`${FIXTURE_API}/__binding-requests`)).json();

/** The production client calls https://api.smol.xyz: serve it from the fixture API instead. */
async function browserApiCalls(page: Page): Promise<string[]> {
  const calls: string[] = [];
  await page.route('https://api.smol.xyz/**', async (route) => {
    const url = new URL(route.request().url());
    calls.push(url.pathname);
    const fixtureUrl = `${FIXTURE_API}${url.pathname}${url.search}`;
    // Local Worker cookies belong to 127.0.0.1 while the browser API URL is smol.xyz.
    if (url.pathname === '/session') {
      const token = (await page.context().cookies(fixtureUrl)).find((cookie) => cookie.name === 'smol_token');
      await route.fulfill({ response: await route.fetch({
        url: fixtureUrl,
        headers: { ...route.request().headers(), cookie: token ? `smol_token=${token.value}` : '' },
      }) });
      return;
    }
    await route.fulfill({ response: await route.fetch({ url: fixtureUrl }) });
  });
  return calls;
}

test('/ is full SSR HTML; hashed /_astro JS is served immutable by Static Assets', async ({ request }) => {
  const home = await request.get('/');
  expect(home.status()).toBe(200);
  expect(home.headers()['referrer-policy']).toBe('strict-origin-when-cross-origin');
  expect(home.headers()['x-content-type-options']).toBe('nosniff');
  expect(home.headers()['content-type']).toContain('text/html');
  expect(home.headers()['content-security-policy']).toContain("frame-ancestors 'self'");
  const html = await home.text();
  expect(html).toMatch(/^<!DOCTYPE html>/i);
  expect(html).toContain('<meta name="robots" content="noindex, nofollow"');
  expect(html).toContain('<meta property="og:description" content="Generate AI songs with cover art, build mixtapes, and collect onchain tracks with a Stellar passkey wallet on SMOL."');
  const scripts = [...new Set(html.match(/\/_astro\/[\w.-]+\.js/g))];
  expect(scripts.length).toBeGreaterThan(0);
  for (const script of scripts) {
    const asset = await request.get(script);
    expect(asset.status(), script).toBe(200);
    expect(asset.headers()['content-type'], script).toContain('javascript');
    expect(asset.headers()['cache-control'], script).toContain('immutable');
  }
});

test('AASA serves both credential apps and the iOS Universal Links rules', async ({ request }) => {
  const aasa = await request.get('/.well-known/apple-app-site-association', { maxRedirects: 0 });
  expect(aasa.status()).toBe(200);
  expect(aasa.headers()['content-type']).toBe('application/json');
  expect(await aasa.json()).toEqual({
    webcredentials: { apps: ['T4GBHCYB7P.com.smol.native', 'T4GBHCYB7P.com.tinyanvil.smol'] },
    applinks: {
      details: [{
        appIDs: ['T4GBHCYB7P.com.tinyanvil.smol'],
        components: [
          { '/': '/.well-known/*', exclude: true },
          { '/': '/_astro/*', exclude: true },
          { '/': '/api/*', exclude: true },
          { '/': '/embed*', exclude: true, comment: 'X/oEmbed iframe player' },
          { '/': '/oembed', exclude: true },
          { '/': '/privacy', exclude: true },
          { '/': '/terms', exclude: true },
          { '/': '/account', exclude: true },
          { '/': '/' },
          { '/': '/create' },
          { '/': '/created' },
          { '/': '/liked' },
          { '/': '/search' },
          { '/': '/mixtapes' },
          { '/': '/mixtapes/?*' },
          { '/': '/artists/?*' },
          { '/': '/playlist/?*' },
          { '/': `/${'?'.repeat(64)}`, comment: '64-hex smol id' },
        ],
      }],
    },
  });
});

test('song and mixtape SSR go through the SMOL_API binding; unknown songs are real 404s', async ({ request }) => {
  const before = (await bindingRequests(request)).length;
  const songRes = await request.get(`${PUBLIC_SONG}?trade=1&playlist=arcade&utm_source=test`, { maxRedirects: 0 });
  expect(songRes.status()).toBe(200);
  expect(songRes.headers()['content-security-policy']).toContain("frame-ancestors 'self'");
  const songHtml = await songRes.text();
  expect(songHtml).toContain(`<link rel="canonical" href="https://smol.xyz${PUBLIC_SONG}"`);
  expect(songHtml).toContain(`<meta property="og:url" content="https://smol.xyz${PUBLIC_SONG}"`);
  expect(songHtml).toContain(`<meta name="twitter:url" content="https://smol.xyz${PUBLIC_SONG}"`);
  expect(songHtml).toContain('<meta property="og:site_name" content="SMOL"');
  expect(songHtml).toContain('<meta property="og:type" content="video.other"');
  expect(songHtml).toContain('<meta property="og:title" content="Neon Arcade Runner"');
  expect(songHtml).toContain('<meta property="og:description" content="Listen on SMOL"');
  expect(songHtml).toContain('<meta property="og:image"');
  expect(songHtml).toContain('<meta property="og:image:type" content="image/png"');
  expect(songHtml).toContain('<meta property="og:image:width" content="1024"');
  expect(songHtml).toContain('<meta property="og:image:height" content="1024"');
  expect(songHtml).toContain('<meta property="og:video" content="https://api.smol.xyz/video/v2/');
  expect(songHtml).toContain('<meta property="og:video:secure_url" content="https://api.smol.xyz/video/v2/');
  expect(songHtml).toContain('<meta property="og:video:type" content="video/mp4"');
  expect(songHtml).toContain('<meta property="og:video:width" content="1024"');
  expect(songHtml).toContain('<meta property="og:video:height" content="1024"');
  expect(songHtml).toContain('<meta property="og:audio" content="https://api.smol.xyz/song/');
  expect(songHtml).toContain('<meta property="og:audio:secure_url" content="https://api.smol.xyz/song/');
  expect(songHtml).toContain('<meta name="twitter:card" content="summary_large_image"');
  // Discord picks the last layout tag; twitter:card must precede og:type=video.other so X keeps summary_large_image.
  expect(songHtml.indexOf('name="twitter:card"')).toBeLessThan(songHtml.indexOf('property="og:type"'));
  expect(songHtml).toContain('type="application/json+oembed"');

  // Songs that are not video_eligible (e.g. >9 MiB) fall back cleanly to music.song with no og:video
  const fallbackRes = await request.get('/025d00727202437e4a2cba22ed3e0b9a5e39daaa09ed7fc550e6b0ff742f00ec');
  expect(fallbackRes.status()).toBe(200);
  const fallbackHtml = await fallbackRes.text();
  expect(fallbackHtml).toContain('<meta property="og:type" content="music.song"');
  expect(fallbackHtml).not.toContain('og:video');
  expect(fallbackHtml).not.toContain('twitter:player');

  // Twitterbot gets the 480x480 interactive X Player Card -> /embed/[id] (without twitter:player:stream)
  const xRes = await request.get(PUBLIC_SONG, { headers: { 'user-agent': 'Twitterbot/1.0' } });
  expect(xRes.status()).toBe(200);
  expect(xRes.headers()['vary']?.toLowerCase()).toContain('user-agent');
  const xHtml = await xRes.text();
  expect(xHtml).toContain('<meta name="twitter:card" content="player"');
  expect(xHtml.match(/name="twitter:card"/g)?.length).toBe(1);
  expect(xHtml).toContain(`<meta name="twitter:player" content="http://127.0.0.1:4331/embed${PUBLIC_SONG}"`);
  expect(xHtml).toContain('<meta name="twitter:player:width" content="480"');
  expect(xHtml).toContain('<meta name="twitter:player:height" content="480"');
  expect(xHtml).not.toContain('twitter:player:stream');

  // Telegram and Apple iMessage UAs both contain "TwitterBot"/"Twitterbot" — must NOT get X Player Card
  for (const ua of [
    'TelegramBot (like TwitterBot)',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_1) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0',
  ]) {
    const otherRes = await request.get(PUBLIC_SONG, { headers: { 'user-agent': ua } });
    expect(otherRes.status()).toBe(200);
    const otherHtml = await otherRes.text();
    expect(otherHtml, ua).toContain('<meta name="twitter:card" content="summary_large_image"');
    expect(otherHtml, ua).toContain('<meta property="og:type" content="video.other"');
    expect(otherHtml, ua).not.toContain('twitter:player');
  }
  expect((await request.get(`/${'f'.repeat(64)}`)).status()).toBe(404);
  expect((await request.get('/mixtapes')).status()).toBe(200);
  const viaBinding = (await bindingRequests(request)).slice(before);
  expect(viaBinding).toEqual(expect.arrayContaining([PUBLIC_SONG, `/${'f'.repeat(64)}`, '/mixtapes']));
});

test('/oembed and /embed/:id serve frameable player embeds, obey size bounds, and skip view increments', async ({ request }) => {
  const songUrl = `http://127.0.0.1:4331${PUBLIC_SONG}`;
  const oembedRes = await request.get(`/oembed?url=${encodeURIComponent(songUrl)}`);
  expect(oembedRes.status()).toBe(200);
  expect(oembedRes.headers()['x-content-type-options']).toBe('nosniff');
  expect(oembedRes.headers()['referrer-policy']).toBe('strict-origin-when-cross-origin');
  expect(oembedRes.headers()['content-type']).toContain('application/json');
  expect(oembedRes.headers()['cache-control']).toBe('public, max-age=0, must-revalidate');
  expect(oembedRes.headers()['access-control-allow-origin']).toBe('*');
  expect(oembedRes.headers()['x-robots-tag']).toContain('noindex');
  const oembed = await oembedRes.json();
  expect(oembed.version).toBe('1.0');
  expect(oembed.type).toBe('video');
  expect(oembed.provider_name).toBe('SMOL');
  expect(oembed.width).toBe(480);
  expect(oembed.height).toBe(480);
  expect(oembed.thumbnail_width).toBe(1024);
  expect(oembed.thumbnail_height).toBe(1024);
  expect(oembed.html).toContain(`<iframe src="http://127.0.0.1:4331/embed${PUBLIC_SONG}"`);
  expect(oembed.html).toContain('allow="autoplay; fullscreen"');
  expect(oembed.html).not.toContain('clipboard-write');

  // Strict maxwidth/maxheight compliance (oEmbed 2.2/2.3)
  const smallOembed = await (await request.get(`/oembed?url=${encodeURIComponent(songUrl)}&maxwidth=128&maxheight=96`)).json();
  expect(smallOembed.width).toBeLessThanOrEqual(128);
  expect(smallOembed.height).toBeLessThanOrEqual(96);
  expect(smallOembed.thumbnail_width).toBe(64);
  expect(smallOembed.thumbnail_height).toBe(64);
  expect(smallOembed.thumbnail_url).toContain('?scale=1');

  const tinyOembed = await (await request.get(`/oembed?url=${encodeURIComponent(songUrl)}&maxwidth=50&maxheight=50`)).json();
  expect(tinyOembed.width).toBe(50);
  expect(tinyOembed.thumbnail_url).toBeUndefined();

  expect((await request.get(`/oembed?url=${encodeURIComponent(songUrl)}&format=xml`)).status()).toBe(501);
  expect((await request.get('/oembed')).status()).toBe(400);
  expect((await request.get(`/oembed?url=${encodeURIComponent(songUrl)}&maxwidth=0`)).status()).toBe(400);
  expect((await request.get('/oembed?url=https://evil.example/foo')).status()).toBe(404);

  const embedRes = await request.get(`/embed${PUBLIC_SONG}`);
  expect(embedRes.status()).toBe(200);
  expect(embedRes.headers()['x-content-type-options']).toBe('nosniff');
  expect(embedRes.headers()['referrer-policy']).toBe('strict-origin-when-cross-origin');
  expect(embedRes.headers()['x-frame-options']).toBeUndefined();
  expect(embedRes.headers()['content-security-policy']).toContain("default-src 'none'");
  expect(embedRes.headers()['content-security-policy']).toContain('frame-ancestors *');
  expect(embedRes.headers()['cache-control']).toBe('public, max-age=0, must-revalidate');
  expect(embedRes.headers()['x-robots-tag']).toBe('noindex, follow');
  const embedHtml = await embedRes.text();
  expect(embedHtml).toContain('<meta name="robots" content="noindex, follow"');
  expect(embedHtml).toContain('<audio id="audio"');
  expect(embedHtml).not.toContain('twitter:card');

  const privateEmbed = await request.get('/embed/025d00727202437e4a2cba22ed3e0b9a5e39daaa09ed7fc550e6b0ff742f00ed');
  expect(privateEmbed.status()).toBe(200);
  expect(privateEmbed.headers()['x-robots-tag']).toBe('noindex, nofollow');
  expect(await privateEmbed.text()).toContain('<meta name="robots" content="noindex, nofollow"');

  const missingEmbed = await request.get(`/embed/${'f'.repeat(64)}`);
  expect(missingEmbed.status()).toBe(404);
  expect(missingEmbed.headers()['x-robots-tag']).toBe('noindex, nofollow');
  const missingHtml = await missingEmbed.text();
  expect(missingHtml).toContain('<title>SMOL</title>');
  expect(missingHtml).toContain('<meta name="robots" content="noindex, nofollow"');
});

test('an external oEmbed consumer can play audio in the iframe', async ({ page, request, baseURL }) => {
  const url = new URL(PUBLIC_SONG, baseURL).href;
  const { html } = await (await request.get('/oembed', { params: { url } })).json();
  // Navigate to a real local origin on a different port so Chrome allows the local Worker iframe.
  await page.goto(`${FIXTURE_API}/__ready`);
  await browserApiCalls(page);
  const tone = readFileSync(new URL('../fixtures/tone.mp3', import.meta.url));
  await page.route('https://api.smol.xyz/song/*.mp3', (route) => route.fulfill({
    status: 206,
    contentType: 'audio/mpeg',
    headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes 0-${tone.length - 1}/${tone.length}` },
    body: tone,
  }));
  await page.setContent(html);
  const frame = page.frameLocator('iframe');
  await frame.getByRole('button', { name: /Play Neon Arcade Runner/ }).click();
  await expect(frame.getByRole('button', { name: /Pause Neon Arcade Runner/ })).toBeVisible();
});

test('a malformed smol_token gets 200, private no-store, and a deletion Set-Cookie', async ({ request }) => {
  const response = await request.get(PUBLIC_SONG, { headers: { cookie: 'smol_token=%E0%A4%A' } });
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toBe('private, no-store');
  const cookies = response.headersArray().filter((h) => h.name.toLowerCase() === 'set-cookie').map((h) => h.value);
  expect(cookies.some((value) => /^smol_token=deleted;.*Expires=Thu, 01 Jan 1970/.test(value)), cookies.join(' | ')).toBe(true);
});

test('/quota is a 404 "Song not found" with zero /quota API calls after hydration', async ({ page, request }) => {
  const before = (await bindingRequests(request)).length;
  const calls = await browserApiCalls(page);
  const response = await page.goto('/quota', { waitUntil: 'networkidle' });
  expect(response?.status()).toBe(404);
  await expect(page.getByText('Song not found').first()).toBeVisible();
  expect((await bindingRequests(request)).slice(before)).not.toContain('/quota');
  expect(calls).not.toContain('/quota');
});

test('the lazy wallet chunk loads in Chromium with zero console errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  page.on('pageerror', (error) => errors.push(error.message));
  await browserApiCalls(page);
  await page.goto('/', { waitUntil: 'networkidle' });
  const wallet = readdirSync('dist/client/_astro').find((file) => /^passkey-kit\.[\w-]+\.js$/.test(file));
  expect(wallet, 'passkey-kit wallet chunk in dist/client/_astro').toBeTruthy();
  const exports = await page.evaluate(async (src) => Object.keys(await import(src)), `/_astro/${wallet}`);
  expect(exports.length).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});
