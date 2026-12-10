import type { MixtapeSmolData } from '../services/api/mixtapes';

const SITE_ORIGIN = 'https://smol.xyz';

/**
 * Safely serializes JSON-LD for embedding inside a `<script type="application/ld+json">` tag.
 * Escapes characters that could prematurely close the script tag or break JS parsers.
 */
export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Deduplicates and trims public style tags (case-insensitive), matching SmolDisplay.svelte.
 */
export function dedupeStyleTags(raw: readonly (string | null | undefined)[] | null | undefined, limit = 8): string[] {
  if (!raw?.length) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const trimmed = item?.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= limit) break;
  }
  return out;
}

export interface SongStructuredDataInput {
  id: string;
  title: string;
  origin?: string;
  imageUrl?: string | null;
  songUrl?: string | null;
  styleTags?: readonly string[];
  creatorName?: string | null;
  creatorAddress?: string | null;
  createdAt?: string | null;
}

/**
 * Builds MusicRecording JSON-LD for a public, published, unrestricted song.
 * Callers MUST gate this on `shareable && !noindex`.
 */
export function buildSongJsonLd(input: SongStructuredDataInput): Record<string, unknown> {
  const origin = input.origin || SITE_ORIGIN;
  const pageUrl = `${origin}/${encodeURIComponent(input.id)}`;
  const schema: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'MusicRecording',
    '@id': `${pageUrl}#recording`,
    url: pageUrl,
    name: input.title,
    isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
  };

  if (input.imageUrl) {
    schema.image = input.imageUrl;
  }

  if (input.songUrl) {
    schema.audio = {
      '@type': 'AudioObject',
      contentUrl: input.songUrl,
      encodingFormat: 'audio/mpeg',
    };
  }

  if (input.styleTags && input.styleTags.length > 0) {
    schema.genre = input.styleTags.slice(0, 6);
  }

  const creatorName = input.creatorName?.trim();
  const creatorAddress = input.creatorAddress?.trim();
  if (creatorName) {
    const artist: Record<string, unknown> = {
      '@type': 'Person',
      name: creatorName,
    };
    if (creatorAddress) {
      artist.url = `${origin}/artists/${encodeURIComponent(creatorAddress)}`;
    }
    schema.byArtist = artist;
  }

  if (input.createdAt) {
    const parsed = Date.parse(input.createdAt);
    if (!Number.isNaN(parsed)) {
      schema.datePublished = new Date(parsed).toISOString();
    }
  }

  return schema;
}

export interface MixtapeStructuredDataInput {
  id: string;
  title: string;
  description?: string | null;
  origin?: string;
  imageUrl?: string | null;
  tracks: readonly Pick<MixtapeSmolData, 'Id' | 'Title' | 'Public'>[];
}

export function getPublicMixtapeTracks<T extends Pick<MixtapeSmolData, 'Id' | 'Title' | 'Public'>>(
  tracks: readonly T[]
): T[] {
  return tracks.filter((t) => Boolean(t.Id) && t.Public !== 0);
}

/**
 * Clean fallback meta description for mixtape detail pages (replaces stale "Smol art onchain").
 */
export function mixtapeMetaDescription(input: {
  title: string;
  description?: string | null;
  publicTrackCount?: number;
} | null): string {
  if (!input) return 'This mixtape could not be found.';
  const custom = input.description?.trim();
  if (custom) return custom;
  const count = input.publicTrackCount ?? 0;
  if (count > 0) {
    const noun = count === 1 ? 'song' : 'songs';
    return `Listen to ${input.title} (${count} ${noun}) on SMOL.`;
  }
  return `Listen to ${input.title} on SMOL.`;
}

/**
 * Builds MusicPlaylist JSON-LD for a public, indexable mixtape.
 * Callers MUST gate this on `initialData && !noindex`.
 */
export function buildMixtapeJsonLd(input: MixtapeStructuredDataInput): Record<string, unknown> {
  const origin = input.origin || SITE_ORIGIN;
  const pageUrl = `${origin}/mixtapes/${encodeURIComponent(input.id)}`;
  const publicTracks = getPublicMixtapeTracks(input.tracks);

  const schema: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'MusicPlaylist',
    '@id': `${pageUrl}#playlist`,
    url: pageUrl,
    name: input.title,
    description: mixtapeMetaDescription({
      title: input.title,
      description: input.description,
      publicTrackCount: publicTracks.length,
    }),
    numTracks: publicTracks.length,
    isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
  };

  if (input.imageUrl) {
    schema.image = input.imageUrl;
  }

  if (publicTracks.length > 0) {
    schema.track = publicTracks.slice(0, 50).map((t, idx) => ({
      '@type': 'MusicRecording',
      position: idx + 1,
      name: t.Title || 'Untitled song',
      url: `${origin}/${encodeURIComponent(t.Id)}`,
    }));
  }

  return schema;
}
