import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendUniqueRadioTracks,
  collectRadioMixtapeTracks,
  isTrackAccepted,
  parsePersistedRadioSnapshot,
} from '../../src/utils/radioSession.ts';
import type { Track } from '../../src/utils/track.ts';

function makeTrack(id: string, overrides: Partial<Track> = {}): Track {
  return {
    key: `${id}:m-${id}`,
    smolId: id,
    musicId: `m-${id}`,
    src: `https://api.smol.xyz/song/m-${id}.mp3`,
    title: `Song ${id}`,
    artist: `artist-${id}`,
    coverUrl: `https://api.smol.xyz/image/${id}.png`,
    public: 1,
    ...overrides,
  };
}

test('isTrackAccepted requires liked, >=30s, or >=50% duration (not 4s beacon)', () => {
  assert.equal(isTrackAccepted(4, 180, false), false);
  assert.equal(isTrackAccepted(29.9, 180, false), false);
  assert.equal(isTrackAccepted(30, 180, false), true);
  assert.equal(isTrackAccepted(15, 28, false), true);
  assert.equal(isTrackAccepted(2, 180, true), true);
});

test('appendUniqueRadioTracks dedupes incoming tracks by smolId while preserving order', () => {
  const existing = [makeTrack('a'), makeTrack('b')];
  const incoming = [makeTrack('b'), makeTrack('c'), makeTrack('a'), makeTrack('d')];
  const merged = appendUniqueRadioTracks(existing, incoming);
  assert.deepEqual(
    merged.map((t) => t.smolId),
    ['a', 'b', 'c', 'd']
  );
});

test('collectRadioMixtapeTracks excludes skipped and private tracks and enforces 25-track cap', () => {
  const tracks = Array.from({ length: 30 }, (_, i) =>
    makeTrack(`t${i}`, { public: i === 2 ? 0 : 1 })
  );
  const skipped = new Set(['t1', 't3']);
  const picked = collectRadioMixtapeTracks(tracks, skipped);
  assert.equal(picked.length, 25);
  assert.ok(!picked.some((t) => t.smolId === 't1' || t.smolId === 't2' || t.smolId === 't3'));
  assert.equal(picked[0].smolId, 't0');
});

test('parsePersistedRadioSnapshot validates shape and rejects corrupt snapshots', () => {
  assert.equal(parsePersistedRadioSnapshot(null), null);
  assert.equal(parsePersistedRadioSnapshot('{bad'), null);
  assert.equal(parsePersistedRadioSnapshot(JSON.stringify({ v: 1, queue: [], index: 0 })), null);

  const valid = parsePersistedRadioSnapshot(
    JSON.stringify({
      v: 1,
      queue: [makeTrack('s1'), makeTrack('s2')],
      index: 0,
      radio: {
        seed: { id: 's1', title: 'Song s1', coverUrl: 'https://api.smol.xyz/image/s1.png' },
        cursor: 'tok.sig',
        source: 'vector',
        sessionSeed: 'abcd1234',
        exhausted: false,
      },
    })
  );
  assert.ok(valid);
  assert.equal(valid.radio.seed.id, 's1');
  assert.equal(valid.queue.length, 2);
});
