export const DEFAULT_CHALLENGE_RETRY_AFTER_SECONDS = 60;

/**
 * Parse an HTTP `Retry-After` header (non-negative delta-seconds or HTTP-date)
 * into remaining seconds. Returns `null` when missing, malformed, or negative.
 */
export function parseRetryAfterSeconds(
  header: string | null | undefined,
  nowMs: number = Date.now(),
): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!trimmed) return null;

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
  }

  const parsedMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedMs)) return null;
  const deltaSeconds = (parsedMs - nowMs) / 1000;
  return deltaSeconds >= 0 ? deltaSeconds : null;
}

/**
 * Human wait phrase matching iOS and Android:
 * whole seconds rounded up; "1 second" when 1 is left; "N minutes" (rounded up) past 90 s.
 */
export function formatRetryWait(seconds: number): string {
  const whole = Math.max(1, Math.ceil(seconds));
  if (whole === 1) return '1 second';
  if (whole <= 90) return `${whole} seconds`;
  return `${Math.ceil(whole / 60)} minutes`;
}

/** Passkey challenge 429 copy, identical to iOS and Android. */
export function formatChallengeRateLimitMessage(seconds: number): string {
  return `Too many passkey requests from this network. Try again in ${formatRetryWait(seconds)}.`;
}

/**
 * Clear rate-limit copy for non-challenge actions (search, mixtape saves, username changes).
 * Uses `Retry-After` when present, falling back to `fallback` when missing or malformed.
 */
export function formatActionRateLimitMessage(
  prefix: string,
  retryAfterHeader: string | null | undefined,
  fallback: string,
  options: { suffix?: string; nowMs?: number } = {},
): string {
  const seconds = parseRetryAfterSeconds(retryAfterHeader, options.nowMs);
  if (seconds === null) return fallback;
  const suffix = options.suffix ?? '.';
  return `${prefix} Try again in ${formatRetryWait(seconds)}${suffix}`;
}

/** Delay in ms until the next whole-second countdown boundary (or expiry). */
export function nextCountdownTickMs(remainingMs: number): number {
  if (remainingMs <= 0) return 0;
  const wholeSeconds = Math.ceil(remainingMs / 1000);
  return Math.max(1, remainingMs - (wholeSeconds - 1) * 1000 + 5);
}

/**
 * Pure monotonic cooldown deadline used to gate passkey challenge requests
 * without automatic retries while a 429 `Retry-After` wait is active.
 */
export class CooldownGate {
  private retryAtMs: number | null = null;

  get deadlineMs(): number | null {
    return this.retryAtMs;
  }

  arm(retryAtMs: number, nowMs: number = Date.now()): number | null {
    if (!Number.isFinite(retryAtMs) || retryAtMs <= nowMs) {
      if (this.retryAtMs !== null && this.retryAtMs <= nowMs) {
        this.retryAtMs = null;
      }
      return this.retryAtMs;
    }
    this.retryAtMs = Math.max(this.retryAtMs ?? 0, retryAtMs);
    return this.retryAtMs;
  }

  remainingSeconds(nowMs: number = Date.now()): number {
    if (this.retryAtMs === null) return 0;
    const remainingMs = this.retryAtMs - nowMs;
    if (remainingMs <= 0) {
      this.retryAtMs = null;
      return 0;
    }
    return remainingMs / 1000;
  }

  clear(): void {
    this.retryAtMs = null;
  }
}
