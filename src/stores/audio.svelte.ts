import type { Smol } from '../types/domain';
import { shortenAddress } from '../utils/address';
import { toTrack, trackKey, type Track } from '../utils/track';
import {
  fetchNextRadioBatch,
  mintRadioSessionSeed,
  startSongRadio,
} from '../services/api/radio';
import { dismissToastsByTag, toast } from './toast.svelte';
import {
  appendUniqueRadioTracks,
  collectRadioMixtapeTracks,
  isTrackAccepted,
  parsePersistedRadioSnapshot,
  RADIO_REFILL_THRESHOLD,
  RADIO_SESSION_STORAGE_KEY,
  type PersistedRadioSnapshot,
  type RadioStationState,
} from '../utils/radioSession';
import {
  DEFAULT_VOLUME_PREFS,
  VOLUME_STORAGE_KEY,
  isVolumeLocked,
  parseVolumePrefs,
  probeVolumeSupport,
  withMuteToggled,
  withVolume,
  type VolumePrefs,
} from '../utils/volume';

type Status = 'idle' | 'loading' | 'playing' | 'paused' | 'error';
type QueueOptions = { id?: string; album?: string; wrap?: boolean };
type AudioSession = EventTarget & { readonly state: 'active' | 'inactive' | 'interrupted' };

const state = $state({
  ready: false,
  track: null as Track | null,
  queue: [] as Track[],
  queueId: undefined as string | undefined,
  queueLabel: undefined as string | undefined,
  index: -1,
  status: 'idle' as Status,
  buffering: false,
  currentTime: 0,
  duration: 0,
  seekable: false,
  message: '',
  mode: 'queue' as 'queue' | 'radio',
  endedSingleTrack: false,
  radio: null as RadioStationState | null,
  upNextOpen: false,
  volume: DEFAULT_VOLUME_PREFS.volume,
  muted: DEFAULT_VOLUME_PREFS.muted,
  lastNonZeroVolume: DEFAULT_VOLUME_PREFS.lastNonZeroVolume,
  volumeControlSupported: false,
});
export const player: Readonly<typeof state> = state;

let audio: HTMLAudioElement | undefined;
let media: MediaSession | undefined;
let audioSession: AudioSession | undefined;
let queueOptions: QueueOptions = {};
let wantsPlayback = false;
let preventAutomaticResume = false;
let playRequest = 0;
let fallbackUsed = false;
let resumePosition: number | undefined;
let stallTimer: ReturnType<typeof setTimeout> | undefined;
let radioGeneration = 0;
let radioAbort: AbortController | undefined;
let inflightRefillCursor: string | null = null;
let pendingAdvanceAfterRefill = false;
const acceptedRadioIds = new Set<string>();
const likedRadioIds = new Set<string>();
const skippedRadioIds = new Set<string>();
const STALL_TIMEOUT = 12_000;
const PLAY_BEACON_MS = 4_000;
let playSessionMusicId: string | null = null;
let playSessionSmolId: string | null = null;
let playBeaconSent = false;
let playAccumulatedMs = 0;
let playSegmentStartMs: number | null = null;
let playBeaconTimer: ReturnType<typeof setTimeout> | undefined;

function clearPlayBeaconTimer() {
  if (playBeaconTimer !== undefined) {
    clearTimeout(playBeaconTimer);
    playBeaconTimer = undefined;
  }
}

function pausePlayBeacon() {
  clearPlayBeaconTimer();
  if (playSegmentStartMs !== null) {
    playAccumulatedMs += Math.max(0, Date.now() - playSegmentStartMs);
    playSegmentStartMs = null;
  }
}

function resetPlayBeacon(musicId: string | null, smolId: string | null = null) {
  clearPlayBeaconTimer();
  playSessionMusicId = musicId;
  playSessionSmolId = smolId;
  playBeaconSent = false;
  playAccumulatedMs = 0;
  playSegmentStartMs = null;
}

function sendPlayBeacon(musicId: string, smolId: string | null) {
  const apiUrl = import.meta.env.PUBLIC_API_URL?.replace(/\/$/, '');
  if (!apiUrl || !musicId) return;
  const headers: Record<string, string> = {};
  let body: string | undefined;
  if (smolId) {
    headers['X-Smol-Id'] = smolId;
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify({ smolId });
  }
  try {
    void fetch(`${apiUrl}/plays/${encodeURIComponent(musicId)}`, {
      method: 'POST',
      credentials: 'include',
      keepalive: true,
      headers,
      body,
    }).catch(() => {
      // Play beacon is strictly best-effort and fail-silent.
    });
  } catch {
    // Ignore synchronous environment errors.
  }
}

function resumePlayBeacon() {
  if (!audio || !state.track || playBeaconSent) return;
  if (audio.paused || audio.ended || state.buffering || state.status !== 'playing') return;
  const musicId = playSessionMusicId ?? state.track.musicId;
  if (!musicId) return;
  const smolId = playSessionSmolId ?? state.track.smolId ?? null;
  playSessionMusicId = musicId;
  playSessionSmolId = smolId;

  if (playSegmentStartMs === null) {
    playSegmentStartMs = Date.now();
  }
  const elapsed = playAccumulatedMs + Math.max(0, Date.now() - playSegmentStartMs);
  const remaining = PLAY_BEACON_MS - elapsed;
  if (remaining <= 0) {
    clearPlayBeaconTimer();
    playAccumulatedMs = elapsed;
    playSegmentStartMs = null;
    playBeaconSent = true;
    sendPlayBeacon(musicId, smolId);
    return;
  }

  clearPlayBeaconTimer();
  playBeaconTimer = setTimeout(() => {
    playBeaconTimer = undefined;
    resumePlayBeacon();
  }, remaining);
}

function syncTime() {
  if (!audio) return;
  state.duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
  state.currentTime = Number.isFinite(audio.currentTime) ? Math.max(0, audio.currentTime) : 0;
  state.seekable = state.duration > 0 && audio.seekable.length > 0;
  if (state.mode === 'radio' && state.track && isTrackAccepted(state.currentTime, state.duration, state.track.liked)) {
    acceptedRadioIds.add(state.track.smolId);
  }
}

function syncPosition() {
  if (!audio || !media?.setPositionState) return;
  syncTime();
  const { duration, currentTime } = state;
  const playbackRate = audio.playbackRate;
  try {
    if (duration > 0 && Number.isFinite(playbackRate) && playbackRate > 0) {
      media.setPositionState({ duration, position: Math.min(currentTime, duration), playbackRate });
    } else {
      media.setPositionState();
    }
  } catch {
    // Some browsers expose only a subset of Media Session.
  }
}

function publishMetadata() {
  if (!media || typeof MediaMetadata === 'undefined') return;
  const track = state.track;
  const album =
    state.mode === 'radio' && state.radio
      ? `Radio · ${state.radio.seed.title}`
      : queueOptions.album || 'SMOL';
  media.metadata = track ? new MediaMetadata({
    title: track.title,
    artist: track.artist || 'SMOL',
    album,
    artwork: [4, 8].map((scale) => ({
      src: `${track.coverUrl}?scale=${scale}`,
      sizes: `${scale * 64}x${scale * 64}`,
      type: 'image/png',
    })),
  }) : null;
}

function clearBuffering() {
  clearTimeout(stallTimer);
  stallTimer = undefined;
  state.buffering = false;
}

function requestPlay() {
  if (!audio || !state.track) return;
  const request = ++playRequest;
  // Keep this call in the originating gesture, remote action or ended event.
  void audio.play().catch((error: DOMException) => {
    if (request !== playRequest || !wantsPlayback) return;
    if (error.name === 'NotAllowedError') {
      fail('Tap Retry to start playback.');
    } else if (error.name === 'AbortError') {
      pause();
    } else {
      recover();
    }
  });
}

function loadSource(src: string, autoplay: boolean, position = 0) {
  if (!audio) return;
  ++playRequest;
  clearBuffering();
  pausePlayBeacon();
  wantsPlayback = autoplay;
  resumePosition = position > 0 ? position : undefined;
  state.status = autoplay ? 'loading' : 'paused';
  state.message = '';
  state.duration = 0;
  state.currentTime = 0;
  state.seekable = false;
  audio.src = src;
  audio.load();
  if (media) media.playbackState = 'paused';
  syncPosition();
  if (autoplay) requestPlay();
}

function fail(message: string) {
  ++playRequest;
  clearBuffering();
  pausePlayBeacon();
  wantsPlayback = false;
  audio?.pause();
  state.status = 'error';
  state.message = message;
  if (media) media.playbackState = 'paused';
  syncPosition();
}

function recover() {
  const track = state.track;
  if (!audio || !track || state.status === 'error') return;
  if (wantsPlayback && !fallbackUsed && track.fallbackSrc) {
    fallbackUsed = true;
    loadSource(track.fallbackSrc, true, resumePosition ?? state.currentTime);
  } else {
    fail('Playback couldn’t continue.');
  }
}

function handleBuffering() {
  if (!audio || !wantsPlayback || audio.paused || audio.ended || audio.readyState >= audio.HAVE_FUTURE_DATA) return;
  state.buffering = true;
  pausePlayBeacon();
  stallTimer ??= setTimeout(() => {
    stallTimer = undefined;
    if (audio && wantsPlayback && !audio.paused && audio.readyState < audio.HAVE_FUTURE_DATA) recover();
    else clearBuffering();
  }, STALL_TIMEOUT);
}

function applyResumePosition() {
  if (!audio || resumePosition === undefined || !audio.seekable.length) return;
  const position = resumePosition;
  resumePosition = undefined;
  seek(position);
}

function handlePause() {
  if (!audio?.paused || !state.track || state.status === 'error') return;
  ++playRequest;
  wantsPlayback = false;
  clearBuffering();
  pausePlayBeacon();
  state.status = 'paused';
  if (media) media.playbackState = 'paused';
  syncPosition();
}

function handlePlay() {
  if (!audio || audio.paused || !state.track) return;
  if (preventAutomaticResume) {
    pause();
    return;
  }
  wantsPlayback = true;
  if (media) media.playbackState = 'playing';
  syncPosition();
}

function handlePlaying() {
  if (!audio || audio.paused || !state.track || !wantsPlayback) return;
  clearBuffering();
  state.status = 'playing';
  if (media) media.playbackState = 'playing';
  syncPosition();
  resumePlayBeacon();
}

function handleEnded() {
  if (!audio?.ended || !state.track || !wantsPlayback) return;
  pausePlayBeacon();
  if (state.mode === 'radio') {
    acceptedRadioIds.add(state.track.smolId);
  }
  if (selectAdjacent(1)) return;
  if (state.mode === 'radio' && state.radio && (state.radio.loading || state.radio.refilling)) {
    pendingAdvanceAfterRefill = true;
    return;
  }
  wantsPlayback = false;
  clearBuffering();
  state.status = 'paused';
  if (state.mode === 'queue' && state.queue.length === 1) {
    state.endedSingleTrack = true;
  }
  if (media) media.playbackState = 'paused';
  syncPosition();
}

function watchAudioOutput(element: HTMLAudioElement) {
  const devices = navigator.mediaDevices;
  if (!devices?.enumerateDevices) return;
  let outputGroup: string | undefined;
  let revision = 0;

  async function refreshOutput() {
    const request = ++revision;
    try {
      const outputs = (await devices.enumerateDevices()).filter((device) => device.kind === 'audiooutput');
      if (revision !== request) return;
      const sinkId = element.sinkId || 'default';
      const selected = outputs.find((device) => device.deviceId === sinkId);
      // Only act on a known selected output. Browsers may redact output IDs and groups.
      const disconnected = outputGroup && !outputs.some((device) => device.groupId === outputGroup);
      outputGroup = selected?.groupId;
      if (disconnected && outputs.length && state.track) {
        preventAutomaticResume = true;
        pause();
      }
    } catch {
      // Where output identity is unavailable, follow the element's own pause event.
    }
  }

  void refreshOutput();
  devices.addEventListener('devicechange', refreshOutput);
}

function detectVolumeControl(element: HTMLAudioElement): boolean {
  if (isVolumeLocked(element)) return false;
  try {
    const probe = document.createElement('audio');
    if (isVolumeLocked(probe)) return false;
    probe.volume = 0.5;
    if (!Number.isFinite(probe.volume) || Math.abs(probe.volume - 0.5) >= 0.001) {
      return false;
    }
  } catch {
    return false;
  }
  return probeVolumeSupport(element);
}

function readVolumePrefs(): VolumePrefs {
  try {
    return parseVolumePrefs(window.localStorage.getItem(VOLUME_STORAGE_KEY));
  } catch {
    return { ...DEFAULT_VOLUME_PREFS };
  }
}

function persistVolumePrefs() {
  try {
    const { volume, muted, lastNonZeroVolume } = state;
    window.localStorage.setItem(
      VOLUME_STORAGE_KEY,
      JSON.stringify({ volume, muted, lastNonZeroVolume })
    );
  } catch {
    // Blocked or full storage: live volume still works for this session.
  }
}

function writeElementVolume(target: HTMLAudioElement, level: number): boolean {
  if (isVolumeLocked(target)) return false;
  try {
    target.volume = level;
    return Number.isFinite(target.volume) && Math.abs(target.volume - level) <= 0.01;
  } catch {
    return false;
  }
}

function applyVolume() {
  if (!audio) return;
  const shouldMute = state.muted || state.volume === 0;
  if (shouldMute) {
    audio.muted = true;
    if (state.volumeControlSupported && !writeElementVolume(audio, state.volume)) {
      state.volumeControlSupported = false;
    }
    return;
  }
  // Set gain BEFORE clearing muted so unmuting / dragging up from zero never bursts at the old gain.
  if (state.volumeControlSupported && !writeElementVolume(audio, state.volume)) {
    state.volumeControlSupported = false;
  }
  audio.muted = false;
}

export function attach(element: HTMLAudioElement) {
  if (audio) return;
  audio = element;
  media = navigator.mediaSession;
  audioSession = (navigator as Navigator & { audioSession?: AudioSession }).audioSession;

  // Detect writable volume on the silent unplayed element BEFORE hydration and playback.
  state.volumeControlSupported = detectVolumeControl(element);
  Object.assign(state, readVolumePrefs());
  applyVolume();

  element.addEventListener('play', handlePlay);
  element.addEventListener('playing', handlePlaying);
  element.addEventListener('pause', () => {
    // The browser also emits pause just before ended. Let ended advance the queue.
    if (!element.ended) handlePause();
  });
  element.addEventListener('ended', handleEnded);
  element.addEventListener('waiting', handleBuffering);
  element.addEventListener('stalled', handleBuffering);
  element.addEventListener('canplay', () => {
    clearBuffering();
    applyResumePosition();
    syncTime();
    if (!element.paused && !element.ended && state.status === 'playing') {
      resumePlayBeacon();
    }
  });
  element.addEventListener('error', () => {
    if (element.error && state.track) recover();
  });
  element.addEventListener('timeupdate', syncTime);
  element.addEventListener('durationchange', syncPosition);
  element.addEventListener('loadedmetadata', () => {
    applyResumePosition();
    syncPosition();
  });
  element.addEventListener('seeking', pausePlayBeacon);
  element.addEventListener('seeked', () => {
    syncPosition();
    if (!element.paused && !element.ended && !state.buffering && state.status === 'playing') {
      resumePlayBeacon();
    }
  });
  element.addEventListener('ratechange', syncPosition);
  watchAudioOutput(element);

  const actions: [MediaSessionAction, MediaSessionActionHandler][] = [
    ['play', play],
    ['pause', pause],
    ['previoustrack', previous],
    ['nexttrack', next],
    ['seekto', ({ seekTime }) => { if (seekTime !== undefined) seek(seekTime); }],
  ];
  for (const [action, handler] of actions) {
    try {
      media?.setActionHandler(action, handler);
    } catch {
      // An unsupported action must not prevent registration of the others.
    }
  }
  state.ready = true;
  restoreRadioSnapshot();
}

function persistRadioSnapshot() {
  if (typeof window === 'undefined') return;
  try {
    if (state.mode !== 'radio' || !state.radio || !state.queue.length || state.index < 0) {
      window.sessionStorage.removeItem(RADIO_SESSION_STORAGE_KEY);
      return;
    }
    const snapshot: PersistedRadioSnapshot = {
      v: 1,
      queue: state.queue.map((t) => ({ ...t })),
      index: state.index,
      radio: {
        seed: { ...state.radio.seed },
        cursor: state.radio.cursor,
        source: state.radio.source,
        sessionSeed: state.radio.sessionSeed,
        exhausted: state.radio.exhausted,
      },
    };
    window.sessionStorage.setItem(RADIO_SESSION_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

function restoreRadioSnapshot() {
  if (typeof window === 'undefined' || !audio || state.track) return;
  try {
    const snap = parsePersistedRadioSnapshot(window.sessionStorage.getItem(RADIO_SESSION_STORAGE_KEY));
    if (!snap) return;
    const restoredTrack = snap.queue[snap.index];
    if (!restoredTrack) return;
    state.queue = snap.queue;
    state.index = snap.index;
    state.track = restoredTrack;
    state.mode = 'radio';
    state.endedSingleTrack = false;
    state.radio = {
      ...snap.radio,
      loading: false,
      refilling: false,
      error: null,
    };
    resetPlayBeacon(restoredTrack.musicId, restoredTrack.smolId);
    publishMetadata();
    loadSource(restoredTrack.src, false);
  } catch {
    // Ignore malformed or blocked storage.
  }
}

function clearRadioInternal() {
  ++radioGeneration;
  radioAbort?.abort();
  radioAbort = undefined;
  inflightRefillCursor = null;
  pendingAdvanceAfterRefill = false;
  acceptedRadioIds.clear();
  likedRadioIds.clear();
  skippedRadioIds.clear();
  state.mode = 'queue';
  state.radio = null;
  state.endedSingleTrack = false;
  persistRadioSnapshot();
}

function select(index: number) {
  const track = state.queue[index];
  if (!track) return;
  state.index = index;
  state.track = track;
  state.endedSingleTrack = false;
  fallbackUsed = false;
  preventAutomaticResume = false;
  resetPlayBeacon(track.musicId, track.smolId);
  publishMetadata();
  loadSource(track.src, true);
  if (state.mode === 'radio') {
    persistRadioSnapshot();
    maybePrefetchRadio();
  }
}

export function playQueue(tracks: readonly Track[], start: number, options: QueueOptions = {}) {
  if (!audio || !tracks[start]) return;
  clearRadioInternal();
  state.queue = tracks.map((track) => ({ ...track }));
  queueOptions = { ...options };
  state.queueId = options.id;
  state.queueLabel = options.album;
  select(start);
}

export function playSmolQueue(smols: Smol[], smol: Smol, options?: QueueOptions) {
  if (!smol.Song_1) return;
  const key = trackKey(smol.Id, smol.Song_1);
  if (state.track?.key === key) {
    toggle();
    return;
  }
  const tracks = smols.map((item) => toTrack(item)).filter((track) => track !== null);
  playQueue(tracks, tracks.findIndex((track) => track.key === key), options);
}

export function updateTrack(track: Track) {
  const current = state.track;
  if (current?.key !== track.key) return;
  if (track.public !== undefined) {
    current.public = track.public;
    for (const queued of state.queue) {
      if (queued.smolId === track.smolId) queued.public = track.public;
    }
  }
  if (track.liked !== undefined) {
    current.liked = track.liked;
  }
  if (track.address && !current.address) {
    current.address = track.address;
  }
  if (track.artist !== undefined && current.artist !== track.artist) {
    current.artist = track.artist;
    publishMetadata();
  }
  const sourceChanged = current.src !== track.src;
  if (!sourceChanged) {
    current.fallbackSrc ??= track.fallbackSrc;
    return;
  }
  const autoplay = wantsPlayback && !audio?.paused;
  const position = resumePosition ?? state.currentTime;
  current.src = track.src;
  current.fallbackSrc = track.fallbackSrc;
  fallbackUsed = false;
  loadSource(track.src, autoplay, position);
}

export function play() {
  if (!audio || !state.track || wantsPlayback) return;
  preventAutomaticResume = false;
  if (state.status === 'error') {
    fallbackUsed = false;
    loadSource(state.track.src, true, resumePosition ?? state.currentTime);
    return;
  }
  wantsPlayback = true;
  state.status = 'loading';
  requestPlay();
}

export function pause() {
  if (!audio || !state.track) return;
  if (audioSession?.state === 'interrupted') preventAutomaticResume = true;
  ++playRequest;
  wantsPlayback = false;
  audio.pause();
  handlePause();
}

export function toggle() {
  if (wantsPlayback) pause();
  else play();
}

function selectAdjacent(offset: number): boolean {
  const size = state.queue.length;
  if (!size) return false;
  const index = state.index + offset;
  if (!queueOptions.wrap && (index < 0 || index >= size)) return false;
  select((index + size) % size);
  return true;
}

export function next() {
  if (state.mode === 'radio' && state.track) {
    if (isTrackAccepted(state.currentTime, state.duration, state.track.liked)) {
      acceptedRadioIds.add(state.track.smolId);
    } else {
      skippedRadioIds.add(state.track.smolId);
    }
  }
  selectAdjacent(1);
}
export function previous() { selectAdjacent(-1); }

function maybePrefetchRadio() {
  if (state.mode !== 'radio' || !state.radio) return;
  const radioState = state.radio;
  if (radioState.loading || radioState.refilling || radioState.exhausted || !radioState.cursor) return;
  const remaining = state.queue.length - 1 - state.index;
  if (remaining > RADIO_REFILL_THRESHOLD) return;
  if (inflightRefillCursor === radioState.cursor) return;

  const parentCursor = radioState.cursor;
  const gen = radioGeneration;
  inflightRefillCursor = parentCursor;
  radioState.refilling = true;
  radioState.error = null;

  const controller = new AbortController();
  radioAbort = controller;

  void fetchNextRadioBatch({
    seedId: radioState.seed.id,
    cursor: parentCursor,
    limit: 10,
    acceptedIds: [...acceptedRadioIds].slice(-8),
    likedIds: [...likedRadioIds].slice(-8),
    skippedIds: [...skippedRadioIds].slice(-8),
    signal: controller.signal,
  })
    .then((response) => {
      if (gen !== radioGeneration || state.mode !== 'radio' || !state.radio) return;
      if (state.radio.cursor !== parentCursor) return;

      const incoming = response.tracks
        .map((smol) => toTrack(smol))
        .filter((track): track is Track => track !== null);
      if (incoming.length > 0) {
        state.queue = appendUniqueRadioTracks(state.queue, incoming);
      }
      state.radio.cursor = response.cursor;
      state.radio.source = response.source;
      state.radio.exhausted = response.exhausted || (!response.cursor && incoming.length === 0);
      state.radio.refilling = false;
      persistRadioSnapshot();

      if (pendingAdvanceAfterRefill) {
        pendingAdvanceAfterRefill = false;
        selectAdjacent(1);
      }
    })
    .catch((err) => {
      if (controller.signal.aborted || gen !== radioGeneration || !state.radio) return;
      state.radio.refilling = false;
      state.radio.error = err instanceof Error ? err.message : 'Could not load more radio songs.';
      if (pendingAdvanceAfterRefill) {
        pendingAdvanceAfterRefill = false;
        wantsPlayback = false;
        state.status = 'paused';
        if (media) media.playbackState = 'paused';
      }
    })
    .finally(() => {
      if (inflightRefillCursor === parentCursor) {
        inflightRefillCursor = null;
      }
    });
}

export function setUpNextOpen(open: boolean) {
  state.upNextOpen = open;
  if (open) dismissToastsByTag('radio-status');
}

export function toggleUpNext() {
  state.upNextOpen = !state.upNextOpen;
  if (state.upNextOpen) dismissToastsByTag('radio-status');
}

export function startRadio(seedTrack: Track, options: { openUpNext?: boolean } = {}) {
  if (!audio || !seedTrack?.smolId) return;

  // Already running a station seeded by this exact song: open Up Next instead of restarting or toggling off.
  if (state.mode === 'radio' && state.radio?.seed.id === seedTrack.smolId) {
    state.upNextOpen = true;
    return;
  }

  const gen = ++radioGeneration;
  radioAbort?.abort();
  const controller = new AbortController();
  radioAbort = controller;
  inflightRefillCursor = null;
  pendingAdvanceAfterRefill = false;
  acceptedRadioIds.clear();
  likedRadioIds.clear();
  skippedRadioIds.clear();

  const isCurrentSeed = state.track?.smolId === seedTrack.smolId;
  const seedJustEnded = isCurrentSeed && (state.endedSingleTrack || Boolean(audio.ended));
  const sessionSeed = mintRadioSessionSeed();

  queueOptions = {};
  state.queueId = undefined;
  state.queueLabel = undefined;
  state.endedSingleTrack = false;
  state.mode = 'radio';
  state.radio = {
    seed: {
      id: seedTrack.smolId,
      title: seedTrack.title,
      artist: seedTrack.artist,
      coverUrl: seedTrack.coverUrl,
    },
    cursor: null,
    source: 'vector',
    sessionSeed,
    loading: true,
    refilling: false,
    exhausted: false,
    error: null,
  };
  if (options.openUpNext) {
    state.upNextOpen = true;
    dismissToastsByTag('radio-status');
  } else if (!state.upNextOpen) {
    toast.info('Radio on', {
      tag: 'radio-status',
      duration: 3000,
      actionLabel: 'Up Next',
      onAction: () => {
        setUpNextOpen(true);
      },
    });
  }

  if (isCurrentSeed && state.track) {
    // Rule 1: Never restart the current track; replace everything after it.
    state.queue = [state.track];
    state.index = 0;
    publishMetadata();
    if (!seedJustEnded && audio.paused && state.status !== 'loading') {
      play();
    }
  } else {
    state.queue = [{ ...seedTrack }];
    select(0);
  }

  void startSongRadio({
    seedId: seedTrack.smolId,
    mode: 'balanced',
    limit: 10,
    sessionSeed,
    signal: controller.signal,
  })
    .then((response) => {
      if (gen !== radioGeneration || state.mode !== 'radio' || !state.radio) return;
      const incoming = response.tracks
        .map((smol) => toTrack(smol))
        .filter((track): track is Track => track !== null);
      if (incoming.length > 0) {
        state.queue = appendUniqueRadioTracks(state.queue, incoming);
      }
      state.radio.cursor = response.cursor;
      state.radio.source = response.source;
      state.radio.loading = false;
      state.radio.exhausted = response.exhausted || incoming.length === 0;
      if (incoming.length === 0) {
        state.radio.error = 'No similar songs found yet for this track.';
      }
      persistRadioSnapshot();

      if ((seedJustEnded || pendingAdvanceAfterRefill) && state.queue.length > state.index + 1) {
        pendingAdvanceAfterRefill = false;
        select(state.index + 1);
      }
    })
    .catch((err) => {
      if (controller.signal.aborted || gen !== radioGeneration || !state.radio) return;
      state.radio.loading = false;
      state.radio.exhausted = true;
      state.radio.error = err instanceof Error ? err.message : 'Could not start radio right now.';
      pendingAdvanceAfterRefill = false;
    });
}

export function stopRadio() {
  if (state.mode !== 'radio') return;
  const current = state.track;
  clearRadioInternal();
  if (current) {
    state.queue = [current];
    state.index = 0;
  } else {
    state.queue = [];
    state.index = -1;
  }
  state.queueId = undefined;
  state.queueLabel = undefined;
  state.upNextOpen = false;
  publishMetadata();
  toast.info('Radio stopped', { tag: 'radio-status', duration: 2500 });
}

export function jumpToQueueIndex(index: number) {
  if (index < 0 || index >= state.queue.length) return;
  if (index === state.index) {
    toggle();
    return;
  }
  select(index);
}

export function removeFromQueue(index: number) {
  if (index < 0 || index >= state.queue.length || index === state.index) return;
  const [removed] = state.queue.splice(index, 1);
  if (index < state.index) {
    state.index -= 1;
  }
  if (state.mode === 'radio' && removed) {
    skippedRadioIds.add(removed.smolId);
    persistRadioSnapshot();
    maybePrefetchRadio();
  }
}

export function getRadioMixtapeTracks(): Track[] {
  return collectRadioMixtapeTracks(state.queue, skippedRadioIds);
}

export function seek(seconds: number) {
  if (!audio || !Number.isFinite(seconds) || !audio.seekable.length || !Number.isFinite(audio.duration)) return;
  const target = Math.max(0, Math.min(seconds, audio.duration));
  let nearest = audio.seekable.start(0);
  for (let i = 0; i < audio.seekable.length; i++) {
    const clamped = Math.max(audio.seekable.start(i), Math.min(target, audio.seekable.end(i)));
    if (Math.abs(target - clamped) < Math.abs(target - nearest)) nearest = clamped;
  }
  audio.currentTime = nearest;
  syncPosition();
}

export function setVolume(value: number, options: { commit?: boolean } = {}) {
  if (!state.volumeControlSupported || typeof value !== 'number' || !Number.isFinite(value)) return;
  const nextPrefs = withVolume(state, value);
  if (audio) {
    if (nextPrefs.muted || nextPrefs.volume === 0) {
      audio.muted = true;
      if (!writeElementVolume(audio, nextPrefs.volume)) {
        state.volumeControlSupported = false;
        state.muted = true;
        if (options.commit !== false) persistVolumePrefs();
        return;
      }
    } else if (!writeElementVolume(audio, nextPrefs.volume)) {
      // Element ignored or rejected the gain write: enter hardware-controls fallback
      // without unmuting or overwriting saved prefs; explicit toggleMute() is required to unmute.
      state.volumeControlSupported = false;
      if (state.muted || state.volume === 0) audio.muted = true;
      return;
    } else {
      audio.muted = false;
    }
  }
  Object.assign(state, nextPrefs);
  if (options.commit !== false) persistVolumePrefs();
}

export function toggleMute() {
  Object.assign(state, withMuteToggled(state));
  applyVolume();
  persistVolumePrefs();
}

export function stop() {
  if (!audio) return;
  ++playRequest;
  wantsPlayback = false;
  clearBuffering();
  resetPlayBeacon(null);
  clearRadioInternal();
  state.upNextOpen = false;
  resumePosition = undefined;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  Object.assign(state, {
    track: null, queue: [], queueId: undefined, index: -1, status: 'idle',
    currentTime: 0, duration: 0, seekable: false, message: '',
  });
  if (media) media.playbackState = 'none';
  publishMetadata();
  syncPosition();
}

export function setTrackLiked(smolId: string, liked: boolean) {
  if (state.track?.smolId === smolId) {
    state.track.liked = liked;
  }
  for (const track of state.queue) {
    if (track.smolId === smolId) track.liked = liked;
  }
  if (state.mode === 'radio') {
    if (liked) {
      likedRadioIds.add(smolId);
      acceptedRadioIds.add(smolId);
      skippedRadioIds.delete(smolId);
    } else {
      likedRadioIds.delete(smolId);
    }
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('smol:like-changed', { detail: { smolId, liked } }));
  }
}

export function setTrackPublic(smolId: string, isPublic: 0 | 1 | undefined) {
  if (state.track?.smolId === smolId) {
    state.track.public = isPublic;
  }
  for (const track of state.queue) {
    if (track.smolId === smolId) track.public = isPublic;
  }
}

function updateArtistName(address: string, username: string | null) {
  if (!address) return;
  const nextArtist = username?.trim() || shortenAddress(address);
  let currentChanged = false;
  if (state.track?.address === address && state.track.artist !== nextArtist) {
    state.track.artist = nextArtist;
    currentChanged = true;
  }
  for (const track of state.queue) {
    if (track.address === address && track.artist !== nextArtist) {
      track.artist = nextArtist;
    }
  }
  if (currentChanged) publishMetadata();
}

if (typeof window !== 'undefined') {
  window.addEventListener('smol:username-changed', (event: Event) => {
    const detail = (event as CustomEvent<{ address: string; username: string | null }>).detail;
    if (detail?.address) updateArtistName(detail.address, detail.username);
  });
}

export function removeSmolFromPlayer(smolId: string) {
  if (state.track?.smolId === smolId) {
    stop();
    return;
  }
  const nextQueue = state.queue.filter((track) => track.smolId !== smolId);
  if (nextQueue.length === state.queue.length) return;
  state.queue = nextQueue;
  state.index = state.track ? nextQueue.findIndex((track) => track.key === state.track!.key) : -1;
}
