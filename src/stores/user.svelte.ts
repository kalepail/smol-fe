import { readAuthEpochCookie } from '../services/api/authEvents.ts';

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

export function getSessionGeneration(): number {
  return sessionGeneration;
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

export const userState = $state<{
  contractId: string | null;
  keyId: string | null;
  walletConnected: boolean;
}>({
  ...readSsrSession(),
  walletConnected: false,
});

function reconcileSession({ contractId, keyId }: SessionIdentity): boolean {
  if (userState.contractId === contractId && userState.keyId === keyId) return false;
  if (contractId && keyId) setUserAuth(contractId, keyId);
  else clearUserAuth();
  return true;
}

export function syncUserAuthFromSsr(): boolean {
  return reconcileSession(readSsrSession());
}

let pendingRefresh: { epoch: string | null; promise: Promise<boolean> } | null = null;
let initialSessionVerified = false;

/** Run at most one background /session check per tab load (self-heals stale/rotated cookies). */
export function verifyInitialSession(apiUrl: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (initialSessionVerified || !userState.contractId) return Promise.resolve(false);
  if (typeof window !== 'undefined' && window.frameElement) return Promise.resolve(false);
  initialSessionVerified = true;
  return refreshSessionFromServer(apiUrl, fetchImpl);
}

export function refreshSessionFromServer(apiUrl: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const epoch = readAuthEpochCookie();
  if (pendingRefresh) {
    if (pendingRefresh.epoch === epoch) return pendingRefresh.promise;
    // A transition during a read needs a fresh request with the new cookie.
    return pendingRefresh.promise.then(() => refreshSessionFromServer(apiUrl, fetchImpl));
  }

  const generation = sessionGeneration;
  const promise = Promise.resolve().then(async () => {
    const response = await fetchImpl(`${apiUrl}/session`, { credentials: 'include' });
    if (response.status !== 200) return false;
    const session = await response.json();
    if (!session || generation !== sessionGeneration || epoch !== readAuthEpochCookie()) return false;

    const { authenticated, contractId, keyId } = session;
    if (authenticated === true && typeof contractId === 'string' && contractId && typeof keyId === 'string' && keyId) {
      return reconcileSession({ contractId, keyId });
    }
    if (authenticated === false && contractId === null && keyId === null) {
      return reconcileSession(EMPTY_SESSION);
    }
    return false;
  }).catch(() => false).finally(() => {
    pendingRefresh = null;
  });

  pendingRefresh = { epoch, promise };
  return promise;
}

export function isAuthenticated(): boolean {
  return userState.contractId !== null && userState.keyId !== null;
}

export function setUserAuth(contractId: string | null, keyId: string | null) {
  sessionGeneration++;
  userState.contractId = contractId;
  userState.keyId = keyId;
  userState.walletConnected = false;
  if (typeof document !== 'undefined') {
    const { dataset } = document.documentElement;
    dataset.smolCid = contractId ?? '';
    dataset.smolKid = keyId ?? '';
  }
}

export function clearUserAuth() {
  setUserAuth(null, null);
}
