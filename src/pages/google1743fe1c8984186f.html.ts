import type { APIRoute } from 'astro';

export const GET: APIRoute = () =>
  new Response("google-site-verification: google1743fe1c8984186f.html", {
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
