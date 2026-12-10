import { readRawCookie } from '../../utils/sessionToken.ts';

/**
 * Cross-tab auth notifications: the names, and the subscription a long-lived
 * shell uses to refresh its session when another tab signs in or out.
 */
export const AUTH_TRANSITION_STORAGE_KEY = 'smol_auth_transition';
export const AUTH_TRANSITION_CHANNEL = 'smol-auth-transitions';
export const AUTH_EPOCH_COOKIE_NAME = 'smol_auth_epoch';
export const AUTH_TRANSITION_SOURCE = Math.random().toString(36).slice(2);

/** The non-secret revision shared by tabs and sibling origins. */
export function readAuthEpochCookie(doc?: Pick<Document, 'cookie'> | null): string | null {
  try {
    const target = doc === undefined && typeof document !== 'undefined' ? document : doc;
    const read = readRawCookie(target?.cookie, AUTH_EPOCH_COOKIE_NAME);
    return read.value || null;
  } catch {
    return null;
  }
}

export function isLocalAuthEpoch(epoch: string | null): boolean {
  return epoch?.endsWith(`-${AUTH_TRANSITION_SOURCE}`) ?? false;
}

export function getSafeBroadcastChannelCtor(): typeof BroadcastChannel | null {
  try {
    return typeof globalThis !== 'undefined' && 'BroadcastChannel' in globalThis ? globalThis.BroadcastChannel : null;
  } catch {
    return null;
  }
}

type AuthEventTarget = Pick<Window, 'addEventListener' | 'removeEventListener'>;

export type AuthTransitionDetail = { action?: 'logout' };
export interface ProfileUpdateDetail {
  address: string;
  username: string | null;
}

/**
 * Notify mounted views and the audio player store in this tab that an account's
 * display name changed.
 */
export function publishUsernameChanged(address: string, username: string | null): void {
  if (!address || typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('smol:username-changed', { detail: { address, username } }));
}

/**
 * Announce a display-name update to sibling tabs on `BroadcastChannel` without
 * emitting `'auth-transition'` (which would abort in-flight signups or reset
 * KALE balance).
 */
export function notifyProfileUpdated(
  detail: ProfileUpdateDetail,
  options?: { BroadcastChannelCtor?: typeof BroadcastChannel | null },
): void {
  const ChannelCtor =
    options?.BroadcastChannelCtor !== undefined ? options.BroadcastChannelCtor : getSafeBroadcastChannelCtor();
  if (!ChannelCtor) return;
  try {
    const channel = new ChannelCtor(AUTH_TRANSITION_CHANNEL);
    channel.postMessage({
      type: 'profile-updated',
      address: detail.address,
      username: detail.username,
      source: AUTH_TRANSITION_SOURCE,
    });
    channel.close();
  } catch {
    // Ignore BroadcastChannel errors.
  }
}

/**
 * Call `onTransition` whenever another tab signs in / out (BroadcastChannel,
 * plus the `smol_auth_transition` storage event). Optionally calls
 * `onProfileUpdate` on sibling-tab `'profile-updated'` messages without
 * triggering an auth transition. Returns an idempotent unsubscribe.
 */
export function subscribeAuthTransitions(
  onTransition: (detail?: AuthTransitionDetail) => void,
  options?: {
    BroadcastChannelCtor?: typeof BroadcastChannel | null;
    target?: AuthEventTarget | null;
    onProfileUpdate?: (detail: ProfileUpdateDetail) => void;
  }
): () => void {
  let channel: BroadcastChannel | null = null;
  const ChannelCtor = options?.BroadcastChannelCtor !== undefined ? options.BroadcastChannelCtor : getSafeBroadcastChannelCtor();
  try {
    if (ChannelCtor) {
      channel = new ChannelCtor(AUTH_TRANSITION_CHANNEL);
      channel.onmessage = (event: MessageEvent) => {
        if (event.data?.source === AUTH_TRANSITION_SOURCE) return;
        if (event.data?.type === 'auth-transition') {
          onTransition(event.data.action === 'logout' ? { action: 'logout' } : undefined);
        } else if (
          event.data?.type === 'profile-updated' &&
          options?.onProfileUpdate &&
          typeof event.data.address === 'string' &&
          event.data.address &&
          (typeof event.data.username === 'string' || event.data.username === null)
        ) {
          options.onProfileUpdate({
            address: event.data.address,
            username: event.data.username,
          });
        }
      };
    }
  } catch {
    channel = null;
  }

  const target = options?.target !== undefined ? options.target : typeof window !== 'undefined' ? window : null;
  const onStorage = (event: Event) => {
    const storageEvent = event as StorageEvent;
    if (storageEvent.key === AUTH_TRANSITION_STORAGE_KEY) {
      onTransition(storageEvent.newValue?.startsWith('logout:') ? { action: 'logout' } : undefined);
    }
  };
  target?.addEventListener('storage', onStorage);

  return () => {
    target?.removeEventListener('storage', onStorage);
    try {
      channel?.close();
    } catch {
      // Ignore close errors.
    }
    channel = null;
  };
}
