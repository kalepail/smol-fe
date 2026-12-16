import { defineMiddleware } from 'astro/middleware';

function setDefaults(headers: Headers) {
  if (!headers.has('Referrer-Policy')) headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (!headers.has('X-Content-Type-Options')) headers.set('X-Content-Type-Options', 'nosniff');
}

export const onRequest = defineMiddleware(async (_context, next) => {
  const response = await next();
  try {
    setDefaults(response.headers);
    return response;
  } catch (error) {
    // Fetch and Response.redirect can return immutable headers. Reuse the stream without reading it.
    if (!(error instanceof TypeError)) throw error;
    const writable = new Response(response.body, response);
    setDefaults(writable.headers);
    return writable;
  }
});
