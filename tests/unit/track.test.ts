import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toMixtapeTrack, toTrack } from '../../src/utils/track.ts';

test('P2-1: toTrack & toMixtapeTrack fall back to shortened Address when username fields are missing', () => {
  const address = 'CFIXTUREUSER0000000000000000000000000000000000000000000001';
  const smol = {
    Id: 'smol-addr-fallback',
    Title: 'Unnamed Artist Track',
    Song_1: 'music-1',
    Address: address,
    Public: 1,
  };

  const mixtapeTrack = toMixtapeTrack(smol);
  assert.equal(mixtapeTrack.creator, 'CFIXTU…0001');

  const track = toTrack(smol);
  assert.ok(track);
  assert.equal(track.artist, 'CFIXTU…0001');
});

test('P2-1: explicit creator/username takes precedence over Address fallback and missing Address stays null/undefined', () => {
  const named = toTrack({
    Id: 'smol-named',
    Title: 'Named Track',
    Song_1: 'music-2',
    Username: 'Fixture Artist',
    Address: 'CFIXTUREUSER0000000000000000000000000000000000000000000001',
    Public: 1,
  });
  assert.equal(named?.artist, 'Fixture Artist');

  const anonymous = toTrack({
    Id: 'smol-anon',
    Title: 'Anon Track',
    Song_1: 'music-3',
    Public: 1,
  });
  assert.equal(anonymous?.artist, undefined);
});
