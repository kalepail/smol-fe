import {
  CooldownGate,
  formatChallengeRateLimitMessage,
  nextCountdownTickMs,
} from '../utils/rateLimit';

const gate = new CooldownGate();
let timer: ReturnType<typeof setTimeout> | null = null;

export const authChallengeLimitState = $state<{
  retryAtMs: number | null;
  nowMs: number;
}>({
  retryAtMs: null,
  nowMs: Date.now(),
});

function stopTimer() {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
}

function scheduleTick() {
  stopTimer();
  const retryAtMs = authChallengeLimitState.retryAtMs;
  if (retryAtMs === null) return;

  const now = Date.now();
  const remainingMs = retryAtMs - now;
  if (remainingMs <= 0) {
    gate.clear();
    authChallengeLimitState.retryAtMs = null;
    authChallengeLimitState.nowMs = now;
    return;
  }

  authChallengeLimitState.nowMs = now;
  timer = setTimeout(() => {
    timer = null;
    scheduleTick();
  }, nextCountdownTickMs(remainingMs));
}

/** Record an active challenge 429 cooldown and start its live countdown. */
export function startAuthChallengeCooldown(retryAtMs: number, nowMs: number = Date.now()): void {
  const armed = gate.arm(retryAtMs, nowMs);
  if (armed === null) {
    clearAuthChallengeCooldown();
    return;
  }
  authChallengeLimitState.retryAtMs = armed;
  authChallengeLimitState.nowMs = nowMs;
  scheduleTick();
}

/** Remaining cooldown seconds right now (0 when inactive or expired). */
export function getAuthChallengeRemainingSeconds(nowMs: number = Date.now()): number {
  const remaining = gate.remainingSeconds(nowMs);
  if (remaining <= 0 && authChallengeLimitState.retryAtMs !== null) {
    stopTimer();
    authChallengeLimitState.retryAtMs = null;
    authChallengeLimitState.nowMs = nowMs;
  }
  return remaining;
}

/** Reactive live countdown message while rate-limited, or null once cleared. */
export function getAuthChallengeRetryMessage(): string | null {
  const retryAtMs = authChallengeLimitState.retryAtMs;
  if (retryAtMs === null) return null;
  const remainingMs = retryAtMs - authChallengeLimitState.nowMs;
  if (remainingMs <= 0) return null;
  return formatChallengeRateLimitMessage(remainingMs / 1000);
}

export function clearAuthChallengeCooldown(): void {
  stopTimer();
  gate.clear();
  authChallengeLimitState.retryAtMs = null;
}
