import type { MixtapeDraft, MixtapeTrack, Smol } from '../../types/domain';
import { shortenAddress } from '../../utils/address';
import { toMixtapeTrack } from '../../utils/track';
import { dismissToastsByTag, toast } from '../toast.svelte';
import { userState } from '../user.svelte';
import { openAuthSheet } from '../authSheet.svelte';
import { createLatestGate } from '../../utils/latestRequest';
import { removeItem } from '../../services/localStorage';
import {
  addMixtapeDraftTrack,
  deleteMixtapeDraft,
  fetchMixtapeDraft,
  isDraftAuthError,
  patchMixtapeDraft,
  removeMixtapeDraftTrack,
  type MixtapeDraftPayload,
} from '../../services/api/mixtapeDraft';
import {
  persistEditSlot,
  loadEditSlot,
  loadEditSlotsFromStorage,
  EDIT_KEY_PREFIX,
} from './persistence';
import {
  emptyDraft,
  dedupeTracks,
  moveTrackInArray,
  insertTrackInArray,
  addTrackToArray,
  removeTrackFromArray,
  isEditSessionDirty,
  type AddTrackResult,
  type MixtapeEditSession,
  type MergeSourceSnapshot,
} from './operations';

export type { AddTrackResult, MixtapeEditSession, MergeSourceSnapshot };
export type MixtapeSheetView = 'builder' | 'picker';

/**
 * Core (every page) part of the two-slot builder store.
 *
 * Two-slot builder sessions:
 *   create → `mixtapeDraftState` (server-backed per-user cart via `/mixtapes/draft`, zero localStorage)
 *   edit   → one slot PER OWNER (key `smol:mixtape-edit:<owner>`, keyed by creator)
 * Every builder op targets `active = edit ?? create`, where `edit` is only ever
 * the signed-in account's own slot.
 */
export const mixtapeDraftState = $state<MixtapeDraft>(emptyDraft());

export const editSlots = $state<{ byOwner: Record<string, MixtapeEditSession> }>({
  byOwner: loadEditSlotsFromStorage(),
});

export function currentEdit(): MixtapeEditSession | null {
  const owner = userState.contractId;
  if (!owner) return null;
  const session = editSlots.byOwner[owner];
  return session && session.creator === owner ? session : null;
}

/** The signed-in owner's edit slot (null for any other account or when signed out). */
export const mixtapeEditState = {
  get session(): MixtapeEditSession | null {
    return currentEdit();
  },
};

/**
 * In-flight save lock (25d P1-3): while a PUT for the open edit is pending,
 * every mutation of that edit slot is refused, so what the server stores is
 * exactly what the owner sees when the slot is cleared.
 */
export const mixtapeEditLock = $state<{ owner: string | null; mixtapeId: string | null }>({ owner: null, mixtapeId: null });

/**
 * In-flight publish lock (25d pass 2 P1-5): while the create POST is pending, the
 * create draft is frozen everywhere (builder AND page/feed/search/Now Playing adds).
 */
export const mixtapeCreateLock = $state<{ draftId: string | null }>({ draftId: null });

/** Revision conflict awaiting a choice (inline banner AND toast share it — 25d P2-2). */
export const mixtapeEditConflict = $state<{ mixtapeId: string | null; revision: number | null }>({
  mixtapeId: null,
  revision: null,
});

function activeSession(): MixtapeDraft {
  return currentEdit() ?? mixtapeDraftState;
}

export function editIsLocked(owner: string, mixtapeId: string): boolean {
  return mixtapeEditLock.owner === owner && mixtapeEditLock.mixtapeId === mixtapeId;
}

function activeIsLocked(): boolean {
  const edit = currentEdit();
  if (edit) return editIsLocked(edit.creator, edit.mixtapeId);
  return mixtapeCreateLock.draftId !== null && mixtapeCreateLock.draftId === mixtapeDraftState.draftId;
}

// UI visibility is ephemeral (never persisted). No separate persisted "mixtape mode".
export const mixtapeSheetState = $state<{
  open: boolean;
  view: MixtapeSheetView;
  browsingDraft: boolean;
}>({
  open: false,
  view: 'builder',
  browsingDraft: false,
});

// ---------------------------------------------------------------------------
// Server-backed cart state, mutation queue, and cross-tab BroadcastChannel
// ---------------------------------------------------------------------------

const DRAFT_CHANNEL_NAME = 'smol:mixtape-draft';
let draftChannel: BroadcastChannel | null = null;

function getDraftChannel(): BroadcastChannel | null {
  if (draftChannel || typeof BroadcastChannel === 'undefined') return draftChannel;
  try {
    draftChannel = new BroadcastChannel(DRAFT_CHANNEL_NAME);
    draftChannel.addEventListener('message', (event: MessageEvent) => {
      const data = event.data as { type?: string; owner?: string; draft?: MixtapeDraftPayload } | null;
      if (!data || data.type !== 'draft' || !data.owner || !data.draft) return;
      if (userState.contractId !== data.owner) return;
      if (inFlightMutations > 0) return;
      applyDraftPayload(data.owner, data.draft, { broadcast: false, preservePendingMeta: true });
    });
  } catch {
    draftChannel = null;
  }
  return draftChannel;
}

function broadcastDraft(owner: string, draft: MixtapeDraftPayload) {
  try {
    getDraftChannel()?.postMessage({ type: 'draft', owner, draft });
  } catch {
    // Ignore BroadcastChannel errors (e.g. private browsing restrictions).
  }
}

let draftOwner: string | null = null;
let draftLoaded = false;
let inflightLoad: Promise<void> | null = null;
const loadGate = createLatestGate();

let inFlightMutations = 0;
let mutationChain: Promise<void> = Promise.resolve();

let editPersistTimer: ReturnType<typeof setTimeout> | null = null;
let metaSyncTimer: ReturnType<typeof setTimeout> | null = null;
let pendingMetaPatch: { title?: string; desc?: string } = {};
let rapidAddCount = 0;
let rapidAddResetTimer: ReturnType<typeof setTimeout> | null = null;

function clearLocalDraftState() {
  const fresh = emptyDraft();
  mixtapeDraftState.draftId = fresh.draftId;
  mixtapeDraftState.title = fresh.title;
  mixtapeDraftState.description = fresh.description;
  mixtapeDraftState.tracks = fresh.tracks;
  mixtapeDraftState.updatedAt = fresh.updatedAt;
  if (!currentEdit()) mixtapeSheetState.browsingDraft = false;
}

function cancelPendingMetaPatch() {
  if (metaSyncTimer) {
    clearTimeout(metaSyncTimer);
    metaSyncTimer = null;
  }
  pendingMetaPatch = {};
}

export function applyDraftPayload(
  owner: string,
  payload: MixtapeDraftPayload,
  options: { broadcast?: boolean; preservePendingMeta?: boolean; preserveBrowsing?: boolean } = {}
) {
  if (userState.contractId !== owner) return;
  const hadContent = hasLocalDraftContent();
  draftOwner = owner;
  draftLoaded = true;
  const keepTitle = options.preservePendingMeta && pendingMetaPatch.title !== undefined;
  const keepDesc = options.preservePendingMeta && pendingMetaPatch.desc !== undefined;
  if (!keepTitle) mixtapeDraftState.title = payload.title;
  if (!keepDesc) mixtapeDraftState.description = payload.description;
  mixtapeDraftState.tracks = dedupeTracks(payload.tracks);
  mixtapeDraftState.updatedAt = payload.updatedAt;
  if (
    !options.preserveBrowsing &&
    hadContent &&
    !mixtapeDraftState.title.trim() &&
    !mixtapeDraftState.description.trim() &&
    mixtapeDraftState.tracks.length === 0 &&
    !currentEdit()
  ) {
    mixtapeSheetState.browsingDraft = false;
  }
  if (options.broadcast) {
    broadcastDraft(owner, {
      title: mixtapeDraftState.title,
      description: mixtapeDraftState.description,
      tracks: mixtapeDraftState.tracks.map((track) => ({ ...track })),
      updatedAt: mixtapeDraftState.updatedAt,
    });
  }
}

export function resetMixtapeDraftState() {
  loadGate.reset();
  inflightLoad = null;
  draftOwner = null;
  draftLoaded = false;
  cancelPendingMetaPatch();
  resetRapidAddCounter();
  dismissToastsByTag('mixtape-remove');
  clearLocalDraftState();
}

/**
 * Hydrate the signed-in user's server-backed mixtape cart (GET /mixtapes/draft).
 * Safe to call repeatedly: dedupes in-flight loads and clears state on sign-out.
 */
export async function loadMixtapeDraft(options: { force?: boolean; preserveBrowsing?: boolean } = {}): Promise<void> {
  const owner = userState.contractId;
  if (!owner) {
    if (draftOwner !== null || hasLocalDraftContent()) resetMixtapeDraftState();
    return;
  }
  if (draftOwner !== owner) {
    resetMixtapeDraftState();
    draftOwner = owner;
  }
  if (draftLoaded && !options.force) return;
  if (inflightLoad && !options.force) return inflightLoad;
  if (inFlightMutations > 0) return;

  const run = loadGate.begin();
  const request = fetchMixtapeDraft()
    .then((payload) => {
      if (!loadGate.isCurrent(run) || userState.contractId !== owner || inFlightMutations > 0) return;
      applyDraftPayload(owner, payload, {
        broadcast: false,
        preservePendingMeta: true,
        preserveBrowsing: options.preserveBrowsing,
      });
    })
    .catch((error) => {
      if (!loadGate.isCurrent(run) || userState.contractId !== owner) return;
      if (isDraftAuthError(error)) resetMixtapeDraftState();
    })
    .finally(() => {
      if (inflightLoad === request) inflightLoad = null;
    });

  inflightLoad = request;
  return request;
}

function hasLocalDraftContent(): boolean {
  return Boolean(
    mixtapeDraftState.title.trim() ||
      mixtapeDraftState.description.trim() ||
      mixtapeDraftState.tracks.length > 0
  );
}

function requireSignedInForDraft(): string | null {
  const owner = userState.contractId;
  if (owner) return owner;
  openAuthSheet('signin', 'Sign in to create and save mixtapes.');
  return null;
}

function enqueueCartMutation(
  owner: string,
  work: () => Promise<MixtapeDraftPayload | null>,
  onError?: (error: unknown) => void
): Promise<void> {
  inFlightMutations += 1;
  // Invalidate any in-flight GET so it cannot clobber this mutation.
  loadGate.reset();
  let shouldReconcile = false;
  const next = mutationChain
    .catch(() => {})
    .then(async () => {
      if (userState.contractId !== owner) return;
      try {
        const draft = await work();
        if (draft && userState.contractId === owner && inFlightMutations === 1) {
          applyDraftPayload(owner, draft, { broadcast: true, preservePendingMeta: true });
        }
      } catch (error) {
        if (userState.contractId !== owner) return;
        if (isDraftAuthError(error)) {
          resetMixtapeDraftState();
          openAuthSheet('signin', 'Your session expired. Sign in again to edit your mixtape draft.');
          return;
        }
        onError?.(error);
        shouldReconcile = true;
      }
    })
    .finally(() => {
      inFlightMutations = Math.max(0, inFlightMutations - 1);
      if (inFlightMutations === 0) {
        if (shouldReconcile && userState.contractId === owner) {
          void loadMixtapeDraft({ force: true, preserveBrowsing: true });
        } else if (userState.contractId && !draftLoaded) {
          void loadMixtapeDraft();
        }
      }
    });
  mutationChain = next;
  return next;
}

/** Flush any debounced title/description PATCH to the server (awaited before publish or on pagehide). */
export async function flushPendingDraftSync(options: { keepalive?: boolean } = {}): Promise<void> {
  if (metaSyncTimer) {
    clearTimeout(metaSyncTimer);
    metaSyncTimer = null;
  }
  const owner = userState.contractId;
  const patch = pendingMetaPatch;
  pendingMetaPatch = {};
  if (owner && (patch.title !== undefined || patch.desc !== undefined)) {
    await enqueueCartMutation(owner, () => patchMixtapeDraft(patch, { keepalive: options.keepalive }));
    return;
  }
  if (!options.keepalive) await mutationChain.catch(() => {});
}

function scheduleMetaSync() {
  if (metaSyncTimer) clearTimeout(metaSyncTimer);
  metaSyncTimer = setTimeout(() => {
    metaSyncTimer = null;
    void flushPendingDraftSync();
  }, 350);
}

/** Persist ONE owner's edit slot under its own key (never the other accounts'). */
export function persistOwner(owner: string) {
  persistEditSlot(owner, editSlots.byOwner[owner] ?? null);
}

function schedulePersistEdit() {
  if (editPersistTimer) clearTimeout(editPersistTimer);
  editPersistTimer = setTimeout(() => {
    editPersistTimer = null;
    const edit = currentEdit();
    if (edit) persistOwner(edit.creator);
  }, 250);
}

function flushPersistEdit() {
  if (editPersistTimer) {
    clearTimeout(editPersistTimer);
    editPersistTimer = null;
  }
  const edit = currentEdit();
  if (edit) persistOwner(edit.creator);
}

/** Flush any pending debounced write (edit slot localStorage + server cart metadata). */
export function flushPendingPersist() {
  if (editPersistTimer) flushPersistEdit();
  if (metaSyncTimer || pendingMetaPatch.title !== undefined || pendingMetaPatch.desc !== undefined) {
    void flushPendingDraftSync();
  }
}

if (typeof window !== 'undefined') {
  removeItem('smol:mixtape-draft');
  getDraftChannel();
  // Another tab parked an edit for an account this tab has no slot for: adopt it.
  window.addEventListener('storage', (event) => {
    if (!event.key?.startsWith(EDIT_KEY_PREFIX)) return;
    const owner = event.key.slice(EDIT_KEY_PREFIX.length);
    if (!owner || editSlots.byOwner[owner]) return;
    const session = loadEditSlot(owner);
    if (session) editSlots.byOwner[owner] = session;
  });
  window.addEventListener('pagehide', () => {
    if (editPersistTimer) flushPersistEdit();
    void flushPendingDraftSync({ keepalive: true });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (editPersistTimer) flushPersistEdit();
      void flushPendingDraftSync({ keepalive: true });
    } else if (document.visibilityState === 'visible' && userState.contractId) {
      void loadMixtapeDraft({ force: true });
    }
  });
  window.addEventListener('smol:username-changed', (event) => {
    const detail = (event as CustomEvent<{ address: string; username: string | null }>).detail;
    if (!detail?.address) return;
    const nextCreator = detail.username?.trim() || shortenAddress(detail.address);
    const patchTracks = (tracks: MixtapeTrack[]) => {
      let changed = false;
      const next = tracks.map((track) => {
        if (track.creatorAddress !== detail.address || track.creator === nextCreator) return track;
        changed = true;
        return { ...track, creator: nextCreator };
      });
      return changed ? next : null;
    };
    const nextDraftTracks = patchTracks(mixtapeDraftState.tracks);
    if (nextDraftTracks) mixtapeDraftState.tracks = nextDraftTracks;
    for (const [owner, session] of Object.entries(editSlots.byOwner)) {
      const nextEditTracks = patchTracks(session.tracks);
      if (nextEditTracks) {
        session.tracks = nextEditTracks;
        persistOwner(owner);
      }
    }
  });
}

function resetRapidAddCounter() {
  rapidAddCount = 0;
  if (rapidAddResetTimer) {
    clearTimeout(rapidAddResetTimer);
    rapidAddResetTimer = null;
  }
}

/** Slot switches invalidate per-slot Undo toasts (25d P1-4). */
export function onSlotSwitch() {
  dismissToastsByTag('mixtape-remove');
  resetRapidAddCounter();
}

const hasContentDerived = $derived(
  Boolean(
    userState.contractId &&
      (mixtapeDraftState.title.trim() ||
        mixtapeDraftState.description.trim() ||
        mixtapeDraftState.tracks.length > 0)
  )
);

const addChipsVisibleDerived = $derived(
  hasContentDerived || currentEdit() !== null || mixtapeSheetState.open || mixtapeSheetState.browsingDraft
);

const trackIdsDerived = $derived(
  new Set(activeSession().tracks.map((track) => track.id))
);

const isEditingDerived = $derived(currentEdit() !== null);

const isDirtyDerived = $derived.by(() => {
  const edit = currentEdit();
  return edit ? isEditSessionDirty(edit) : hasContentDerived;
});

const isSavingDerived = $derived(activeIsLocked());

/** The session every builder op targets: the open edit, else the create draft. */
export const mixtapeActive = {
  get current(): MixtapeDraft {
    return activeSession();
  },
};

export const mixtapeIsEditing = {
  get current() {
    return isEditingDerived;
  },
};

/** True while the open edit's PUT is in flight (all edit mutations are frozen). */
export const mixtapeIsSaving = {
  get current() {
    return isSavingDerived;
  },
};

/** Edit: differs from the published baseline. Create: has any content. */
export const mixtapeIsDirty = {
  get current() {
    return isDirtyDerived;
  },
};

/** A create draft with content OR an open edit: the mini-bar / draft pill should show. */
export const mixtapeSessionActive = {
  get current() {
    return hasContentDerived || isEditingDerived;
  },
};

export const mixtapeDraftHasContent = {
  get current() {
    return hasContentDerived;
  },
};

export const mixtapeAddChipsVisible = {
  get current() {
    return addChipsVisibleDerived;
  },
};

export const mixtapeTrackIds = {
  get current() {
    return trackIdsDerived;
  },
};

export function setTitle(title: string) {
  if (activeIsLocked()) return;
  const edit = currentEdit();
  if (edit) {
    edit.title = title;
    edit.updatedAt = new Date().toISOString();
    schedulePersistEdit();
    return;
  }
  const owner = requireSignedInForDraft();
  if (!owner) return;
  mixtapeDraftState.title = title;
  mixtapeDraftState.updatedAt = new Date().toISOString();
  pendingMetaPatch.title = title;
  scheduleMetaSync();
}

export function setDescription(description: string) {
  if (activeIsLocked()) return;
  const edit = currentEdit();
  if (edit) {
    edit.description = description;
    edit.updatedAt = new Date().toISOString();
    schedulePersistEdit();
    return;
  }
  const owner = requireSignedInForDraft();
  if (!owner) return;
  mixtapeDraftState.description = description;
  mixtapeDraftState.updatedAt = new Date().toISOString();
  pendingMetaPatch.desc = description;
  scheduleMetaSync();
}

export function addTrack(track: MixtapeTrack): AddTrackResult {
  if (activeIsLocked()) return 'busy';
  const edit = currentEdit();
  if (edit) {
    const outcome = addTrackToArray(edit.tracks, track);
    if (outcome.result !== 'added') return outcome.result;
    edit.tracks = outcome.tracks;
    edit.updatedAt = new Date().toISOString();
    flushPersistEdit();
    return 'added';
  }

  const owner = requireSignedInForDraft();
  if (!owner) return 'auth';
  const outcome = addTrackToArray(mixtapeDraftState.tracks, track);
  if (outcome.result !== 'added') return outcome.result;

  mixtapeDraftState.tracks = outcome.tracks;
  mixtapeDraftState.updatedAt = new Date().toISOString();
  void enqueueCartMutation(
    owner,
    async () => (await addMixtapeDraftTrack(track.id)).draft,
    () => toast.error('Couldn’t save that song to your mixtape draft. Please try again.', { tag: 'mixtape-add' })
  );
  return 'added';
}

/** Applies to both slots: visibility is a fact about the song, not the session. */
export function updateTrackVisibility(id: string, isPublic: 0 | 1) {
  const update = (session: MixtapeDraft): boolean => {
    const idx = session.tracks.findIndex((track) => track.id === id);
    if (idx === -1 || session.tracks[idx].public === isPublic) return false;
    const updated = [...session.tracks];
    updated[idx] = { ...updated[idx], public: isPublic };
    session.tracks = updated;
    session.updatedAt = new Date().toISOString();
    return true;
  };
  update(mixtapeDraftState);
  const edit = currentEdit();
  if (edit && !editIsLocked(edit.creator, edit.mixtapeId) && update(edit)) persistOwner(edit.creator);
}

export function removeTrack(id: string): { track: MixtapeTrack; index: number } | null {
  if (activeIsLocked()) return null;
  const edit = currentEdit();
  if (edit) {
    const index = edit.tracks.findIndex((track) => track.id === id);
    if (index === -1) return null;
    const track = edit.tracks[index];
    edit.tracks = removeTrackFromArray(edit.tracks, id);
    edit.updatedAt = new Date().toISOString();
    flushPersistEdit();
    return { track, index };
  }

  const owner = userState.contractId;
  if (!owner) return null;
  const index = mixtapeDraftState.tracks.findIndex((track) => track.id === id);
  if (index === -1) return null;

  const track = mixtapeDraftState.tracks[index];
  mixtapeDraftState.tracks = removeTrackFromArray(mixtapeDraftState.tracks, id);
  mixtapeDraftState.updatedAt = new Date().toISOString();
  void enqueueCartMutation(
    owner,
    async () => (await removeMixtapeDraftTrack(id)).draft,
    () => toast.error('Couldn’t remove that song from your draft. Please try again.', { tag: 'mixtape-remove' })
  );
  return { track, index };
}

export function moveTrack(fromIndex: number, toIndex: number): boolean {
  if (activeIsLocked()) return false;
  const edit = currentEdit();
  if (edit) {
    const newTracks = moveTrackInArray(edit.tracks, fromIndex, toIndex);
    if (!newTracks) return false;
    edit.tracks = newTracks;
    edit.updatedAt = new Date().toISOString();
    flushPersistEdit();
    return true;
  }

  const owner = userState.contractId;
  if (!owner) return false;
  const newTracks = moveTrackInArray(mixtapeDraftState.tracks, fromIndex, toIndex);
  if (!newTracks) return false;

  mixtapeDraftState.tracks = newTracks;
  mixtapeDraftState.updatedAt = new Date().toISOString();
  const orderedIds = newTracks.map((track) => track.id);
  void enqueueCartMutation(
    owner,
    () => patchMixtapeDraft({ smols: orderedIds }),
    () => toast.error('Couldn’t save the new track order. Please try again.')
  );
  return true;
}

export function setTracks(tracks: MixtapeTrack[]) {
  if (activeIsLocked()) return;
  const edit = currentEdit();
  if (edit) {
    edit.tracks = dedupeTracks(tracks);
    edit.updatedAt = new Date().toISOString();
    flushPersistEdit();
    return;
  }

  const owner = userState.contractId;
  if (!owner) return;
  const cleaned = dedupeTracks(tracks);
  mixtapeDraftState.tracks = cleaned;
  mixtapeDraftState.updatedAt = new Date().toISOString();
  const orderedIds = cleaned.map((track) => track.id);
  void enqueueCartMutation(owner, () => patchMixtapeDraft({ smols: orderedIds }));
}

/** Clears the CREATE slot only (Discard / after publish). An open edit is untouched. */
export function clearDraft(options: { sync?: boolean } = {}) {
  cancelPendingMetaPatch();
  resetRapidAddCounter();
  dismissToastsByTag('mixtape-remove');
  const owner = userState.contractId;
  clearLocalDraftState();
  if (!owner) return;

  const emptyPayload: MixtapeDraftPayload = {
    title: '',
    description: '',
    tracks: [],
    updatedAt: mixtapeDraftState.updatedAt,
  };
  if (options.sync === false) {
    broadcastDraft(owner, emptyPayload);
    return;
  }
  void enqueueCartMutation(owner, () => deleteMixtapeDraft());
}

export function getSnapshotDraft(): MixtapeDraft {
  return {
    draftId: mixtapeDraftState.draftId,
    title: mixtapeDraftState.title,
    description: mixtapeDraftState.description,
    tracks: mixtapeDraftState.tracks.map((track) => ({ ...track })),
    updatedAt: mixtapeDraftState.updatedAt,
  };
}

export function openMixtapeSheet(view: MixtapeSheetView = 'builder') {
  if (!currentEdit() && !requireSignedInForDraft()) return;
  mixtapeSheetState.browsingDraft = true;
  mixtapeSheetState.view = view;
  dismissToastsByTag('mixtape-add');
  resetRapidAddCounter();
  mixtapeSheetState.open = true;
  if (!currentEdit() && userState.contractId) void loadMixtapeDraft({ force: true });
}

export function closeMixtapeSheet() {
  flushPendingPersist();
  mixtapeSheetState.open = false;
  mixtapeSheetState.view = 'builder';
}

export function setMixtapeSheetView(view: MixtapeSheetView) {
  mixtapeSheetState.view = view;
}

function isMixtapeTrackInput(input: Smol | MixtapeTrack): input is MixtapeTrack {
  return 'id' in input && !('Id' in input);
}

/**
 * Single canonical helper to add any Smol or MixtapeTrack to the active session.
 * Coalesces rapid adds into a single tagged toast and handles duplicate/private feedback cleanly.
 */
export function addToDraft(
  input: Smol | MixtapeTrack,
  options: { silent?: boolean; onOpen?: () => void } = {}
): AddTrackResult {
  const track = isMixtapeTrackInput(input) ? input : toMixtapeTrack(input);
  const result = addTrack(track);

  if (result === 'auth') return result;

  if (options.silent && result !== 'busy') {
    return result;
  }

  const openAction = () => {
    options.onOpen?.();
    openMixtapeSheet('builder');
  };

  if (result === 'busy') {
    toast.info(
      currentEdit() ? 'Saving your changes… add it again in a moment.' : 'Publishing your mixtape… add it again in a moment.',
      { tag: 'mixtape-add' }
    );
    return result;
  }

  if (result === 'private') {
    toast.info('Private songs can’t be added to mixtapes.', { tag: 'mixtape-add' });
    return result;
  }

  const edit = currentEdit();
  const editTitle = edit ? edit.title.trim() || 'this mixtape' : null;

  if (result === 'duplicate') {
    toast.info(editTitle ? `"${track.title}" is already in "${editTitle}".` : `"${track.title}" is already in your mixtape draft.`, {
      tag: 'mixtape-add',
      actionLabel: 'Open draft',
      onAction: openAction,
    });
    return result;
  }

  rapidAddCount += 1;
  if (rapidAddResetTimer) clearTimeout(rapidAddResetTimer);
  rapidAddResetTimer = setTimeout(() => {
    rapidAddCount = 0;
    rapidAddResetTimer = null;
  }, 4500);

  const target = editTitle ? `"${editTitle}"` : 'mixtape draft';
  const message =
    rapidAddCount > 1
      ? `Added ${rapidAddCount} songs to ${target}.`
      : `Added "${track.title}" to ${target}.`;

  toast.success(message, {
    tag: 'mixtape-add',
    actionLabel: 'Open draft',
    onAction: openAction,
  });

  return result;
}

/** Identity of a builder slot, so a deferred action can only ever touch the slot it came from. */
type SlotRef = { kind: 'create'; draftId: string; owner: string | null } | { kind: 'edit'; owner: string; mixtapeId: string };

function activeRef(): SlotRef {
  const edit = currentEdit();
  return edit
    ? { kind: 'edit', owner: edit.creator, mixtapeId: edit.mixtapeId }
    : { kind: 'create', draftId: mixtapeDraftState.draftId, owner: userState.contractId };
}

function resolveRef(ref: SlotRef): MixtapeDraft | null {
  if (ref.kind === 'create') {
    if (!ref.owner || userState.contractId !== ref.owner) return null;
    return mixtapeDraftState.draftId === ref.draftId ? mixtapeDraftState : null;
  }
  if (userState.contractId !== ref.owner) return null;
  const edit = editSlots.byOwner[ref.owner];
  return edit && edit.mixtapeId === ref.mixtapeId ? edit : null;
}

/**
 * Re-insert a removed track into the slot it was removed from — never into
 * whichever slot happens to be active when Undo is clicked (25d P1-4).
 */
function undoRemoveInto(ref: SlotRef, track: MixtapeTrack, index: number): boolean {
  const target = resolveRef(ref);
  if (!target) return false;
  if (ref.kind === 'edit' && editIsLocked(ref.owner, ref.mixtapeId)) return false;
  if (ref.kind === 'create' && mixtapeCreateLock.draftId === ref.draftId) return false;
  const outcome = insertTrackInArray(target.tracks, track, index);
  if (outcome.result !== 'added') return false;
  target.tracks = outcome.tracks;
  target.updatedAt = new Date().toISOString();
  if (ref.kind === 'edit') {
    persistOwner(ref.owner);
  } else if (ref.owner) {
    void enqueueCartMutation(
      ref.owner,
      async () => (await addMixtapeDraftTrack(track.id, index)).draft,
      () => toast.error('Couldn’t restore that song to your draft. Please try again.', { tag: 'mixtape-remove' })
    );
  }
  return true;
}

export function removeFromDraftWithUndo(
  id: string,
  options: { silent?: boolean } = {}
): { track: MixtapeTrack; index: number } | null {
  const ref = activeRef();
  const removed = removeTrack(id);
  if (!removed || options.silent) return removed;

  const edit = currentEdit();
  const from = edit ? `"${edit.title.trim() || 'this mixtape'}"` : 'draft';
  toast.info(`Removed "${removed.track.title}" from ${from}.`, {
    tag: 'mixtape-remove',
    duration: 6000,
    actionLabel: 'Undo',
    onAction: () => {
      undoRemoveInto(ref, removed.track, removed.index);
    },
  });

  return removed;
}

export function toggleDraftTrack(
  input: Smol | MixtapeTrack,
  options: { silent?: boolean; onOpen?: () => void } = {}
): 'added' | 'removed' | 'private' | 'auth' {
  if (!currentEdit() && !requireSignedInForDraft()) return 'auth';
  const track = isMixtapeTrackInput(input) ? input : toMixtapeTrack(input);
  if (mixtapeTrackIds.current.has(track.id)) {
    removeFromDraftWithUndo(track.id, { silent: options.silent });
    return 'removed';
  }
  const result = addToDraft(track, options);
  if (result === 'auth') return 'auth';
  return result === 'private' ? 'private' : 'added';
}
