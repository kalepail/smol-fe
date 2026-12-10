import type { Smol } from '../../types/domain';
import { fetchWithTimeout, throwIfNotOk } from './fetch';

const API_URL = import.meta.env.PUBLIC_API_URL?.replace(/\/$/, '') ?? '';

export type RadioMode = 'close' | 'balanced' | 'discover';
export type RadioSource = 'vector' | 'tags' | 'instrumental';

export interface RadioSeedDto {
  Id: string;
  Title: string;
  Address: string | null;
  Username: string | null;
  Song_1: string;
  Created_At: string;
  Public: number;
}

export interface RadioTrackDto extends Smol {
  Id: string;
  Title: string;
  Song_1: string;
  Plays?: number;
}

export interface RadioApiResponse {
  seed: RadioSeedDto;
  tracks: RadioTrackDto[];
  cursor: string | null;
  source: RadioSource;
  exhausted: boolean;
}

export function mintRadioSessionSeed(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 18)}`.slice(0, 32);
}

export async function startSongRadio(params: {
  seedId: string;
  mode?: RadioMode;
  discovery?: number;
  limit?: number;
  sessionSeed: string;
  signal?: AbortSignal;
}): Promise<RadioApiResponse> {
  const endpoint = `${API_URL}/radio/${encodeURIComponent(params.seedId)}`;
  const response = await fetchWithTimeout(endpoint, {
    method: 'POST',
    credentials: 'include',
    cache: 'no-store',
    signal: params.signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: params.mode ?? 'balanced',
      ...(typeof params.discovery === 'number' ? { discovery: params.discovery } : {}),
      limit: params.limit ?? 10,
      sessionSeed: params.sessionSeed,
    }),
  });
  await throwIfNotOk(response, endpoint);
  return (await response.json()) as RadioApiResponse;
}

export async function fetchNextRadioBatch(params: {
  seedId: string;
  cursor: string;
  limit?: number;
  acceptedIds?: string[];
  likedIds?: string[];
  skippedIds?: string[];
  signal?: AbortSignal;
}): Promise<RadioApiResponse> {
  const endpoint = `${API_URL}/radio/${encodeURIComponent(params.seedId)}/next`;
  const response = await fetchWithTimeout(endpoint, {
    method: 'POST',
    credentials: 'include',
    cache: 'no-store',
    signal: params.signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      cursor: params.cursor,
      limit: params.limit ?? 10,
      acceptedIds: params.acceptedIds ?? [],
      likedIds: params.likedIds ?? [],
      skippedIds: params.skippedIds ?? [],
    }),
  });
  await throwIfNotOk(response, endpoint);
  return (await response.json()) as RadioApiResponse;
}
