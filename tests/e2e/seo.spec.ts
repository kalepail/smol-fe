import { expect, test } from '@playwright/test';

const production = { headers: { 'x-smol-e2e-host': 'smol.xyz' }, maxRedirects: 0 };

test('personal pages and search emit noindex on production', async ({ request }) => {
  for (const path of ['/account', '/created?q=private', '/liked', '/search?q=folk&ref=feed']) {
    const response = await request.get(path, production);
    expect(response.status(), path).toBe(200);
    const html = await response.text();
    expect(html, path).toContain('<meta name="robots" content="noindex"');
    if (path.startsWith('/search')) {
      expect(html).toContain('<link rel="canonical" href="https://smol.xyz/search?q=folk"');
    }
  }
});

test('only explicitly public mixtape details emit discovery markup', async ({ request }) => {
  // fixture-mixtape is a legacy response without Visibility.
  for (const id of ['fixture-mixtape', 'mx-seo-creasy-v1', 'mx-seo-creasy-v2']) {
    const response = await request.get(`/mixtapes/${id}?merged=1`, production);
    expect(response.status(), id).toBe(200);
    const html = await response.text();
    const listed = id === 'mx-seo-creasy-v2';
    expect(html).toContain(`<meta name="robots" content="${listed ? 'index, follow' : 'noindex'}"`);
    expect(html).toContain(`<link rel="canonical" href="https://smol.xyz/mixtapes/${id}"`);
    expect(html.includes('"@type":"MusicPlaylist"'), id).toBe(listed);
    expect(/<noscript>\s*<article/.test(html), id).toBe(listed);
    expect(html).toContain('MixtapeDetailView');
  }
});
