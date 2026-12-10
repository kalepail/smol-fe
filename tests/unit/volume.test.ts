import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_RESTORE_VOLUME,
  DEFAULT_VOLUME,
  DEFAULT_VOLUME_PREFS,
  MIN_RESTORE_VOLUME,
  VOLUME_STORAGE_KEY,
  clampVolume,
  isVolumeLocked,
  parseVolumePrefs,
  probeVolumeSupport,
  sanitizeVolumePrefs,
  withMuteToggled,
  withVolume,
} from '../../src/utils/volume.ts';

test('volume constants match the persistence contract', () => {
  assert.equal(VOLUME_STORAGE_KEY, 'smol:volume');
  assert.equal(DEFAULT_VOLUME, 1);
  assert.equal(MIN_RESTORE_VOLUME, 0.05);
  assert.equal(DEFAULT_RESTORE_VOLUME, 0.5);
  assert.deepEqual(DEFAULT_VOLUME_PREFS, {
    volume: 1,
    muted: false,
    lastNonZeroVolume: 1,
  });
});

test('clampVolume clamps finite numbers to [0, 1] and rejects hostile values', () => {
  assert.equal(clampVolume(0), 0);
  assert.equal(Object.is(clampVolume(-0), 0), true);
  assert.equal(clampVolume(0.27), 0.27);
  assert.equal(clampVolume(1), 1);
  assert.equal(clampVolume(-5), 0);
  assert.equal(clampVolume(999), 1);

  for (const hostile of [NaN, Infinity, -Infinity, '0.5', 'abc', '', true, false, null, undefined, {}, []]) {
    assert.equal(clampVolume(hostile), DEFAULT_VOLUME);
    assert.equal(clampVolume(hostile, 0.42), 0.42);
  }
});

test('parseVolumePrefs and sanitizeVolumePrefs handle missing, malformed, and hostile JSON', () => {
  const defaults = { volume: 1, muted: false, lastNonZeroVolume: 1 };

  assert.deepEqual(parseVolumePrefs(null), defaults);
  assert.deepEqual(parseVolumePrefs(undefined), defaults);
  assert.deepEqual(parseVolumePrefs(''), defaults);
  assert.deepEqual(parseVolumePrefs('{not-json'), defaults);
  assert.deepEqual(parseVolumePrefs('null'), defaults);
  assert.deepEqual(parseVolumePrefs('[]'), defaults);
  assert.deepEqual(parseVolumePrefs('"abc"'), defaults);
  assert.deepEqual(parseVolumePrefs('123'), defaults);
  assert.deepEqual(parseVolumePrefs('true'), defaults);
  assert.deepEqual(parseVolumePrefs('{}'), defaults);
  assert.deepEqual(parseVolumePrefs('{"volume":"abc"}'), defaults);
  assert.deepEqual(parseVolumePrefs('{"volume":true,"muted":false}'), defaults);
  assert.deepEqual(parseVolumePrefs('{"volume":null,"muted":false}'), defaults);
  assert.deepEqual(parseVolumePrefs('{"volume":1e999}'), defaults);

  assert.deepEqual(sanitizeVolumePrefs({ volume: NaN, muted: false }), defaults);
  assert.deepEqual(sanitizeVolumePrefs({ volume: Infinity, muted: false }), defaults);
  assert.deepEqual(sanitizeVolumePrefs({ volume: -Infinity, muted: false }), defaults);
});

test('sanitizeVolumePrefs preserves explicit muted with invalid volume and uses 0.5 restore fallback', () => {
  const mutedFallback = { volume: 0, muted: true, lastNonZeroVolume: 0.5 };

  assert.deepEqual(parseVolumePrefs('{"muted":true}'), mutedFallback);
  assert.deepEqual(parseVolumePrefs('{"muted":true,"volume":"bad"}'), mutedFallback);
  assert.deepEqual(parseVolumePrefs('{"muted":true,"volume":null}'), mutedFallback);
  assert.deepEqual(parseVolumePrefs('{"muted":true,"volume":false}'), mutedFallback);
  assert.deepEqual(parseVolumePrefs('{"muted":true,"volume":1e999}'), mutedFallback);
  assert.deepEqual(
    sanitizeVolumePrefs({ muted: true, volume: NaN, lastNonZeroVolume: Infinity }),
    mutedFallback
  );

  assert.deepEqual(parseVolumePrefs('{"muted":true,"volume":"bad","lastNonZeroVolume":0.35}'), {
    volume: 0,
    muted: true,
    lastNonZeroVolume: 0.35,
  });
  assert.deepEqual(parseVolumePrefs('{"muted":true,"volume":"bad","lastNonZeroVolume":0.01}'), {
    volume: 0,
    muted: true,
    lastNonZeroVolume: MIN_RESTORE_VOLUME,
  });
});

test('sanitizeVolumePrefs treats saved 0 or negative volume as muted with 0.5 fallback', () => {
  assert.deepEqual(parseVolumePrefs('{"volume":0}'), {
    volume: 0,
    muted: true,
    lastNonZeroVolume: 0.5,
  });
  assert.deepEqual(parseVolumePrefs('{"volume":0,"muted":false}'), {
    volume: 0,
    muted: true,
    lastNonZeroVolume: 0.5,
  });
  assert.deepEqual(parseVolumePrefs('{"volume":-5,"muted":false}'), {
    volume: 0,
    muted: true,
    lastNonZeroVolume: 0.5,
  });
  assert.deepEqual(parseVolumePrefs('{"volume":0,"muted":false,"lastNonZeroVolume":0.72}'), {
    volume: 0,
    muted: true,
    lastNonZeroVolume: 0.72,
  });
  assert.deepEqual(parseVolumePrefs('{"volume":0,"muted":false,"lastNonZeroVolume":0.02}'), {
    volume: 0,
    muted: true,
    lastNonZeroVolume: MIN_RESTORE_VOLUME,
  });
});

test('sanitizeVolumePrefs clamps > 1 and validates muted as a strict boolean', () => {
  assert.deepEqual(parseVolumePrefs('{"volume":999,"muted":false}'), {
    volume: 1,
    muted: false,
    lastNonZeroVolume: 1,
  });
  assert.deepEqual(parseVolumePrefs('{"volume":0.27,"muted":true}'), {
    volume: 0.27,
    muted: true,
    lastNonZeroVolume: 0.27,
  });
  assert.deepEqual(parseVolumePrefs('{"volume":0.27,"muted":"true"}'), {
    volume: 0.27,
    muted: false,
    lastNonZeroVolume: 0.27,
  });
  assert.deepEqual(parseVolumePrefs('{"volume":0.02,"muted":false}'), {
    volume: 0.02,
    muted: false,
    lastNonZeroVolume: MIN_RESTORE_VOLUME,
  });
});

test('withVolume updates volume, mutes at zero, unmutes when dragging up, and ignores invalid inputs', () => {
  const step1 = withVolume(DEFAULT_VOLUME_PREFS, 0.27);
  assert.deepEqual(step1, { volume: 0.27, muted: false, lastNonZeroVolume: 0.27 });

  // Dragging to 0 mutes while keeping previous lastNonZeroVolume intact
  const atZero = withVolume(step1, 0);
  assert.deepEqual(atZero, { volume: 0, muted: true, lastNonZeroVolume: 0.27 });

  // Negative value clamps to 0 and mutes
  const negZero = withVolume(step1, -2);
  assert.deepEqual(negZero, { volume: 0, muted: true, lastNonZeroVolume: 0.27 });

  // Dragging up from muted zero clears muted and updates both volume & lastNonZeroVolume
  const draggedUp = withVolume(atZero, 0.18);
  assert.deepEqual(draggedUp, { volume: 0.18, muted: false, lastNonZeroVolume: 0.18 });

  // Very quiet positive value stays audible but floors lastNonZeroVolume at MIN_RESTORE_VOLUME
  const whisper = withVolume(atZero, 0.02);
  assert.deepEqual(whisper, { volume: 0.02, muted: false, lastNonZeroVolume: MIN_RESTORE_VOLUME });

  // Overflow clamps to 1
  const maxed = withVolume(atZero, 4);
  assert.deepEqual(maxed, { volume: 1, muted: false, lastNonZeroVolume: 1 });

  // Hostile values leave prefs unchanged
  assert.deepEqual(withVolume(atZero, NaN), atZero);
  assert.deepEqual(withVolume(atZero, Infinity), atZero);
  assert.deepEqual(withVolume(atZero, '0.5'), atZero);
});

test('withMuteToggled round-trips volume and restores fallback from zero', () => {
  // 0.27 -> mute -> unmute -> 0.27
  const at27 = withVolume(DEFAULT_VOLUME_PREFS, 0.27);
  const muted = withMuteToggled(at27);
  assert.deepEqual(muted, { volume: 0.27, muted: true, lastNonZeroVolume: 0.27 });
  const unmuted = withMuteToggled(muted);
  assert.deepEqual(unmuted, { volume: 0.27, muted: false, lastNonZeroVolume: 0.27 });

  // Saved 0 with no prior non-zero history -> unmute -> 0.5
  const savedZero = parseVolumePrefs('{"volume":0}');
  assert.deepEqual(withMuteToggled(savedZero), {
    volume: DEFAULT_RESTORE_VOLUME,
    muted: false,
    lastNonZeroVolume: DEFAULT_RESTORE_VOLUME,
  });

  // Dragged to 0 from 0.27 -> unmute -> 0.27
  const draggedZero = withVolume(at27, 0);
  assert.deepEqual(withMuteToggled(draggedZero), {
    volume: 0.27,
    muted: false,
    lastNonZeroVolume: 0.27,
  });

  // Explicit muted with broken volume -> unmute -> 0.5
  const brokenMuted = parseVolumePrefs('{"muted":true,"volume":"nope"}');
  assert.deepEqual(withMuteToggled(brokenMuted), {
    volume: DEFAULT_RESTORE_VOLUME,
    muted: false,
    lastNonZeroVolume: DEFAULT_RESTORE_VOLUME,
  });
});

test('probeVolumeSupport verifies write, readback, and restoration across writable and broken targets', () => {
  // Writable target from 1, 0.25, and 0 (including unsupported :volume-locked throwing SyntaxError)
  for (const initial of [1, 0.25, 0]) {
    let current = initial;
    const target = {
      get volume() {
        return current;
      },
      set volume(v: number) {
        current = v;
      },
      matches(selector: string) {
        throw new SyntaxError(`Unsupported selector: ${selector}`);
      },
    };
    assert.equal(isVolumeLocked(target), false);
    assert.equal(probeVolumeSupport(target), true);
    assert.equal(current, initial);
  }

  // :volume-locked returning true wins even when volume setter echoes writes
  let lockedWrites = 0;
  let lockedVal = 1;
  const lockedTarget = {
    get volume() {
      return lockedVal;
    },
    set volume(v: number) {
      lockedWrites++;
      lockedVal = v;
    },
    matches(selector: string) {
      return selector === ':volume-locked';
    },
  };
  assert.equal(isVolumeLocked(lockedTarget), true);
  assert.equal(probeVolumeSupport(lockedTarget), false);
  assert.equal(lockedWrites, 0);

  // Read-only no-op setter returning 1
  const readOnly = {
    get volume() {
      return 1;
    },
    set volume(_v: number) {
      // no-op
    },
  };
  assert.equal(probeVolumeSupport(readOnly), false);

  // Throwing write
  const throwingWrite = {
    get volume() {
      return 1;
    },
    set volume(_v: number) {
      throw new Error('Write denied');
    },
  };
  assert.equal(probeVolumeSupport(throwingWrite), false);

  // Write succeeds, restore throws -> must return false
  let writeCount = 0;
  let throwRestoreVal = 1;
  const throwingRestore = {
    get volume() {
      return throwRestoreVal;
    },
    set volume(v: number) {
      writeCount++;
      if (writeCount === 2) throw new Error('Restore failed');
      throwRestoreVal = v;
    },
  };
  assert.equal(probeVolumeSupport(throwingRestore), false);

  // Write succeeds, restore is ignored (leaves 0.25 instead of 1) -> must return false
  let ignoredWrites = 0;
  let ignoredRestoreVal = 1;
  const ignoredRestore = {
    get volume() {
      return ignoredRestoreVal;
    },
    set volume(v: number) {
      ignoredWrites++;
      if (ignoredWrites === 1) ignoredRestoreVal = v;
      // Second write (restore) silently ignored
    },
  };
  assert.equal(probeVolumeSupport(ignoredRestore), false);

  // Non-finite initial volume -> false
  assert.equal(probeVolumeSupport({ volume: NaN }), false);
});
