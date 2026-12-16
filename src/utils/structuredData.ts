import type { MixtapeDetail, MixtapeSmolData, MixtapeSummary } from '../services/api/mixtapes';

const SITE_ORIGIN = 'https://smol.xyz';

/** Metadata only. Search results are noindex, but each query still identifies a distinct page. */
export function canonicalUrl(url: URL): string {
  const canonical = new URL(SITE_ORIGIN);
  canonical.pathname = url.pathname.replace(/\/+$/, '') || '/';
  if (canonical.pathname === '/search') {
    const query = url.searchParams.get('q');
    if (query) canonical.searchParams.set('q', query);
  }
  return canonical.href;
}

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
  return tracks.filter((t) => t?.Public === 1 && Boolean(t.Id));
}

/** Keep the full detail available to the player, including for unlisted direct links. */
export function getMixtapeDiscovery(detail: Pick<MixtapeDetail, 'visibility' | 'tracks'> | null, apiUrl: string) {
  if (detail?.visibility !== 'public') return null;
  const tracks = getPublicMixtapeTracks(detail.tracks);
  const imageUrl = tracks.length ? `${apiUrl}/image/${encodeURIComponent(tracks[0].Id)}.png` : null;
  return { tracks, imageUrl };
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

export const MIXTAPES_INDEX_DESCRIPTION =
  'Browse public AI music mixtapes curated on SMOL — ordered playlists of AI-generated songs with pixel cover art on Stellar.';

/**
 * Builds CollectionPage + ItemList JSON-LD for the public /mixtapes directory.
 */
export function buildMixtapesIndexJsonLd(input: {
  origin?: string;
  mixtapes: readonly Pick<MixtapeSummary, 'id' | 'title' | 'description' | 'trackCount'>[];
}): Record<string, unknown> {
  const origin = input.origin || SITE_ORIGIN;
  const pageUrl = `${origin}/mixtapes`;
  return {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    '@id': `${pageUrl}#collection`,
    url: pageUrl,
    name: 'SMOL Mixtapes',
    description: MIXTAPES_INDEX_DESCRIPTION,
    isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: input.mixtapes.length,
      itemListElement: input.mixtapes.slice(0, 50).map((m, idx) => ({
        '@type': 'ListItem',
        position: idx + 1,
        item: {
          '@type': 'MusicPlaylist',
          name: m.title || 'Untitled mixtape',
          url: `${origin}/mixtapes/${encodeURIComponent(m.id)}`,
          numTracks: m.trackCount,
          ...(m.description?.trim() ? { description: m.description.trim() } : {}),
        },
      })),
    },
  };
}
