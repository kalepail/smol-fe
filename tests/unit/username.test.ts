import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  displayUsername,
  parseUsername,
  USERNAME_HINT,
  USERNAME_RESERVED_MESSAGE,
  usernameKey,
  usernameProblem,
} from '../../src/utils/username.ts';
import { updateUsername, UsernameUpdateError } from '../../src/services/api/account.ts';
import {
  notifyProfileUpdated,
  observeAuthTransitions,
  subscribeAuthTransitions,
} from '../../src/services/api/auth.ts';
import {
  toMixtapeDetail,
  toMixtapeSummaries,
  toOwnedMixtape,
} from '../../src/services/api/mixtapes.ts';
import { toMixtapeDraftPayload } from '../../src/services/api/mixtapeDraft.ts';
import {
  addTrackToArray,
  dedupeTracks,
  normalizeTrack,
  parseTracks,
} from '../../src/stores/mixtape/operations.ts';
import { toMixtapeTrack, toTrack } from '../../src/utils/track.ts';

test('parseUsername accepts valid handles, preserves case, trims outer ASCII spaces, collapses inner runs, and normalizes NFKC', () => {
  assert.deepEqual(parseUsername('noot'), { ok: true, username: 'noot' });
  assert.deepEqual(parseUsername('  Alice_01.dev-9  '), { ok: true, username: 'Alice_01.dev-9' });
  assert.deepEqual(parseUsername('a1b'), { ok: true, username: 'a1b' });
  assert.deepEqual(parseUsername('a'.repeat(32)), { ok: true, username: 'a'.repeat(32) });
  assert.deepEqual(parseUsername('ab'), { ok: true, username: 'ab' });
  assert.deepEqual(parseUsername('Jane Doe'), { ok: true, username: 'Jane Doe' });
  assert.deepEqual(parseUsername('  DJ   Pixel  42 '), { ok: true, username: 'DJ Pixel 42' });
  assert.deepEqual(parseUsername(`${'a'.repeat(16)}     ${'b'.repeat(15)}`), {
    ok: true,
    username: `${'a'.repeat(16)} ${'b'.repeat(15)}`,
  });
  // Fullwidth Latin normalizes via NFKC to ASCII
  assert.deepEqual(parseUsername('Ａｌｉｃｅ'), { ok: true, username: 'Alice' });
  assert.deepEqual(parseUsername('Ａｌｉｃｅ Ｂ'), { ok: true, username: 'Alice B' });
  assert.equal(usernameProblem('Alice_01'), null);
});

test('parseUsername rejects non-strings, bounds raw length/bytes, and rejects unsafe/disallowed characters', () => {
  assert.deepEqual(parseUsername(null), { ok: false, reason: 'type' });
  assert.deepEqual(parseUsername(12345), { ok: false, reason: 'type' });
  assert.deepEqual(parseUsername({}), { ok: false, reason: 'type' });

  // Length bounds
  assert.deepEqual(parseUsername('a'), { ok: false, reason: 'length' });
  assert.deepEqual(parseUsername('  a  '), { ok: false, reason: 'length' });
  assert.deepEqual(parseUsername('   '), { ok: false, reason: 'length' });
  assert.deepEqual(parseUsername('a'.repeat(33)), { ok: false, reason: 'length' });
  assert.deepEqual(parseUsername('a'.repeat(129)), { ok: false, reason: 'length' });
  // 90 3-byte UTF-8 chars -> length 90 (<=128) but byteLength 270 (>256)
  assert.deepEqual(parseUsername('あ'.repeat(90)), { ok: false, reason: 'length' });

  // Disallowed raw chars BEFORE trimming / NFKC
  const disallowed = [
    'alice\u0000bob',
    'alice\nbob',
    'alice\tbob',
    'alice\u00A0bob', // NBSP
    '\u00A0alice', // leading NBSP must not be silently trimmed
    'alice\u202Ebob', // BiDi RLO
    'alice\u2066bob', // BiDi LRI
    'alice\u200Ebob', // LRM
    'alice\u061Cbob', // ALM
    'alice\u200Bbob', // ZWSP
    '\uFEFFalice', // BOM
    'e\u0301lice', // combining mark
    'alice\u3000bob', // ideographic space: only ASCII spaces are allowed
    '. -', // punctuation and spaces only
    '...', // punctuation-only
    '_-_', // punctuation-only
    'аlice', // Cyrillic 'а'
    '<script>',
  ];
  for (const bad of disallowed) {
    assert.deepEqual(parseUsername(bad), { ok: false, reason: 'format' }, `expected format rejection for ${JSON.stringify(bad)}`);
    assert.equal(usernameProblem(bad), USERNAME_HINT);
  }
});

test('parseUsername rejects reserved names case-insensitively and across separators', () => {
  const reserved = [
    'deleted',
    'Deleted_account',
    'deleted.account',
    'deleted-account',
    'smol',
    'S.M.O.L',
    'smol-xyz',
    'ADMIN',
    'Admin.istrator',
    'support',
    'moderator',
    'official',
    'staff',
    'system',
    'anonymous',
    'unknown',
    'null',
    'undefined',
    'ad min',
    'Deleted account',
    'S M O L',
  ];
  for (const name of reserved) {
    assert.deepEqual(parseUsername(name), { ok: false, reason: 'reserved' }, `expected reserved rejection for ${name}`);
    assert.equal(usernameProblem(name), USERNAME_RESERVED_MESSAGE);
  }
  assert.equal(usernameKey('Deleted_Account'), 'deletedaccount');
  assert.equal(usernameKey('Deleted Account'), 'deletedaccount');
  assert.equal(displayUsername('  Legacy Name  '), 'Legacy Name');
  assert.equal(displayUsername('   '), null);
  assert.equal(displayUsername(null), null);
});

test('updateUsername calls PATCH /account/username with preconditions and maps error responses cleanly', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const res = await updateUsername('neon_beat', {
    expectedContractId: 'CUSER1',
    expectedKeyId: 'key-1',
    apiUrl: 'https://api.smol.xyz/',
    fetchImpl: async (input, init) => {
      calls.push({ url: String(input), init });
      return Response.json({
        authenticated: true,
        contractId: 'CUSER1',
        keyId: 'key-1',
        username: 'neon_beat',
        changed: true,
      });
    },
  });
  assert.deepEqual(res, {
    authenticated: true,
    contractId: 'CUSER1',
    keyId: 'key-1',
    username: 'neon_beat',
    changed: true,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.smol.xyz/account/username');
  assert.equal(calls[0].init?.method, 'PATCH');
  assert.equal(calls[0].init?.credentials, 'include');
  assert.equal(calls[0].init?.cache, 'no-store');
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), {
    username: 'neon_beat',
    expectedContractId: 'CUSER1',
    expectedKeyId: 'key-1',
  });

  await assert.rejects(
    updateUsername('valid_name', {
      expectedContractId: 'CUSER1',
      expectedKeyId: 'key-1',
      apiUrl: 'https://api.smol.xyz',
      fetchImpl: async () =>
        Response.json({ error: 'Session changed', code: 'SESSION_MISMATCH' }, { status: 409 }),
    }),
    (err: unknown) =>
      err instanceof UsernameUpdateError &&
      err.status === 409 &&
      err.code === 'SESSION_MISMATCH' &&
      err.message === 'Your account session changed. Refreshing…',
  );

  await assert.rejects(
    updateUsername('admin', {
      apiUrl: 'https://api.smol.xyz',
      fetchImpl: async () =>
        Response.json({ error: 'Invalid username', code: 'INVALID_USERNAME', reason: 'reserved' }, { status: 400 }),
    }),
    (err: unknown) => err instanceof UsernameUpdateError && err.message === USERNAME_RESERVED_MESSAGE && err.status === 400,
  );

  await assert.rejects(
    updateUsername('ab', {
      apiUrl: 'https://api.smol.xyz',
      fetchImpl: async () =>
        Response.json({ error: 'Invalid username', code: 'INVALID_USERNAME', reason: 'length' }, { status: 400 }),
    }),
    (err: unknown) => err instanceof UsernameUpdateError && err.message === USERNAME_HINT && err.status === 400,
  );

  await assert.rejects(
    updateUsername('valid_name', {
      apiUrl: 'https://api.smol.xyz',
      fetchImpl: async () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
    }),
    { message: 'Your session expired. Sign in again to update your display name.' },
  );

  await assert.rejects(
    updateUsername('valid_name', {
      apiUrl: 'https://api.smol.xyz',
      fetchImpl: async () => Response.json({ error: 'Account unavailable' }, { status: 403 }),
    }),
    { message: "This account can't be updated right now." },
  );

  await assert.rejects(
    updateUsername('valid_name', {
      apiUrl: 'https://api.smol.xyz',
      fetchImpl: async () => Response.json({ error: 'Rate limited' }, { status: 429 }),
    }),
    { message: 'You changed your name recently. Try again shortly.' },
  );

  await assert.rejects(
    updateUsername('valid_name', {
      apiUrl: 'https://api.smol.xyz',
      fetchImpl: async () => {
        throw new TypeError('Network down');
      },
    }),
    { message: "Couldn't save your display name. Try again." },
  );
});

test('userSession reconciles username updates without bumping sessionGeneration or resetting walletConnected', async () => {
  const dataset = { smolCid: 'CUSER1', smolKid: 'key-1' };
  const dispatched: Array<{ address: string; username: string | null }> = [];
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { documentElement: { dataset } },
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      dispatchEvent: (event: CustomEvent<{ address: string; username: string | null }>) => {
        if (event.type === 'smol:username-changed') dispatched.push(event.detail);
        return true;
      },
    },
  });
  Object.defineProperty(globalThis, '$state', {
    configurable: true,
    value: (value: unknown) => value,
  });

  const {
    userState,
    captureSessionTicket,
    isSessionTicketCurrent,
    setUserAuth,
    setUserUsername,
    clearUserAuth,
    getSessionGeneration,
    refreshSessionFromServer,
  } = await import('../../src/stores/user.svelte.ts');

  setUserAuth('CUSER1', 'key-1', 'initial_name');
  userState.walletConnected = true;
  const ticket = captureSessionTicket();
  assert.ok(ticket);
  const genAfterAuth = getSessionGeneration();
  assert.equal(userState.username, 'initial_name');

  // Local rename must NOT bump sessionGeneration, invalidate ticket, or clear walletConnected
  setUserUsername('renamed_local');
  assert.equal(userState.username, 'renamed_local');
  assert.equal(getSessionGeneration(), genAfterAuth);
  assert.equal(isSessionTicketCurrent(ticket), true);
  assert.equal(userState.walletConnected, true);

  // Stale in-flight GET /session resolving AFTER a confirmed local Save must NOT revert username
  let resolveStaleSession!: (response: Response) => void;
  const staleRefresh = refreshSessionFromServer(
    'https://api.smol.xyz',
    () => new Promise<Response>((resolve) => { resolveStaleSession = resolve; }),
  );
  await Promise.resolve();
  setUserUsername('confirmed_save');
  resolveStaleSession(
    Response.json({
      authenticated: true,
      contractId: 'CUSER1',
      keyId: 'key-1',
      username: 'stale_pre_save',
    }),
  );
  assert.equal(await staleRefresh, false);
  assert.equal(userState.username, 'confirmed_save');
  assert.equal(dispatched.length, 0);

  // Server session refresh with updated username for SAME account returns false (no balance reset) and keeps generation
  const authChanged = await refreshSessionFromServer('https://api.smol.xyz', async () =>
    Response.json({
      authenticated: true,
      contractId: 'CUSER1',
      keyId: 'key-1',
      username: 'cross_device_name',
    }),
  );
  assert.equal(authChanged, false);
  assert.equal(userState.username, 'cross_device_name');
  assert.equal(getSessionGeneration(), genAfterAuth);
  assert.equal(userState.walletConnected, true);
  assert.deepEqual(dispatched, [{ address: 'CUSER1', username: 'cross_device_name' }]);

  // profileOnly refresh adopts cross-device rename and never signs out when auth epoch hasn't changed
  const profileOnlySignedOut = await refreshSessionFromServer(
    'https://api.smol.xyz',
    async () => Response.json({ authenticated: false, contractId: null, keyId: null, username: null }),
    { profileOnly: true },
  );
  assert.equal(profileOnlySignedOut, false);
  assert.equal(userState.contractId, 'CUSER1');
  assert.equal(userState.username, 'cross_device_name');

  const profileOnlyUpdated = await refreshSessionFromServer(
    'https://api.smol.xyz',
    async () => Response.json({ authenticated: true, contractId: 'CUSER1', keyId: 'key-1', username: 'ios_rename' }),
    { profileOnly: true },
  );
  assert.equal(profileOnlyUpdated, false);
  assert.equal(userState.username, 'ios_rename');
  assert.equal(getSessionGeneration(), genAfterAuth);
  assert.deepEqual(dispatched.at(-1), { address: 'CUSER1', username: 'ios_rename' });

  // Clear auth resets username, bumps generation, and invalidates ticket
  clearUserAuth();
  assert.equal(userState.username, null);
  assert.equal(getSessionGeneration(), genAfterAuth + 1);
  assert.equal(isSessionTicketCurrent(ticket), false);
});

test('profile-updated BroadcastChannel sync never fires auth-transition or aborts in-flight signups', () => {
  const channels = new Set<FakeChannel>();
  class FakeChannel {
    name: string;
    onmessage: ((event: MessageEvent) => void) | null = null;
    constructor(name: string) {
      this.name = name;
      channels.add(this);
    }
    postMessage(data: unknown) {
      for (const peer of channels) {
        if (peer !== this && peer.name === this.name) {
          peer.onmessage?.({ data } as MessageEvent);
        }
      }
    }
    close() {
      channels.delete(this);
    }
  }

  let authTransitions = 0;
  const profileUpdates: Array<{ address: string; username: string | null }> = [];
  const unsubscribe = subscribeAuthTransitions(
    () => {
      authTransitions += 1;
    },
    {
      BroadcastChannelCtor: FakeChannel as unknown as typeof BroadcastChannel,
      target: null,
      onProfileUpdate: (detail) => profileUpdates.push(detail),
    },
  );
  const signupObserver = observeAuthTransitions({
    storage: null,
    document: null,
    BroadcastChannelCtor: FakeChannel as unknown as typeof BroadcastChannel,
  });

  // Same-tab notifyProfileUpdated is ignored by same-tab listener
  notifyProfileUpdated(
    { address: 'CUSER1', username: 'same_tab' },
    { BroadcastChannelCtor: FakeChannel as unknown as typeof BroadcastChannel },
  );
  assert.equal(profileUpdates.length, 0);
  assert.equal(authTransitions, 0);
  assert.equal(signupObserver.hasCompetingTransition(), false);

  // Peer-tab profile-updated reaches onProfileUpdate without tripping auth-transition or signupObserver
  const peer = new FakeChannel('smol-auth-transitions');
  peer.postMessage({
    type: 'profile-updated',
    address: 'CUSER1',
    username: 'peer_tab_name',
    source: 'peer-tab',
  });
  peer.close();

  assert.deepEqual(profileUpdates, [{ address: 'CUSER1', username: 'peer_tab_name' }]);
  assert.equal(authTransitions, 0);
  assert.equal(signupObserver.hasCompetingTransition(), false);

  signupObserver.close();
  unsubscribe();
  assert.equal(channels.size, 0);
});

test('mixtape adapters map creatorName while preserving creator address and draft tracks shorten unnamed addresses', () => {
  const ownerAddress = 'CFIXTUREUSER0000000000000000000000000000000000000000000001';
  const summaries = toMixtapeSummaries([
    {
      Id: 'mx-1',
      Title: 'Named Tape',
      Desc: 'desc',
      Smols: ['s1'],
      Address: ownerAddress,
      Username: '  synth_wave  ',
      Created_At: '2026-12-01',
    },
    {
      Id: 'mx-2',
      Title: 'Unnamed Tape',
      Desc: 'desc',
      Smols: ['s1'],
      Address: ownerAddress,
      Username: null,
      Created_At: '2026-12-01',
    },
  ]);
  assert.equal(summaries[0].creator, ownerAddress);
  assert.equal(summaries[0].creatorName, 'synth_wave');
  assert.equal(summaries[1].creator, ownerAddress);
  assert.equal(summaries[1].creatorName, null);

  const owned = toOwnedMixtape({
    Id: 'mx-1',
    Title: 'Named Tape',
    Desc: 'desc',
    Smols: ['s1'],
    Address: ownerAddress,
    Username: 'synth_wave',
    Created_At: '2026-12-01',
  });
  assert.equal(owned.creator, ownerAddress);
  assert.equal(owned.creatorName, 'synth_wave');

  const detail = toMixtapeDetail({
    Id: 'mx-1',
    Title: 'Named Tape',
    Desc: 'desc',
    Address: ownerAddress,
    Username: 'synth_wave',
    Created_At: '2026-12-01',
    Smols: [
      { Id: 's1', Title: 'Song 1', Address: ownerAddress, Username: 'synth_wave', Song_1: 'm1', Public: 1 },
      { Id: 's2', Title: 'Song 2', Address: ownerAddress, Username: null, Song_1: 'm2', Public: 1 },
    ],
  });
  assert.equal(detail.creator, ownerAddress);
  assert.equal(detail.creatorName, 'synth_wave');
  assert.equal(detail.tracks[0].Username, 'synth_wave');
  assert.equal(detail.tracks[1].Username, null);

  const draft = toMixtapeDraftPayload({
    Title: 'Draft',
    Desc: '',
    Updated_At: '2026-12-01',
    Smols: [
      { Id: 's1', Title: 'Named', Address: ownerAddress, Username: 'synth_wave', Public: 1 },
      { Id: 's2', Title: 'Unnamed', Address: ownerAddress, Username: null, Public: 1 },
    ],
  });
  assert.equal(draft.tracks[0].creator, 'synth_wave');
  assert.equal(draft.tracks[0].creatorAddress, ownerAddress);
  assert.equal(draft.tracks[1].creator, 'CFIXTU…0001');
  assert.equal(draft.tracks[1].creatorAddress, ownerAddress);

  // Store track normalizers & edit-slot parser must preserve creatorAddress for live username updates
  assert.equal(normalizeTrack(draft.tracks[0]).creatorAddress, ownerAddress);
  assert.equal(dedupeTracks(draft.tracks)[0].creatorAddress, ownerAddress);
  assert.equal(addTrackToArray([], draft.tracks[0]).tracks[0].creatorAddress, ownerAddress);
  assert.equal(parseTracks(draft.tracks)[0].creatorAddress, ownerAddress);
  assert.equal('creatorAddress' in normalizeTrack({ ...draft.tracks[0], creatorAddress: '' }), false);
  assert.equal('creatorAddress' in parseTracks([{ ...draft.tracks[0], creatorAddress: '' }])[0], false);

  // Canonical Username takes precedence over stale Creator in toTrack / toMixtapeTrack
  const track = toTrack({
    Id: 's1',
    Title: 'Canonical Song',
    Song_1: 'm1',
    Address: ownerAddress,
    Username: 'new_canonical',
    Creator: 'stale_creator',
    Public: 1,
  });
  assert.equal(track?.artist, 'new_canonical');
  assert.equal(track?.address, ownerAddress);
  assert.equal(toMixtapeTrack({
    Id: 's1',
    Title: 'Canonical Song',
    Address: ownerAddress,
    Username: 'new_canonical',
    Creator: 'stale_creator',
  }).creator, 'new_canonical');
});
