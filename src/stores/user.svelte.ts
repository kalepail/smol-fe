import { publishUsernameChanged, readAuthEpochCookie } from '../services/api/authEvents.ts';

interface SessionIdentity {
  contractId: string | null;
  keyId: string | null;
}

const EMPTY_SESSION: SessionIdentity = { contractId: null, keyId: null };

export function readSsrSession(): SessionIdentity {
  if (typeof document === 'undefined') return EMPTY_SESSION;
  const { smolCid, smolKid } = document.documentElement.dataset;
  return smolCid && smolKid ? { contractId: smolCid, keyId: smolKid } : EMPTY_SESSION;
}

/**
 * Session generation: bumped on EVERY auth identity change in this tab (login,
 * signup, logout, cross-tab switch), even a switch
 * back to the same wallet. Not reactive: it only stamps wallet action tickets.
 */
let sessionGeneration = 0;
let profileRevision = 0;

export function getSessionGeneration(): number {
  return sessionGeneration;
}

export function getProfileRevision(): number {
  return profileRevision;
}

/**
 * The identity a wallet action (transfer, swap, batch buy, mint) was started
 * for. Captured synchronously when the user submits; the action must abort if
 * the session no longer matches it before building, signing or relaying.
 */
export interface SessionTicket {
  contractId: string;
  keyId: string;
  generation: number;
}

/** The current signed-in session as a ticket, or `null` when signed out. */
export function captureSessionTicket(): SessionTicket | null {
  const { contractId, keyId } = userState;
  if (!contractId || !keyId) return null;
  return { contractId, keyId, generation: sessionGeneration };
}

/** True iff `ticket` still matches the active account, key, and session generation. */
export function isSessionTicketCurrent(ticket: SessionTicket): boolean {
  return (
    userState.contractId === ticket.contractId &&
    userState.keyId === ticket.keyId &&
    sessionGeneration === ticket.generation
  );
}

function normalizeUsername(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export const userState = $state<{
  contractId: string | null;
  keyId: string | null;
  username: string | null;
  walletConnected: boolean;
}>({
  ...readSsrSession(),
  username: null,
  walletConnected: false,
});

function reconcileSession(
  { contractId, keyId }: SessionIdentity,
  username?: string | null,
  options?: { expectedProfileRevision?: number; profileOnly?: boolean },
): boolean {
  if (userState.contractId === contractId && userState.keyId === keyId) {
    if (username !== undefined && contractId && keyId) {
      if (
        options?.expectedProfileRevision !== undefined &&
        profileRevision !== options.expectedProfileRevision
      ) {
        return false;
      }
      const next = normalizeUsername(username);
      if (userState.username !== next) {
        profileRevision++;
        userState.username = next;
        publishUsernameChanged(contractId, next);
      }
    }
    return false;
  }
  if (options?.profileOnly) return false;
  if (contractId && keyId) setUserAuth(contractId, keyId, username ?? null);
  else clearUserAuth();
  return true;
}

export function syncUserAuthFromSsr(): boolean {
  return reconcileSession(readSsrSession());
}

let pendingRefresh: { epoch: string | null; profileOnly: boolean; promise: Promise<boolean> } | null = null;
let initialSessionVerified = false;

/** Run at most one background /session check per tab load (self-heals stale/rotated cookies). */
export function verifyInitialSession(apiUrl: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (initialSessionVerified || !userState.contractId) return Promise.resolve(false);
  if (typeof window !== 'undefined' && window.frameElement) return Promise.resolve(false);
  initialSessionVerified = true;
  return refreshSessionFromServer(apiUrl, fetchImpl);
}

export function refreshSessionFromServer(
  apiUrl: string,
  fetchImpl: typeof fetch = fetch,
  options?: { profileOnly?: boolean },
): Promise<boolean> {
  const profileOnly = options?.profileOnly === true;
  const epoch = readAuthEpochCookie();
  if (pendingRefresh) {
    if (pendingRefresh.epoch === epoch && (profileOnly || !pendingRefresh.profileOnly)) {
      return pendingRefresh.promise;
    }
    // A transition or upgrade from profileOnly -> full refresh needs a fresh request.
    return pendingRefresh.promise.then(() => refreshSessionFromServer(apiUrl, fetchImpl, options));
  }

  const generation = sessionGeneration;
  const reqProfileRev = profileRevision;
  const promise = Promise.resolve().then(async () => {
    const response = await fetchImpl(`${apiUrl}/session`, { credentials: 'include' });
    if (response.status !== 200) return false;
    const session = await response.json();
    if (!session || generation !== sessionGeneration || epoch !== readAuthEpochCookie()) return false;

    const { authenticated, contractId, keyId, username } = session;
    if (authenticated === true && typeof contractId === 'string' && contractId && typeof keyId === 'string' && keyId) {
      return reconcileSession({ contractId, keyId }, normalizeUsername(username), {
        expectedProfileRevision: reqProfileRev,
        profileOnly,
      });
    }
    if (authenticated === false && contractId === null && keyId === null) {
      return reconcileSession(EMPTY_SESSION, undefined, { profileOnly });
    }
    return false;
  }).catch(() => false).finally(() => {
    if (pendingRefresh?.promise === promise) pendingRefresh = null;
  });

  pendingRefresh = { epoch, profileOnly, promise };
  return promise;
}

export function isAuthenticated(): boolean {
  return userState.contractId !== null && userState.keyId !== null;
}

export function setUserAuth(contractId: string | null, keyId: string | null, username: string | null = null) {
  sessionGeneration++;
  profileRevision++;
  userState.contractId = contractId;
  userState.keyId = keyId;
  userState.username = contractId && keyId ? normalizeUsername(username) : null;
  userState.walletConnected = false;
  if (typeof document !== 'undefined') {
    const { dataset } = document.documentElement;
    dataset.smolCid = contractId ?? '';
    dataset.smolKid = keyId ?? '';
  }
}

/** Update the signed-in user's display name in place without bumping `sessionGeneration` or resetting wallet state. */
export function setUserUsername(username: string | null) {
  if (!userState.contractId || !userState.keyId) return;
  profileRevision++;
  userState.username = normalizeUsername(username);
}

export function clearUserAuth() {
  setUserAuth(null, null, null);
}
