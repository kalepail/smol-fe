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

/**
 * Call `onTransition` whenever another tab signs in / out (BroadcastChannel,
 * plus the `smol_auth_transition` storage event). Returns an idempotent
 * unsubscribe.
 */
export function subscribeAuthTransitions(
  onTransition: (detail?: AuthTransitionDetail) => void,
  options?: { BroadcastChannelCtor?: typeof BroadcastChannel | null; target?: AuthEventTarget | null }
): () => void {
  let channel: BroadcastChannel | null = null;
  const ChannelCtor = options?.BroadcastChannelCtor !== undefined ? options.BroadcastChannelCtor : getSafeBroadcastChannelCtor();
  try {
    if (ChannelCtor) {
      channel = new ChannelCtor(AUTH_TRANSITION_CHANNEL);
      channel.onmessage = (event: MessageEvent) => {
        if (event.data?.type === 'auth-transition' && event.data.source !== AUTH_TRANSITION_SOURCE) {
          onTransition(event.data.action === 'logout' ? { action: 'logout' } : undefined);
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
