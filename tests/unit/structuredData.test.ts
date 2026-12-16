import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMixtapeJsonLd,
  buildMixtapesIndexJsonLd,
  buildSongJsonLd,
  canonicalUrl,
  dedupeStyleTags,
  getMixtapeDiscovery,
  mixtapeMetaDescription,
  serializeJsonLd,
} from '../../src/utils/structuredData.ts';

test('canonical metadata pins HTTPS and preserves path identity without changing the request', () => {
  for (const [path, expected] of [
    ['/?utm_source=mail#section', '/'],
    ['/about///?ref=feed&utm_medium=email', '/about'],
    ['/song?trade=1&playlist=arcade&extra=1', '/song'],
    ['/mixtapes/abc/?merged=1', '/mixtapes/abc'],
    ['/mixtapes?view=yours', '/mixtapes'],
    ['/created?q=personal', '/created'],
    ['/playlist/Foo%2FBar%20Mix/', '/playlist/Foo%2FBar%20Mix'],
    ['//other.example/path/', '//other.example/path'],
    ['/search/?q=R%26B+hits&ref=feed', '/search?q=R%26B+hits'],
    ['/search?q=folk&utm_campaign=winter', '/search?q=folk'],
  ]) {
    const url = new URL(`http://preview.example:4321${path}`);
    const before = url.href;
    assert.equal(canonicalUrl(url), `https://smol.xyz${expected}`);
    assert.equal(url.href, before);
  }
});

test('serializeJsonLd escapes script-breaking characters', () => {
  const out = serializeJsonLd({ name: '</script><img onerror=alert(1)> & \u2028\u2029' });
  assert.equal(out.includes('</script>'), false);
  assert.equal(out.includes('<'), false);
  assert.equal(out.includes('>'), false);
  assert.equal(out.includes('&'), false);
  assert.deepEqual(JSON.parse(out), { name: '</script><img onerror=alert(1)> & \u2028\u2029' });
});

test('dedupeStyleTags trims, deduplicates case-insensitively, and caps length', () => {
  assert.deepEqual(
    dedupeStyleTags([' Ambient ', 'ambient', '', null, 'Lo-Fi', 'Synthwave', 'lofi', 'Indie', 'Chill', 'Dream', 'Pop', 'Extra']),
    ['Ambient', 'Lo-Fi', 'Synthwave', 'lofi', 'Indie', 'Chill', 'Dream', 'Pop']
  );
  assert.deepEqual(dedupeStyleTags(undefined), []);
});

test('buildSongJsonLd emits MusicRecording with public fields only', () => {
  const schema = buildSongJsonLd({
    id: 'a'.repeat(64),
    title: 'Last Light Standing',
    imageUrl: 'https://api.smol.xyz/image/aaa.png?scale=16',
    songUrl: 'https://api.smol.xyz/song/m1.mp3',
    styleTags: ['Indie', 'Acoustic'],
    creatorName: 'kalepail',
    creatorAddress: 'GABC123',
    createdAt: '2026-12-01T12:00:00Z',
  });

  assert.equal(schema['@type'], 'MusicRecording');
  assert.equal(schema.name, 'Last Light Standing');
  assert.equal(schema.url, `https://smol.xyz/${'a'.repeat(64)}`);
  assert.deepEqual(schema.genre, ['Indie', 'Acoustic']);
  assert.deepEqual(schema.audio, {
    '@type': 'AudioObject',
    contentUrl: 'https://api.smol.xyz/song/m1.mp3',
    encodingFormat: 'audio/mpeg',
  });
  assert.deepEqual(schema.byArtist, {
    '@type': 'Person',
    name: 'kalepail',
    url: 'https://smol.xyz/artists/GABC123',
  });
  assert.equal(schema.datePublished, '2026-12-01T12:00:00.000Z');
  assert.equal('license' in schema, false);
});

test('buildSongJsonLd omits empty optional fields and invalid dates', () => {
  const schema = buildSongJsonLd({
    id: 'b'.repeat(64),
    title: 'Untitled',
    createdAt: 'not-a-date',
    creatorName: '   ',
  });

  assert.equal('audio' in schema, false);
  assert.equal('image' in schema, false);
  assert.equal('genre' in schema, false);
  assert.equal('byArtist' in schema, false);
  assert.equal('datePublished' in schema, false);
});

test('mixtapeMetaDescription replaces legacy fallback copy cleanly', () => {
  assert.equal(mixtapeMetaDescription(null), 'This mixtape could not be found.');
  assert.equal(
    mixtapeMetaDescription({ title: 'Night Drive', description: 'Late synth tracks', publicTrackCount: 4 }),
    'Late synth tracks'
  );
  assert.equal(
    mixtapeMetaDescription({ title: 'Night Drive', description: '', publicTrackCount: 4 }),
    'Listen to Night Drive (4 songs) on SMOL.'
  );
  assert.equal(
    mixtapeMetaDescription({ title: 'Solo Cut', description: null, publicTrackCount: 1 }),
    'Listen to Solo Cut (1 song) on SMOL.'
  );
  assert.equal(
    mixtapeMetaDescription({ title: 'Empty', description: null, publicTrackCount: 0 }).includes('art onchain'),
    false
  );
});

test('mixtape discovery requires explicit public visibility even with public tracks', () => {
  const tracks = [{ Id: 'song', Title: 'Song', Address: 'GABC', Public: 1 }];
  assert.equal(getMixtapeDiscovery(null, ''), null);
  assert.equal(getMixtapeDiscovery({ tracks }, ''), null);
  assert.equal(getMixtapeDiscovery({ tracks, visibility: 'owner' }, ''), null);
  assert.deepEqual(getMixtapeDiscovery({ tracks: [], visibility: 'public' }, ''), { tracks: [], imageUrl: null });
});

test('only numeric Public = 1 with an id can supply a cover, noscript link or JSON-LD track', () => {
  const song = { Id: 'song', Title: 'Song', Address: 'GABC', Public: 1 };
  const tracks = [
    ...[0, null, undefined, '0', '1', true, 2, -1].map((Public) => ({ ...song, Id: 'excluded', Public })),
    { Id: 'missing', Title: 'Missing flag', Address: 'GABC' },
    { ...song, Id: '' },
    song,
  ] as (typeof song)[];
  const detail = { visibility: 'public' as const, tracks };
  const discovery = getMixtapeDiscovery(detail, 'https://api.smol.xyz');
  assert.deepEqual(discovery, { tracks: [song], imageUrl: 'https://api.smol.xyz/image/song.png' });
  assert.equal(detail.tracks[0].Id, 'excluded', 'playback keeps the original track list');
  const schema = buildMixtapeJsonLd({ id: 'mix', title: 'Mix', tracks });
  assert.equal(schema.numTracks, 1);
  assert.deepEqual(schema.track, [
    { '@type': 'MusicRecording', position: 1, name: 'Song', url: 'https://smol.xyz/song' },
  ]);
});

test('buildMixtapeJsonLd emits MusicPlaylist with public tracks only', () => {
  const schema = buildMixtapeJsonLd({
    id: 'ce800366c10afa35',
    title: 'Creasy Drops',
    description: '',
    imageUrl: 'https://api.smol.xyz/image/cover.png?scale=16',
    tracks: [
      { Id: 'track1', Title: 'First Song', Public: 1 },
      { Id: 'track2', Title: 'Private Song', Public: 0 },
      { Id: 'track3', Title: 'Second Song', Public: 1 },
    ],
  });

  assert.equal(schema['@type'], 'MusicPlaylist');
  assert.equal(schema.numTracks, 2);
  assert.equal(schema.description, 'Listen to Creasy Drops (2 songs) on SMOL.');
  assert.deepEqual(schema.track, [
    { '@type': 'MusicRecording', position: 1, name: 'First Song', url: 'https://smol.xyz/track1' },
    { '@type': 'MusicRecording', position: 2, name: 'Second Song', url: 'https://smol.xyz/track3' },
  ]);
});

test('buildMixtapesIndexJsonLd emits CollectionPage ItemList for public mixtapes', () => {
  const schema = buildMixtapesIndexJsonLd({
    mixtapes: [
      { id: 'm1', title: 'Creasy Drops', description: 'Sick beats', trackCount: 3 },
      { id: 'm2', title: 'Late Night', description: '', trackCount: 5 },
    ],
  });

  assert.equal(schema['@type'], 'CollectionPage');
  assert.equal(schema.url, 'https://smol.xyz/mixtapes');
  const mainEntity = schema.mainEntity as { '@type': string; numberOfItems: number; itemListElement: unknown[] };
  assert.equal(mainEntity['@type'], 'ItemList');
  assert.equal(mainEntity.numberOfItems, 2);
  assert.deepEqual(mainEntity.itemListElement[0], {
    '@type': 'ListItem',
    position: 1,
    item: {
      '@type': 'MusicPlaylist',
      name: 'Creasy Drops',
      url: 'https://smol.xyz/mixtapes/m1',
      numTracks: 3,
      description: 'Sick beats',
    },
  });
  assert.deepEqual(mainEntity.itemListElement[1], {
    '@type': 'ListItem',
    position: 2,
    item: {
      '@type': 'MusicPlaylist',
      name: 'Late Night',
      url: 'https://smol.xyz/mixtapes/m2',
      numTracks: 5,
    },
  });
});
