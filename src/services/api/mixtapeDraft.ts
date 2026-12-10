import type { MixtapeTrack } from '../../types/domain';
import { shortenAddress } from '../../utils/address.ts';
import { ApiError, fetchWithTimeout, throwIfNotOk } from './fetch.ts';

export interface ApiMixtapeDraftTrack {
  Id: string;
  Title: string;
  Address: string;
  Username?: string | null;
  Public: number;
}

export interface ApiMixtapeDraft {
  Title: string;
  Desc: string;
  Smols: ApiMixtapeDraftTrack[];
  Updated_At: string | null;
}

export interface MixtapeDraftPayload {
  title: string;
  description: string;
  tracks: MixtapeTrack[];
  updatedAt: string;
}

const API_URL = typeof import.meta.env !== 'undefined' ? (import.meta.env.PUBLIC_API_URL?.replace(/\/$/, '') ?? '') : '';

export function toMixtapeDraftPayload(raw: ApiMixtapeDraft | null | undefined): MixtapeDraftPayload {
  const smols = Array.isArray(raw?.Smols) ? raw.Smols : [];
  return {
    title: typeof raw?.Title === 'string' ? raw.Title : '',
    description: typeof raw?.Desc === 'string' ? raw.Desc : '',
    tracks: smols
      .filter((track): track is ApiMixtapeDraftTrack => Boolean(track && typeof track.Id === 'string' && track.Id))
      .map((track) => {
        const username = typeof track.Username === 'string' && track.Username.trim() ? track.Username.trim() : null;
        const address = typeof track.Address === 'string' && track.Address.trim() ? track.Address.trim() : null;
        return {
          id: track.Id,
          title: typeof track.Title === 'string' && track.Title ? track.Title : 'Untitled Smol',
          coverUrl: API_URL ? `${API_URL}/image/${track.Id}.png` : null,
          creator: username || (address ? shortenAddress(address) : null),
          creatorAddress: address ?? undefined,
          public: track.Public === 0 ? 0 : 1,
        };
      }),
    updatedAt: typeof raw?.Updated_At === 'string' && raw.Updated_At ? raw.Updated_At : new Date().toISOString(),
  };
}

async function draftRequest<T>(
  path: string,
  init: { method: string; body?: unknown; keepalive?: boolean } = { method: 'GET' }
): Promise<T> {
  const endpoint = `${API_URL}${path}`;
  const response = await fetchWithTimeout(endpoint, {
    method: init.method,
    credentials: 'include',
    cache: 'no-store',
    keepalive: init.keepalive,
    headers: init.body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  await throwIfNotOk(response, endpoint);
  return (await response.json()) as T;
}

export async function fetchMixtapeDraft(): Promise<MixtapeDraftPayload> {
  const data = await draftRequest<ApiMixtapeDraft>('/mixtapes/draft', { method: 'GET' });
  return toMixtapeDraftPayload(data);
}

export async function addMixtapeDraftTrack(
  smolId: string,
  index?: number
): Promise<{ draft: MixtapeDraftPayload; added: boolean }> {
  const data = await draftRequest<{ draft: ApiMixtapeDraft; added: boolean }>('/mixtapes/draft/tracks', {
    method: 'POST',
    body: index === undefined ? { smolId } : { smolId, index },
  });
  return { draft: toMixtapeDraftPayload(data.draft), added: data.added === true };
}

export async function removeMixtapeDraftTrack(
  smolId: string
): Promise<{ draft: MixtapeDraftPayload; removed: boolean }> {
  const data = await draftRequest<{ draft: ApiMixtapeDraft; removed: boolean }>(
    `/mixtapes/draft/tracks/${encodeURIComponent(smolId)}`,
    { method: 'DELETE' }
  );
  return { draft: toMixtapeDraftPayload(data.draft), removed: data.removed === true };
}

export async function patchMixtapeDraft(
  patch: { title?: string; desc?: string; smols?: string[] },
  options: { keepalive?: boolean } = {}
): Promise<MixtapeDraftPayload> {
  const data = await draftRequest<{ draft: ApiMixtapeDraft }>('/mixtapes/draft', {
    method: 'PATCH',
    body: patch,
    keepalive: options.keepalive,
  });
  return toMixtapeDraftPayload(data.draft);
}

export async function deleteMixtapeDraft(): Promise<MixtapeDraftPayload> {
  const data = await draftRequest<{ cleared: boolean; draft: ApiMixtapeDraft }>('/mixtapes/draft', {
    method: 'DELETE',
  });
  return toMixtapeDraftPayload(data.draft);
}

export function isDraftAuthError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}
