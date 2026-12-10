import { getAuthCookieDomain } from '../../utils/rpId.ts';
import {
  DEFAULT_CHALLENGE_RETRY_AFTER_SECONDS,
  formatChallengeRateLimitMessage,
  parseRetryAfterSeconds,
} from '../../utils/rateLimit.ts';
import {
  AUTH_EPOCH_COOKIE_NAME,
  AUTH_TRANSITION_CHANNEL,
  AUTH_TRANSITION_SOURCE,
  AUTH_TRANSITION_STORAGE_KEY,
  getSafeBroadcastChannelCtor,
  readAuthEpochCookie,
} from './authEvents.ts';

export {
  AUTH_EPOCH_COOKIE_NAME,
  AUTH_TRANSITION_CHANNEL,
  AUTH_TRANSITION_STORAGE_KEY,
  notifyProfileUpdated,
  readAuthEpochCookie,
  subscribeAuthTransitions,
} from './authEvents.ts';

export interface ConnectLoginPayload {
  type: 'connect';
  challengeId: string;
  keyId: string;
  contractId: string;
  response: unknown;
}

export interface CreateLoginPayload {
  type: 'create';
  challengeId: string;
  keyId: string;
  contractId: string;
  response: unknown;
  username: string;
}

export type LoginPayload = ConnectLoginPayload | CreateLoginPayload;

interface PasskeyChallenge {
  challengeId: string;
  challenge: string;
  rpId: string;
}

export class PasskeyChallengeRateLimitError extends Error {
  readonly status = 429;
  readonly retryAfterSeconds: number;
  readonly retryAtMs: number;

  constructor(retryAfterSeconds: number, nowMs: number = Date.now()) {
    const safeSeconds =
      Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0
        ? retryAfterSeconds
        : DEFAULT_CHALLENGE_RETRY_AFTER_SECONDS;
    super(formatChallengeRateLimitMessage(safeSeconds));
    this.name = 'PasskeyChallengeRateLimitError';
    this.retryAfterSeconds = safeSeconds;
    this.retryAtMs = nowMs + Math.round(safeSeconds * 1000);
  }
}

export async function requestPasskeyChallenge(
  apiUrl: string,
  purpose: 'signin' | 'signup',
  fetchImpl: typeof fetch = fetch,
  nowMs: number = Date.now(),
): Promise<PasskeyChallenge> {
  let rateLimitError: PasskeyChallengeRateLimitError | null = null;
  try {
    // The wallet address is discovered during the passkey ceremony.
    const response = await fetchImpl(`${apiUrl}/auth/challenge`, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ purpose }),
    });
    if (response.status === 429) {
      const parsed = parseRetryAfterSeconds(response.headers.get('Retry-After'), nowMs);
      rateLimitError = new PasskeyChallengeRateLimitError(
        parsed ?? DEFAULT_CHALLENGE_RETRY_AFTER_SECONDS,
        nowMs,
      );
    } else if (response.ok) {
      const result: Partial<PasskeyChallenge> | null = await response.json();
      if (
        typeof result?.challengeId === 'string' && result.challengeId &&
        typeof result.challenge === 'string' && /^[A-Za-z0-9_-]{43}$/.test(result.challenge) &&
        typeof result.rpId === 'string' && result.rpId
      ) {
        const { challengeId, challenge, rpId } = result;
        return { challengeId, challenge, rpId };
      }
    }
  } catch {
    // Network failures and invalid JSON use the same message as failed responses.
  }
  if (rateLimitError) throw rateLimitError;
  throw new Error(purpose === 'signup'
    ? 'Could not start account creation. Try again.'
    : 'Could not start passkey sign-in. Try again.');
}

export interface LoginResult {
  username: string | null;
}

/** The API installs the session cookie on successful login. */
export async function submitLogin(
  apiUrl: string,
  payload: LoginPayload,
  fetchImpl: typeof fetch = fetch,
): Promise<LoginResult> {
  const fallback =
    payload.type === 'create' ? 'Account creation failed.' : 'Sign in failed.';
  let message: string | undefined;
  try {
    const response = await fetchImpl(`${apiUrl}/login`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (response.ok) {
      if (response.headers.get('Content-Type')?.includes('application/json')) {
        const data = await response.json().catch(() => null);
        const raw = data && typeof data === 'object' ? (data as { username?: unknown }).username : null;
        return { username: typeof raw === 'string' && raw.trim() ? raw.trim() : null };
      }
      return { username: null };
    }
    if (response.status < 500 && response.headers.get('Content-Type')?.startsWith('text/plain')) {
      message = (await response.text()).trim();
    }
  } catch {
    // Fetch and response-body failures use the same sign-in or signup fallback.
  }
  throw new Error(message || fallback);
}

/**
 * Submit POST /logout with credentials included to clear the server-issued
 * smol_token cookie on explicit user-initiated logout.
 */
export async function submitLogout(apiUrl: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  await fetchImpl(`${apiUrl}/logout`, {
    method: 'POST',
    credentials: 'include',
    keepalive: true,
  });
}

const AUTH_EPOCH_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

let transitionSeq = 0;

function getSafeLocalStorage(): Storage | null {
  try {
    return typeof globalThis !== 'undefined' && 'localStorage' in globalThis
      ? globalThis.localStorage
      : null;
  } catch {
    return null;
  }
}

function getSafeDocument(): Pick<Document, 'cookie'> | null {
  try {
    return typeof document !== 'undefined' ? document : null;
  } catch {
    return null;
  }
}

/**
 * Format the `Set-Cookie` / `document.cookie` assignment for `smol_auth_epoch`,
 * scoped identically to `smol_token` (`.smol.xyz` on smol.xyz hosts, host-only
 * on localhost / 127.0.0.1; `Secure` on HTTPS).
 */
export function buildAuthEpochCookieString(
  marker: string,
  hostname?: string,
  isHttps?: boolean,
): string {
  let resolvedHostname = hostname;
  let resolvedHttps = isHttps;
  if (resolvedHostname === undefined || resolvedHttps === undefined) {
    try {
      if (typeof window !== 'undefined' && window.location) {
        if (resolvedHostname === undefined) resolvedHostname = window.location.hostname;
        if (resolvedHttps === undefined) resolvedHttps = window.location.protocol === 'https:';
      }
    } catch {
      // Ignore window.location access errors.
    }
  }

  const domain = getAuthCookieDomain(resolvedHostname ?? '');
  const parts = [
    `${AUTH_EPOCH_COOKIE_NAME}=${encodeURIComponent(marker)}`,
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${AUTH_EPOCH_MAX_AGE_SECONDS}`,
  ];
  if (domain) {
    parts.push(`Domain=${domain}`);
  }
  if (resolvedHttps) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

/**
 * Read the non-secret cross-tab auth transition marker from localStorage.
 * Stores no credentials or tokens — only an opaque monotonic/random stamp
 * written on explicit sign-in or sign-out so an in-flight signup can detect
 * a competing sign-in or sign-out.
 */
export function readAuthTransitionMarker(
  storage?: Pick<Storage, 'getItem'> | null,
): string | null {
  const target = storage !== undefined ? storage : getSafeLocalStorage();
  if (!target) return null;
  try {
    return target.getItem(AUTH_TRANSITION_STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * Announce an explicit sign-in / sign-out via:
 * 1. `smol_auth_epoch` cookie (sibling origins at the session cookie scope),
 * 2. `localStorage['smol_auth_transition']` (quota- and SecurityError-safe),
 * 3. `BroadcastChannel('smol-auth-transitions')` (works even when storage is denied/full).
 * Other tabs then refresh their session (`subscribeAuthTransitions`).
 */
export function notifyAuthTransition(options?: {
  action?: 'logout';
  storage?: Pick<Storage, 'setItem'> | null;
  BroadcastChannelCtor?: typeof BroadcastChannel | null;
  document?: Pick<Document, 'cookie'> | null;
  hostname?: string;
  isHttps?: boolean;
}): string {
  transitionSeq += 1;
  const prefix = options?.action === 'logout' ? 'logout:' : '';
  const marker = `${prefix}${Date.now()}-${transitionSeq}-${AUTH_TRANSITION_SOURCE}`;

  const doc = options?.document !== undefined ? options.document : getSafeDocument();
  if (doc) {
    try {
      doc.cookie = buildAuthEpochCookieString(marker, options?.hostname, options?.isHttps);
    } catch {
      // Ignore cookie write errors.
    }
  }

  const storage = options?.storage !== undefined ? options.storage : getSafeLocalStorage();
  if (storage) {
    try {
      storage.setItem(AUTH_TRANSITION_STORAGE_KEY, marker);
    } catch {
      // Ignore quota or storage errors; cookie + BroadcastChannel still notify open tabs.
    }
  }

  const ChannelCtor =
    options?.BroadcastChannelCtor !== undefined ? options.BroadcastChannelCtor : getSafeBroadcastChannelCtor();
  if (ChannelCtor) {
    try {
      const channel = new ChannelCtor(AUTH_TRANSITION_CHANNEL);
      channel.postMessage({
        type: 'auth-transition',
        source: AUTH_TRANSITION_SOURCE,
        ...(options?.action ? { action: options.action } : {}),
      });
      channel.close();
    } catch {
      // Ignore BroadcastChannel errors.
    }
  }

  return marker;
}

export interface AuthTransitionObserver {
  startMarker: string | null;
  startAuthEpoch: string | null;
  hasCompetingTransition: () => boolean;
  close: () => void;
}

/**
 * Snapshot the current auth-transition marker + cross-origin `smol_auth_epoch`
 * cookie and subscribe to BroadcastChannel before an interactive passkey prompt
 * starts so any competing sign-in or explicit sign-out across tabs or sibling
 * origins is observable even under storage quota or SecurityError.
 */
export function observeAuthTransitions(options?: {
  storage?: Pick<Storage, 'getItem'> | null;
  BroadcastChannelCtor?: typeof BroadcastChannel | null;
  document?: Pick<Document, 'cookie'> | null;
}): AuthTransitionObserver {
  const startMarker = readAuthTransitionMarker(options?.storage);
  const startAuthEpoch = readAuthEpochCookie(options?.document);
  let sawChannelEvent = false;
  let channel: BroadcastChannel | null = null;

  const ChannelCtor =
    options?.BroadcastChannelCtor !== undefined
      ? options.BroadcastChannelCtor
      : getSafeBroadcastChannelCtor();
  if (ChannelCtor) {
    try {
      channel = new ChannelCtor(AUTH_TRANSITION_CHANNEL);
      channel.onmessage = (event: MessageEvent) => {
        if (event.data?.type === 'auth-transition' && event.data.source !== AUTH_TRANSITION_SOURCE) {
          sawChannelEvent = true;
        }
      };
    } catch {
      channel = null;
    }
  }

  return {
    startMarker,
    startAuthEpoch,
    hasCompetingTransition: () =>
      sawChannelEvent ||
      readAuthTransitionMarker(options?.storage) !== startMarker ||
      readAuthEpochCookie(options?.document) !== startAuthEpoch,
    close: () => {
      try {
        channel?.close();
      } catch {
        // Ignore close errors.
      }
      channel = null;
    },
  };
}

/** Install the API session and commit locally once the wallet is deployed. */
export async function createAccountSession(params: {
  apiUrl: string;
  payload: CreateLoginPayload;
  deployWallet: () => Promise<unknown>;
  hasCompetingAuthEvent?: () => boolean;
  commitSession: (result: LoginResult) => void;
  fetchImpl?: typeof fetch;
}): Promise<{ committed: boolean }> {
  if (params.hasCompetingAuthEvent?.()) return { committed: false };
  const fetchImpl = params.fetchImpl ?? fetch;
  const loginResult = await submitLogin(params.apiUrl, params.payload, fetchImpl);
  try {
    await params.deployWallet();
  } catch (error) {
    if (!params.hasCompetingAuthEvent?.()) {
      await submitLogout(params.apiUrl, fetchImpl).catch(() => {});
    }
    throw error;
  }

  if (params.hasCompetingAuthEvent?.()) return { committed: false };
  params.commitSession(loginResult);
  return { committed: true };
}
