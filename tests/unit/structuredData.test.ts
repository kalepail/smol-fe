import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMixtapeJsonLd,
  buildSongJsonLd,
  dedupeStyleTags,
  mixtapeMetaDescription,
  serializeJsonLd,
} from '../../src/utils/structuredData.ts';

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

test('buildMixtapeJsonLd emits MusicPlaylist with public tracks only', () => {
  const schema = buildMixtapeJsonLd({
    id: 'ce800366c10afa35',
    title: 'Creasy Drops',
    description: '',
    imageUrl: 'https://api.smol.xyz/image/cover.png?scale=16',
    tracks: [
      { id: 'track1', title: 'First Song', public: 1 },
      { id: 'track2', title: 'Private Song', public: 0 },
      { id: 'track3', title: 'Second Song', public: 1 },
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
