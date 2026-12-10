import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CooldownGate,
  DEFAULT_CHALLENGE_RETRY_AFTER_SECONDS,
  formatActionRateLimitMessage,
  formatChallengeRateLimitMessage,
  formatRetryWait,
  nextCountdownTickMs,
  parseRetryAfterSeconds,
} from '../../src/utils/rateLimit.ts';
import { ApiError } from '../../src/services/api/fetch.ts';
import { searchSimilarSmols, searchSmols } from '../../src/services/api/search.ts';
import {
  MixtapeActionError,
  MixtapePublishError,
  publishMixtape,
  updateMixtape,
} from '../../src/services/api/mixtapes.ts';
import { updateUsername, UsernameUpdateError } from '../../src/services/api/account.ts';

test('parseRetryAfterSeconds handles delta-seconds, HTTP dates, and invalid values', () => {
  const now = Date.UTC(2026, 11, 10, 12, 0, 0);
  assert.equal(parseRetryAfterSeconds('42', now), 42);
  assert.equal(parseRetryAfterSeconds(' 5 ', now), 5);
  assert.equal(parseRetryAfterSeconds('1.5', now), 1.5);
  assert.equal(parseRetryAfterSeconds('0', now), 0);

  const futureDate = new Date(now + 37_000).toUTCString();
  assert.equal(parseRetryAfterSeconds(futureDate, now), 37);

  const pastDate = new Date(now - 5_000).toUTCString();
  assert.equal(parseRetryAfterSeconds(pastDate, now), null);

  assert.equal(parseRetryAfterSeconds(null, now), null);
  assert.equal(parseRetryAfterSeconds('', now), null);
  assert.equal(parseRetryAfterSeconds('   ', now), null);
  assert.equal(parseRetryAfterSeconds('-10', now), null);
  assert.equal(parseRetryAfterSeconds('not-a-date', now), null);
});

test('formatRetryWait and formatChallengeRateLimitMessage match native copy rules', () => {
  assert.equal(formatRetryWait(0), '1 second');
  assert.equal(formatRetryWait(0.01), '1 second');
  assert.equal(formatRetryWait(1), '1 second');
  assert.equal(formatRetryWait(1.01), '2 seconds');
  assert.equal(formatRetryWait(59.4), '60 seconds');
  assert.equal(formatRetryWait(90), '90 seconds');
  assert.equal(formatRetryWait(90.01), '2 minutes');
  assert.equal(formatRetryWait(91), '2 minutes');
  assert.equal(formatRetryWait(120), '2 minutes');
  assert.equal(formatRetryWait(120.1), '3 minutes');
  assert.equal(formatRetryWait(540), '9 minutes');

  assert.equal(
    formatChallengeRateLimitMessage(1),
    'Too many passkey requests from this network. Try again in 1 second.',
  );
  assert.equal(
    formatChallengeRateLimitMessage(DEFAULT_CHALLENGE_RETRY_AFTER_SECONDS),
    'Too many passkey requests from this network. Try again in 60 seconds.',
  );
  assert.equal(
    formatChallengeRateLimitMessage(91),
    'Too many passkey requests from this network. Try again in 2 minutes.',
  );
});

test('nextCountdownTickMs targets the next whole-second boundary and stops at zero', () => {
  assert.equal(nextCountdownTickMs(0), 0);
  assert.equal(nextCountdownTickMs(-50), 0);
  assert.equal(nextCountdownTickMs(3000), 1005);
  assert.equal(nextCountdownTickMs(2001), 6);
  assert.equal(nextCountdownTickMs(1000), 1005);
  assert.equal(nextCountdownTickMs(250), 255);
});

test('CooldownGate tracks active wait, keeps the later deadline, and clears on expiry', () => {
  const gate = new CooldownGate();
  assert.equal(gate.remainingSeconds(1000), 0);
  assert.equal(gate.deadlineMs, null);

  gate.arm(5000, 1000);
  assert.equal(gate.deadlineMs, 5000);
  assert.equal(gate.remainingSeconds(1000), 4);
  assert.equal(gate.remainingSeconds(3500), 1.5);

  // Shorter deadline does not shorten an active wait.
  gate.arm(4000, 2000);
  assert.equal(gate.deadlineMs, 5000);

  // Longer deadline extends it.
  gate.arm(8000, 2000);
  assert.equal(gate.deadlineMs, 8000);

  // Expiry clears the gate.
  assert.equal(gate.remainingSeconds(8000), 0);
  assert.equal(gate.deadlineMs, null);
});

test('formatActionRateLimitMessage formats Retry-After waits and falls back cleanly', () => {
  assert.equal(
    formatActionRateLimitMessage('Too many searches right now.', '30', 'Too many searches right now. Try again shortly.'),
    'Too many searches right now. Try again in 30 seconds.',
  );
  assert.equal(
    formatActionRateLimitMessage('Too many searches right now.', '120', 'Too many searches right now. Try again shortly.'),
    'Too many searches right now. Try again in 2 minutes.',
  );
  assert.equal(
    formatActionRateLimitMessage('Too many searches right now.', null, 'Too many searches right now. Try again shortly.'),
    'Too many searches right now. Try again shortly.',
  );
  assert.equal(
    formatActionRateLimitMessage(
      'You’re saving mixtapes too quickly.',
      '45',
      'Fallback',
      { suffix: ' — your draft is safe.' },
    ),
    'You’re saving mixtapes too quickly. Try again in 45 seconds — your draft is safe.',
  );
});

test('searchSmols and searchSimilarSmols surface clear 429 messages with Retry-After and do not auto-retry', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response('Too many search requests; try again shortly', {
      status: 429,
      headers: { 'Retry-After': '30' },
    });
  }) as typeof fetch;

  await assert.rejects(
    searchSmols({ query: 'synthwave' }),
    (err: unknown) =>
      err instanceof ApiError &&
      err.status === 429 &&
      err.message === 'Too many searches right now. Try again in 30 seconds.',
  );
  assert.equal(calls, 1, 'searchSmols must not auto-retry on 429');

  calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response('Too many search requests; try again shortly', { status: 429 });
  }) as typeof fetch;

  await assert.rejects(
    searchSimilarSmols({ id: 'smol-1' }),
    (err: unknown) =>
      err instanceof ApiError &&
      err.status === 429 &&
      err.message === 'Too many searches right now. Try again shortly.',
  );
  assert.equal(calls, 1, 'searchSimilarSmols must not auto-retry on 429');
});

test('publishMixtape and updateMixtape surface clear 429 messages with Retry-After and do not auto-retry', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response('Too many mixtape updates; try again shortly', {
      status: 429,
      headers: { 'Retry-After': '120' },
    });
  }) as typeof fetch;

  await assert.rejects(
    publishMixtape({
      draftId: 'draft-1',
      title: 'Late Night',
      description: 'Synth',
      tracks: [{ id: 'smol-1', title: 'Track 1', coverUrl: '/cover.png', creator: 'alice' }],
      updatedAt: '2026-12-10T12:00:00.000Z',
    }),
    (err: unknown) =>
      err instanceof MixtapePublishError &&
      err.status === 429 &&
      err.kind === 'server' &&
      err.message === 'You’re saving mixtapes too quickly. Try again in 2 minutes — your draft is safe.',
  );
  assert.equal(calls, 1, 'publishMixtape must not auto-retry on 429');

  calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response('Too many mixtape updates; try again shortly', {
      status: 429,
      headers: { 'Retry-After': '45' },
    });
  }) as typeof fetch;

  await assert.rejects(
    updateMixtape('mix-1', { title: 'Updated', description: '', smols: ['smol-1'], expectedRevision: 1 }),
    (err: unknown) =>
      err instanceof MixtapeActionError &&
      err.status === 429 &&
      err.kind === 'server' &&
      err.message === 'You’re making mixtape changes too quickly. Try again in 45 seconds.',
  );
  assert.equal(calls, 1, 'updateMixtape must not auto-retry on 429');
});

test('updateUsername formats Retry-After on 429 and does not auto-retry', async () => {
  let calls = 0;
  await assert.rejects(
    updateUsername('valid_name', {
      apiUrl: 'https://api.smol.xyz',
      fetchImpl: async () => {
        calls += 1;
        return new Response('Too many username changes; try again shortly', {
          status: 429,
          headers: { 'Retry-After': '590' },
        });
      },
    }),
    (err: unknown) =>
      err instanceof UsernameUpdateError &&
      err.status === 429 &&
      err.message === 'You changed your name too many times. Try again in 10 minutes.',
  );
  assert.equal(calls, 1, 'updateUsername must not auto-retry on 429');
});
