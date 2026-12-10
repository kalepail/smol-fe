import type { SearchResponse } from '../../types/domain';
import { formatActionRateLimitMessage } from '../../utils/rateLimit.ts';
import { ApiError, fetchWithTimeout, throwIfNotOk } from './fetch.ts';

const API_URL = typeof import.meta.env !== 'undefined' ? (import.meta.env.PUBLIC_API_URL ?? '') : '';

function buildSearchUrl(pathname: string, params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();

  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '') continue;
    search.set(key, String(value));
  }

  const qs = search.toString();
  const base = API_URL.replace(/\/$/, '');
  return qs ? `${base}${pathname}?${qs}` : `${base}${pathname}`;
}

function throwIfSearchRateLimited(response: Response, endpoint: string): void {
  if (response.status !== 429) return;
  throw new ApiError(
    429,
    formatActionRateLimitMessage(
      'Too many searches right now.',
      response.headers.get('Retry-After'),
      'Too many searches right now. Try again shortly.',
    ),
    endpoint,
  );
}

export async function searchSmols(params: {
  query: string;
  limit?: number;
  instrumental?: boolean;
  signal?: AbortSignal;
}): Promise<SearchResponse> {
  const endpoint = buildSearchUrl('/search', {
    q: params.query,
    limit: params.limit,
    instrumental: typeof params.instrumental === 'boolean' ? String(params.instrumental) : undefined,
  });
  const response = await fetchWithTimeout(endpoint, {
    credentials: 'include',
    signal: params.signal,
  });

  throwIfSearchRateLimited(response, endpoint);
  await throwIfNotOk(response, endpoint);

  return response.json();
}

export async function searchSimilarSmols(params: {
  id: string;
  refine?: string;
  limit?: number;
  signal?: AbortSignal;
}): Promise<SearchResponse> {
  const endpoint = buildSearchUrl(`/search/${params.id}/similar`, {
    refine: params.refine,
    limit: params.limit,
  });
  const response = await fetchWithTimeout(endpoint, {
    credentials: 'include',
    signal: params.signal,
  });

  throwIfSearchRateLimited(response, endpoint);

  if (!response.ok && response.status === 409) {
    throw new ApiError(409, 'Search indexing still in progress for this smol', endpoint);
  }

  await throwIfNotOk(response, endpoint);

  return response.json();
}
