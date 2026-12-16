import assert from 'node:assert/strict';
import test from 'node:test';
import { createContext } from 'astro/middleware';
import { onRequest } from '../../src/middleware.ts';

async function runMiddleware(response: Response) {
  const context = createContext({ request: new Request('https://smol.xyz/'), defaultLocale: 'en' });
  const result = await onRequest(context, async () => response);
  assert.ok(result instanceof Response);
  return result;
}

test('middleware adds only the two defaults and keeps the stream, status, cache and cookies', async () => {
  const response = new Response('abc', {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      'Content-Type': 'audio/mpeg',
      'Content-Range': 'bytes 0-2/10',
      'Cache-Control': 'private, no-store',
      'CDN-Cache-Control': 'no-store',
      Vary: 'User-Agent, Origin',
    },
  });
  response.headers.append('Set-Cookie', 'a=1; HttpOnly');
  response.headers.append('Set-Cookie', 'b=2; Secure');
  const expected = new Headers(response.headers);
  expected.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  expected.set('X-Content-Type-Options', 'nosniff');
  const body = response.body;
  const result = await runMiddleware(response);
  assert.equal(result.status, 206);
  assert.equal(result.statusText, 'Partial Content');
  assert.deepEqual([...result.headers], [...expected]);
  assert.deepEqual(result.headers.getSetCookie(), ['a=1; HttpOnly', 'b=2; Secure']);
  assert.equal(result.body, body);
  assert.equal(result.bodyUsed, false);
  assert.equal(await result.text(), 'abc');
});

test('middleware preserves embed framing, oEmbed CORS and any existing header values', async () => {
  const csp = "default-src 'none'; media-src https://api.smol.xyz; frame-ancestors *";
  const embed = await runMiddleware(new Response(null, {
    headers: { 'Content-Security-Policy': csp, 'referrer-policy': 'origin' },
  }));
  assert.equal(embed.headers.get('Content-Security-Policy'), csp);
  assert.equal(embed.headers.has('X-Frame-Options'), false);
  assert.equal(embed.headers.get('Referrer-Policy'), 'origin');
  assert.equal(embed.headers.get('X-Content-Type-Options'), 'nosniff');

  const oembed = await runMiddleware(Response.json({ error: 'missing' }, {
    status: 400,
    headers: { 'Access-Control-Allow-Origin': '*', 'X-Robots-Tag': 'noindex', 'x-content-type-options': 'existing' },
  }));
  assert.equal(oembed.status, 400);
  assert.equal(oembed.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(oembed.headers.get('X-Robots-Tag'), 'noindex');
  assert.equal(oembed.headers.get('X-Content-Type-Options'), 'existing');
  assert.equal(oembed.headers.get('Referrer-Policy'), 'strict-origin-when-cross-origin');
  assert.deepEqual(await oembed.json(), { error: 'missing' });
});

test('immutable redirect headers keep the original status and merged query', async () => {
  const location = 'https://smol.xyz/mixtapes/abc?merged=1';
  const result = await runMiddleware(Response.redirect(location, 307));
  assert.equal(result.status, 307);
  assert.equal(result.headers.get('Location'), location);
  assert.equal(result.headers.get('Referrer-Policy'), 'strict-origin-when-cross-origin');
  assert.equal(result.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(result.body, null);
});
