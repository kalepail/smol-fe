import { navigate } from 'astro:transitions/client';
import { setUserAuth, clearUserAuth } from '../stores/user.svelte';
import { resetBalance } from '../stores/balance.svelte';
import {
  getAuthChallengeRemainingSeconds,
  startAuthChallengeCooldown,
} from '../stores/authChallengeLimit.svelte';
import {
  createAccountSession,
  notifyAuthTransition,
  observeAuthTransitions,
  PasskeyChallengeRateLimitError,
  requestPasskeyChallenge,
  submitLogin,
  submitLogout,
} from '../services/api/auth';
import { e2eAuthSeams } from '../utils/authSeams';
import { beginWalletAuthTransition, completeInteractiveWallet, signOutWallet } from '../utils/wallet';
import { AuthGeneration, type LoginOutcome } from '../utils/authTransition';
import { parseUsername, usernameProblem } from '../utils/username';

/**
 * ONE per tab (shared by every `useAuthentication()` caller): a newer login,
 * signup or logout makes every older in-flight one stale, so a passkey prompt
 * resolving late never overwrites the session or navigates.
 */
const auth = new AuthGeneration();

/** A hung POST /logout must not hold back the next login for long (an aborted response is discarded). */
const LOGOUT_TIMEOUT_MS = 10_000;
const fetchWithLogoutTimeout: typeof fetch = (input, init) =>
  fetch(input, { ...init, signal: AbortSignal.timeout(LOGOUT_TIMEOUT_MS) });
const fetchSignup: typeof fetch = (input, init) =>
  auth.trackRequest(String(input).endsWith('/logout') ? fetchWithLogoutTimeout(input, init) : fetch(input, init));

/** Drop per-user client state (`smol:*` keys) so the next account starts clean. */
function clearPrivateState() {
  for (const storage of [() => localStorage, () => sessionStorage]) {
    try {
      const store = storage();
      Object.keys(store).forEach((key) => {
        if (key.includes('smol:')) store.removeItem(key);
      });
    } catch {
      // Ignore storage access/security errors.
    }
  }
}

export function useAuthentication() {
  async function requestTrackedChallenge(purpose: 'signin' | 'signup') {
    try {
      return await requestPasskeyChallenge(import.meta.env.PUBLIC_API_URL, purpose);
    } catch (err) {
      if (err instanceof PasskeyChallengeRateLimitError) {
        startAuthChallengeCooldown(err.retryAtMs);
      }
      throw err;
    }
  }

  /**
   * Interactive passkey login. Resolves `{ committed: false }` when a newer
   * login / signup or a logout started meanwhile: no POST /login is sent if
   * that happened during the passkey prompt, and nothing is committed if it
   * happened while the POST was in flight.
   */
  async function login(): Promise<LoginOutcome> {
    const remaining = getAuthChallengeRemainingSeconds();
    if (remaining > 0) {
      throw new PasskeyChallengeRateLimitError(remaining);
    }
    const seam = e2eAuthSeams();
    const ticket = auth.begin();
    // New wallet epoch: an on-demand restore still in flight for the previous
    // session can never bind (or be returned) once this connects.
    const walletTicket = beginWalletAuthTransition();
    const [{ challengeId, challenge, rpId }, passkeyKit] = await Promise.all([
      requestTrackedChallenge('signin'),
      seam?.connectWallet ? null : import('../utils/passkey-kit'),
    ]);
    if (!auth.isCurrent(ticket)) return { committed: false };

    const { rawResponse, keyIdBase64, contractId, walletConnected } = passkeyKit
      ? await passkeyKit.account.connectWallet({ challenge, rpId, allowUndeployed: true })
      : await seam!.connectWallet!({ challenge, rpId });

    await auth.requestsSettled();
    if (!auth.isCurrent(ticket)) return { committed: false };

    const loginResult = await auth.trackRequest(submitLogin(import.meta.env.PUBLIC_API_URL, {
      type: 'connect',
      challengeId,
      keyId: keyIdBase64,
      contractId,
      response: rawResponse,
    }));
    if (!auth.isCurrent(ticket)) return { committed: false };

    setUserAuth(contractId, keyIdBase64, loginResult.username);
    // Bind the singleton to THIS login's wallet (verified); if a stale restore
    // overwrote it meanwhile, the next getConnectedAccount() re-connects it.
    if (passkeyKit && walletConnected !== false) {
      completeInteractiveWallet(passkeyKit, walletTicket, contractId, keyIdBase64);
    }
    notifyAuthTransition();
    return { committed: true };
  }

  async function signUp(username: string): Promise<LoginOutcome> {
    const parsed = parseUsername(username);
    if (!parsed.ok) {
      throw new Error(usernameProblem(username) ?? 'Invalid username.');
    }
    const remaining = getAuthChallengeRemainingSeconds();
    if (remaining > 0) {
      throw new PasskeyChallengeRateLimitError(remaining);
    }
    const canonicalUsername = parsed.username;

    const transitionObserver = observeAuthTransitions();
    try {
      const seam = e2eAuthSeams();
      const ticket = auth.begin();
      const walletTicket = beginWalletAuthTransition();
      const hasCompetingAuthEvent = () => !auth.isCurrent(ticket) || transitionObserver.hasCompetingTransition();
      const [{ challengeId, challenge, rpId }, passkeyKit] = await Promise.all([
        requestTrackedChallenge('signup'),
        seam?.createWallet && seam?.send ? null : import('../utils/passkey-kit'),
      ]);
      if (hasCompetingAuthEvent()) return { committed: false };

      const { rawResponse, keyIdBase64, contractId, signedTx } = seam?.createWallet
        ? await seam.createWallet('smol.xyz', `SMOL — ${canonicalUsername}`, { challenge, rpId })
        : await passkeyKit!.account.createWallet('smol.xyz', `SMOL — ${canonicalUsername}`, { challenge, rpId });

      await auth.requestsSettled();
      return await createAccountSession({
        apiUrl: import.meta.env.PUBLIC_API_URL,
        payload: {
          type: 'create',
          challengeId,
          keyId: keyIdBase64,
          contractId,
          response: rawResponse,
          username: canonicalUsername,
        },
        deployWallet: () => (seam?.send ? seam.send(signedTx) : passkeyKit!.send(signedTx)),
        fetchImpl: fetchSignup,
        // A newer transition in this tab, or one from another tab / sibling
        // origin, owns the session: keep it.
        hasCompetingAuthEvent,
        commitSession: ({ username: serverUsername }) => {
          transitionObserver.close();
          setUserAuth(contractId, keyIdBase64, serverUsername ?? canonicalUsername);
          if (passkeyKit && !seam?.createWallet) {
            completeInteractiveWallet(passkeyKit, walletTicket, contractId, keyIdBase64);
          }
          notifyAuthTransition();
        },
      });
    } finally {
      transitionObserver.close();
    }
  }

  /**
   * Explicit logout: every in-flight login / signup becomes stale, local state
   * clears synchronously, other tabs are notified, then
   * POST /logout clears the server cookie. The redirect home is skipped if a
   * newer login started meanwhile.
   */
  async function logout() {
    const { ticket, done } = auth.signOut(async (logoutTicket) => {
      await submitLogout(import.meta.env.PUBLIC_API_URL, fetchWithLogoutTimeout);
      if (auth.isCurrent(logoutTicket)) notifyAuthTransition({ action: 'logout' });
    });
    // Drop the singleton's signer FIRST: nothing resolving after this can sign
    // for the signed-out account.
    signOutWallet();
    clearUserAuth();
    resetBalance();
    clearPrivateState();
    notifyAuthTransition({ action: 'logout' });

    await done;
    if (auth.isCurrent(ticket)) await navigate('/');
  }

  return {
    login,
    signUp,
    logout,
  };
}
