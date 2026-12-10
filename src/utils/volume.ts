export const VOLUME_STORAGE_KEY = 'smol:volume';
export const DEFAULT_VOLUME = 1;
/** Minimum audible level restored on unmute so unmuting never produces silence. */
export const MIN_RESTORE_VOLUME = 0.05;
/** Fallback restore level when unmuting without any prior non-zero history. */
export const DEFAULT_RESTORE_VOLUME = 0.5;

export interface VolumePrefs {
  /** Linear gain in [0, 1]. */
  volume: number;
  muted: boolean;
  /** Last audible gain, in [MIN_RESTORE_VOLUME, 1]. */
  lastNonZeroVolume: number;
}

export const DEFAULT_VOLUME_PREFS: Readonly<VolumePrefs> = {
  volume: DEFAULT_VOLUME,
  muted: false,
  lastNonZeroVolume: DEFAULT_VOLUME,
};

export interface VolumeProbeTarget {
  volume: number;
  matches?(selector: string): boolean;
}

export function isVolumeLocked(target: VolumeProbeTarget): boolean {
  try {
    return typeof target.matches === 'function' && target.matches(':volume-locked');
  } catch {
    // Non-Safari 26 browsers throw SyntaxError on unsupported pseudo-classes.
    return false;
  }
}

/**
 * Silent synchronous write/read/restore probe. Verifies both that the interior
 * probe write sticks AND that restoring the original value sticks without throwing.
 */
export function probeVolumeSupport(target: VolumeProbeTarget): boolean {
  if (isVolumeLocked(target)) return false;
  let original: number;
  try {
    original = target.volume;
  } catch {
    return false;
  }
  if (typeof original !== 'number' || !Number.isFinite(original)) return false;

  const testValue = original > 0.5 ? 0.25 : 0.75;
  let writeOk = false;
  let restoreOk = false;
  try {
    target.volume = testValue;
    const readback = target.volume;
    writeOk =
      typeof readback === 'number' &&
      Number.isFinite(readback) &&
      Math.abs(readback - testValue) < 0.001;
  } catch {
    writeOk = false;
  } finally {
    try {
      target.volume = original;
      const restored = target.volume;
      restoreOk =
        typeof restored === 'number' &&
        Number.isFinite(restored) &&
        Math.abs(restored - original) < 0.001;
    } catch {
      restoreOk = false;
    }
  }
  return writeOk && restoreOk;
}

export function clampVolume(value: unknown, fallback = DEFAULT_VOLUME): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(1, Math.max(0, value));
  return clamped === 0 ? 0 : clamped;
}

function sanitizeLastNonZero(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const clamped = clampVolume(value, 0);
  if (clamped <= 0) return null;
  return Math.max(MIN_RESTORE_VOLUME, clamped);
}

/**
 * Accepts any parsed JSON value (primitives, arrays, partial or hostile objects)
 * and normalizes it into a valid VolumePrefs record.
 */
export function sanitizeVolumePrefs(raw: unknown): VolumePrefs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_VOLUME_PREFS };
  }

  const record = raw as Record<string, unknown>;
  const hasValidVolume = typeof record.volume === 'number' && Number.isFinite(record.volume);
  const parsedVolume = hasValidVolume ? clampVolume(record.volume, DEFAULT_VOLUME) : null;
  const parsedLast = sanitizeLastNonZero(record.lastNonZeroVolume);
  const explicitMuted = record.muted === true;

  if (parsedVolume === null) {
    if (explicitMuted) {
      return {
        volume: 0,
        muted: true,
        lastNonZeroVolume: parsedLast ?? DEFAULT_RESTORE_VOLUME,
      };
    }
    return { ...DEFAULT_VOLUME_PREFS };
  }

  if (parsedVolume === 0) {
    return {
      volume: 0,
      muted: true,
      lastNonZeroVolume: parsedLast ?? DEFAULT_RESTORE_VOLUME,
    };
  }

  return {
    volume: parsedVolume,
    muted: explicitMuted,
    lastNonZeroVolume: parsedLast ?? Math.max(MIN_RESTORE_VOLUME, parsedVolume),
  };
}

export function parseVolumePrefs(text: string | null | undefined): VolumePrefs {
  if (!text) return { ...DEFAULT_VOLUME_PREFS };
  try {
    return sanitizeVolumePrefs(JSON.parse(text));
  } catch {
    return { ...DEFAULT_VOLUME_PREFS };
  }
}

/**
 * Apply a new slider volume in [0, 1].
 * Positive input clears mute and updates lastNonZeroVolume;
 * zero (or negative clamped to zero) mutes while preserving lastNonZeroVolume.
 */
export function withVolume(prefs: VolumePrefs, value: unknown): VolumePrefs {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { ...prefs };
  }
  const volume = clampVolume(value, prefs.volume);
  const safeLast = sanitizeLastNonZero(prefs.lastNonZeroVolume) ?? DEFAULT_RESTORE_VOLUME;
  if (volume > 0) {
    return {
      volume,
      muted: false,
      lastNonZeroVolume: Math.max(MIN_RESTORE_VOLUME, volume),
    };
  }
  return {
    volume: 0,
    muted: true,
    lastNonZeroVolume: safeLast,
  };
}

/**
 * Toggle mute state. Unmuting from 0 restores lastNonZeroVolume (floor MIN_RESTORE_VOLUME,
 * fallback DEFAULT_RESTORE_VOLUME).
 */
export function withMuteToggled(prefs: VolumePrefs): VolumePrefs {
  const safeLast = sanitizeLastNonZero(prefs.lastNonZeroVolume) ?? DEFAULT_RESTORE_VOLUME;
  if (prefs.muted || prefs.volume <= 0) {
    const restored = prefs.volume > 0 ? clampVolume(prefs.volume, safeLast) : safeLast;
    return {
      volume: restored,
      muted: false,
      lastNonZeroVolume: Math.max(MIN_RESTORE_VOLUME, restored),
    };
  }
  const current = clampVolume(prefs.volume, safeLast);
  return {
    volume: current,
    muted: true,
    lastNonZeroVolume: Math.max(MIN_RESTORE_VOLUME, current),
  };
}
