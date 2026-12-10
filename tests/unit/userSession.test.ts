import assert from 'node:assert/strict';
import { test } from 'node:test';

test('SSR and server refresh reconcile the current session without clearing it on transient errors', async () => {
  const dataset = { smolCid: 'C1', smolKid: 'key-1' };
  Object.defineProperty(globalThis, 'document', { value: { documentElement: { dataset } } });
  Object.defineProperty(globalThis, '$state', { value: (value: unknown) => value });
  const { userState, syncUserAuthFromSsr, setUserAuth, setUserUsername, refreshSessionFromServer } =
    await import('../../src/stores/user.svelte.ts');
  const api = 'https://api.smol.xyz';
  const signedOut = { authenticated: false, contractId: null, keyId: null, username: null };

  assert.equal(userState.contractId, 'C1');
  assert.equal(userState.usernameStatus, 'loading');
  assert.equal(syncUserAuthFromSsr(), false);
  assert.equal(await refreshSessionFromServer(api, async () => new Response(null, { status: 503 })), false);
  assert.equal(userState.usernameStatus, 'error');
  assert.equal(await refreshSessionFromServer(api, async () => { throw new TypeError('Network'); }), false);
  assert.equal(userState.contractId, 'C1');
  assert.equal(userState.usernameStatus, 'error');

  let calls = 0;
  let respond!: (response: Response) => void;
  const fetchSession: typeof fetch = (input, init) => {
    calls++;
    assert.equal(input, `${api}/session`);
    assert.equal(init?.credentials, 'include');
    return new Promise((resolve) => { respond = resolve; });
  };
  const first = refreshSessionFromServer(api, fetchSession);
  assert.equal(userState.usernameStatus, 'loading');
  assert.equal(refreshSessionFromServer(api, fetchSession), first);
  await Promise.resolve();
  respond(Response.json({ authenticated: true, contractId: 'C2', keyId: 'key-2', username: null }));
  assert.equal(await first, true);
  assert.equal(calls, 1);
  assert.deepEqual(dataset, { smolCid: 'C2', smolKid: 'key-2' });
  assert.equal(userState.username, null);
  assert.equal(userState.usernameStatus, 'loaded');
  assert.equal(syncUserAuthFromSsr(), false);

  const stale = refreshSessionFromServer(api, fetchSession);
  await Promise.resolve();
  setUserAuth('C3', 'key-3');
  assert.equal(userState.usernameStatus, 'loading');
  respond(Response.json(signedOut));
  assert.equal(await stale, false);
  assert.equal(userState.contractId, 'C3');
  assert.equal(userState.usernameStatus, 'loading');

  setUserUsername('pilot');
  assert.equal(userState.username, 'pilot');
  assert.equal(userState.usernameStatus, 'loaded');

  setUserAuth('C3', 'key-3', null);
  assert.equal(userState.username, null);
  assert.equal(userState.usernameStatus, 'loaded');

  assert.equal(await refreshSessionFromServer(api, async () => Response.json(signedOut)), true);
  assert.deepEqual(dataset, { smolCid: '', smolKid: '' });
  assert.equal(userState.contractId, null);
  assert.equal(userState.keyId, null);
  assert.equal(userState.usernameStatus, 'loaded');

  dataset.smolCid = 'C4';
  assert.equal(syncUserAuthFromSsr(), false);
  dataset.smolKid = 'key-4';
  assert.equal(syncUserAuthFromSsr(), true);
  assert.equal(userState.contractId, 'C4');
  assert.equal(userState.usernameStatus, 'loading');

  assert.equal(
    await refreshSessionFromServer(api, async () =>
      Response.json({ authenticated: true, contractId: 'C4', keyId: 'key-4', username: 'synth_c4' }),
    ),
    false,
  );
  assert.equal(userState.username, 'synth_c4');
  assert.equal(userState.usernameStatus, 'loaded');
});
