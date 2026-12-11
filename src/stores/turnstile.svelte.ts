import { getTopLayerRoot } from '../utils/topLayer';

export const turnstileState = $state<{
  token: string | null;
}>({
  token: null,
});

const TURNSTILE_ONLOAD_CALLBACK = '__smolTurnstileOnload';
const TURNSTILE_SCRIPT_TIMEOUT_MS = 15_000;

let scriptPromise: Promise<void> | null = null;
let activeAttempt: { cancel: (reason: string) => void } | null = null;
let swapListenerBound = false;

type TurnstileWindow = Window & {
  turnstile?: TurnstileApi;
  [TURNSTILE_ONLOAD_CALLBACK]?: () => void;
};

export function setTurnstileToken(token: string) {
  turnstileState.token = token;
}

export function clearTurnstileToken() {
  turnstileState.token = null;
}

function getTurnstileApi(): TurnstileApi | undefined {
  return (window as unknown as TurnstileWindow).turnstile;
}

function bindSwapCleanup() {
  if (swapListenerBound || typeof document === 'undefined') return;
  swapListenerBound = true;
  document.addEventListener('astro:before-swap', () => {
    activeAttempt?.cancel('Verification cancelled.');
  });
}

function loadTurnstileScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (scriptPromise) return scriptPromise;
  if (getTurnstileApi()) return Promise.resolve();

  const win = window as unknown as TurnstileWindow;
  scriptPromise = new Promise<void>((resolve, reject) => {
    let settled = false;
    const script = document.createElement('script');

    const cleanup = () => {
      clearTimeout(loadTimeout);
      if (win[TURNSTILE_ONLOAD_CALLBACK] === onTurnstileLoad) {
        delete win[TURNSTILE_ONLOAD_CALLBACK];
      }
    };

    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      script.remove();
      scriptPromise = null;
      reject(new Error(message));
    };

    const onTurnstileLoad = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const loadTimeout = setTimeout(() => {
      fail('Verification script timed out. Please try again.');
    }, TURNSTILE_SCRIPT_TIMEOUT_MS);

    win[TURNSTILE_ONLOAD_CALLBACK] = onTurnstileLoad;
    // Dynamically created <script> elements are async by default, so Turnstile's
    // `ready()` throws if called; use Cloudflare's `onload` callback and call
    // `render()` directly once it fires.
    script.src = `https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=${TURNSTILE_ONLOAD_CALLBACK}`;
    script.async = true;
    script.onerror = () => {
      fail('Failed to load Turnstile verification script.');
    };
    document.head.appendChild(script);
  });

  return scriptPromise;
}

interface TurnstileApi {
  render(
    container: HTMLElement | string,
    opts: {
      sitekey: string;
      appearance?: string;
      'response-field'?: boolean;
      'feedback-enabled'?: boolean;
      callback?: (token: string) => void;
      'error-callback'?: (err: unknown) => void;
      'expired-callback'?: () => void;
      'timeout-callback'?: () => void;
    }
  ): string | null | undefined;
  reset(id?: string): void;
  remove?(id?: string): void;
}

function removeWidget(api: TurnstileApi, id: string | null | undefined) {
  if (!id) return;
  try {
    api.remove?.(id);
  } catch {
    // Ignore cleanup errors if the widget was already detached.
  }
}

export async function ensureTurnstileToken(): Promise<string> {
  if (turnstileState.token) return turnstileState.token;

  const sitekey = import.meta.env.PUBLIC_TURNSTILE_SITE_KEY;
  if (!sitekey) {
    throw new Error('Verification service is not configured.');
  }

  bindSwapCleanup();
  await loadTurnstileScript();

  const api = getTurnstileApi();
  if (!api) {
    throw new Error('Verification widget unavailable.');
  }

  // Cancel any earlier in-flight challenge and clear any orphan host before
  // mounting into the active top-layer root (open modal <dialog> if present,
  // otherwise document.body) so widgets never stack or clobber each other.
  activeAttempt?.cancel('Verification superseded by a newer request.');
  document.getElementById('smol-turnstile-host')?.remove();

  const container = document.createElement('div');
  container.id = 'smol-turnstile-host';
  container.className =
    'fixed bottom-[calc(16px+env(safe-area-inset-bottom,0px))] right-[max(16px,env(safe-area-inset-right,0px))] z-[90]';
  getTopLayerRoot().appendChild(container);

  return new Promise<string>((resolve, reject) => {
    let settled = false;
    let myWidgetId: string | null = null;

    const finish = (cb: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (activeAttempt === attempt) activeAttempt = null;
      const id = myWidgetId;
      myWidgetId = null;
      removeWidget(api, id);
      container.remove();
      cb();
    };

    const attempt = {
      cancel: (reason: string) => {
        finish(() => reject(new Error(reason)));
      },
    };
    activeAttempt = attempt;

    const timeout = setTimeout(() => {
      finish(() => reject(new Error('Verification timed out. Please try again.')));
    }, 30_000);

    try {
      const renderedId = api.render(container, {
        sitekey,
        appearance: 'interaction-only',
        'response-field': false,
        'feedback-enabled': false,
        callback: (token: string) => {
          finish(() => {
            setTurnstileToken(token);
            resolve(token);
          });
        },
        'error-callback': (err: unknown) => {
          finish(() => reject(new Error(String(err || 'Verification failed.'))));
        },
        'expired-callback': () => {
          clearTurnstileToken();
        },
        'timeout-callback': () => {
          finish(() => reject(new Error('Verification timed out. Please try again.')));
        },
      });

      if (settled) {
        removeWidget(api, renderedId);
        return;
      }

      if (!renderedId) {
        finish(() => reject(new Error('Verification widget failed to initialize.')));
        return;
      }

      myWidgetId = renderedId;
    } catch (err) {
      finish(() => reject(err instanceof Error ? err : new Error(String(err || 'Verification failed.'))));
    }
  });
}
