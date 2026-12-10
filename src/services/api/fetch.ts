/**
 * Custom error for non-ok API responses.
 * Captures status code, response body, and the endpoint that failed.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly endpoint: string;

  constructor(status: number, message: string, endpoint: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.endpoint = endpoint;
  }
}

/**
 * Check a fetch Response and throw an ApiError if it is not ok.
 * Uses the response body text as the error message (falls back to statusText).
 */
export async function throwIfNotOk(response: Response, endpoint: string): Promise<void> {
  if (response.ok) return;
  const fallback = response.statusText || `Request failed with status ${response.status}`;
  const body = (await response.text().catch(() => '')) || fallback;
  throw new ApiError(response.status, body, endpoint);
}

const DEFAULT_TIMEOUT = 30_000;
const LONG_TIMEOUT = 60_000;

// In-flight GET request deduplication
const inflightGets = typeof import.meta.env !== 'undefined' && import.meta.env.SSR ? null : new Map<string, Promise<Response>>();

function rawFetch(
  input: RequestInfo | URL,
  init?: RequestInit & { timeout?: number }
): Promise<Response> {
  const timeout = init?.timeout ?? DEFAULT_TIMEOUT;
  const controller = new AbortController();

  // If the caller already passed a signal, abort our controller when theirs fires
  if (init?.signal) {
    if (init.signal.aborted) {
      controller.abort(init.signal.reason);
    } else {
      init.signal.addEventListener('abort', () => controller.abort(init.signal!.reason), {
        once: true,
      });
    }
  }

  const timer = setTimeout(() => controller.abort('Request timed out'), timeout);

  const { timeout: _, ...fetchInit } = init ?? {};

  return fetch(input, { ...fetchInit, signal: controller.signal }).finally(() =>
    clearTimeout(timer)
  );
}

/**
 * Fetch with an automatic AbortController timeout.
 *
 * Simple public GET requests to the same URL are deduplicated.
 * Auth/cookie-bearing requests are never deduplicated across callers.
 */
export function fetchWithTimeout(
  input: RequestInfo | URL,
  init?: RequestInit & { timeout?: number }
): Promise<Response> {
  // Request objects can carry their own method, credentials and headers.
  if (inflightGets && !init && (typeof input === 'string' || input instanceof URL)) {
    const url = typeof input === 'string' ? input : input.href;
    const existing = inflightGets.get(url);
    if (existing) return existing.then((response) => response.clone());

    const promise = rawFetch(input, init).finally(() => {
      inflightGets.delete(url);
    });

    inflightGets.set(url, promise);

    return promise.then((response) => response.clone());
  }

  return rawFetch(input, init);
}

export { LONG_TIMEOUT };
