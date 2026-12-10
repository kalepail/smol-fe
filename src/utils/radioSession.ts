import type { Track } from './track.ts';

export const RADIO_SESSION_STORAGE_KEY = 'smol:radio-session:v1';
export const RADIO_REFILL_THRESHOLD = 2;
export const RADIO_MIXTAPE_MAX_TRACKS = 25;
export const RADIO_ACCEPT_SECONDS = 30;
export const RADIO_ACCEPT_FRACTION = 0.5;

export interface RadioSeedMeta {
  id: string;
  title: string;
  artist?: string;
  coverUrl: string;
}

export interface RadioStationState {
  seed: RadioSeedMeta;
  cursor: string | null;
  source: 'vector' | 'tags' | 'instrumental';
  sessionSeed: string;
  loading: boolean;
  refilling: boolean;
  exhausted: boolean;
  error: string | null;
}

export interface PersistedRadioSnapshot {
  v: 1;
  queue: Track[];
  index: number;
  radio: Omit<RadioStationState, 'loading' | 'refilling' | 'error'>;
}

/** Whether a track has been substantially listened to (qualifies as an Anchored Drift hop). */
export function isTrackAccepted(currentTime: number, duration: number, liked?: boolean): boolean {
  if (liked) return true;
  if (!Number.isFinite(currentTime) || currentTime <= 0) return false;
  if (currentTime >= RADIO_ACCEPT_SECONDS) return true;
  if (Number.isFinite(duration) && duration > 0 && currentTime / duration >= RADIO_ACCEPT_FRACTION) {
    return true;
  }
  return false;
}

/** Dedupe incoming radio tracks against already-queued smol IDs. */
export function appendUniqueRadioTracks(existing: readonly Track[], incoming: readonly Track[]): Track[] {
  const seen = new Set(existing.map((t) => t.smolId));
  const merged = [...existing];
  for (const track of incoming) {
    if (!track.smolId || seen.has(track.smolId)) continue;
    seen.add(track.smolId);
    merged.push(track);
  }
  return merged;
}

/**
 * Assemble the public, non-skipped tracks from a Radio station for "Save as Mixtape"
 * (seed + played/current + upcoming, deduped, capped at 25).
 */
export function collectRadioMixtapeTracks(
  queue: readonly Track[],
  skippedSmolIds: ReadonlySet<string>,
  cap = RADIO_MIXTAPE_MAX_TRACKS
): Track[] {
  const out: Track[] = [];
  const seen = new Set<string>();
  for (const track of queue) {
    if (!track.smolId || seen.has(track.smolId)) continue;
    if (track.public === 0) continue;
    if (skippedSmolIds.has(track.smolId)) continue;
    seen.add(track.smolId);
    out.push(track);
    if (out.length >= cap) break;
  }
  return out;
}

export function parsePersistedRadioSnapshot(raw: string | null): PersistedRadioSnapshot | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedRadioSnapshot>;
    if (
      parsed?.v !== 1 ||
      !Array.isArray(parsed.queue) ||
      parsed.queue.length === 0 ||
      typeof parsed.index !== 'number' ||
      parsed.index < 0 ||
      parsed.index >= parsed.queue.length ||
      !parsed.radio ||
      typeof parsed.radio.seed?.id !== 'string' ||
      typeof parsed.radio.seed?.title !== 'string'
    ) {
      return null;
    }
    return parsed as PersistedRadioSnapshot;
  } catch {
    return null;
  }
}
