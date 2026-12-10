import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { StrKey, hash } from '@stellar/stellar-sdk';
import { installStellarMock } from './helpers/stellarMock';

const API_URL = 'http://127.0.0.1:4329';
const FRONTEND_URL = 'http://127.0.0.1:4328';
const KEY_ID = 'username-key-1';
const KALE = (n: number) => BigInt(n) * 10_000_000n;

function contractFor(seed: string): string {
  return StrKey.encodeContract(hash(Buffer.from(`smol-e2e-username-${seed}`)));
}

function makeSmolJwt(sub: string, key = KEY_ID) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(
    JSON.stringify({ sub, key, exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url');
  return `${header}.${body}.fixture-sig`;
}

async function signInCookie(context: BrowserContext, sub: string, key = KEY_ID) {
  await context.addCookies([
    { name: 'smol_token', httpOnly: true, value: makeSmolJwt(sub, key), url: FRONTEND_URL },
  ]);
}

async function installSignupSeam(page: Page, contractId: string, keyId = KEY_ID) {
  await page.addInitScript(
    ({ cid, kid }) => {
      (globalThis as unknown as { __smolCreateWalletCalls?: string[] }).__smolCreateWalletCalls = [];
      (globalThis as unknown as { __smolAuthSeams?: unknown }).__smolAuthSeams = {
        connectWallet: async ({ challenge, rpId }: { challenge: string; rpId: string }) => ({
          rawResponse: { id: kid, type: 'public-key', challenge, rpId },
          keyIdBase64: kid,
          contractId: cid,
        }),
        createWallet: async (_app: string, userLabel: string, { challenge, rpId }: { challenge: string; rpId: string }) => {
          (globalThis as unknown as { __smolCreateWalletCalls: string[] }).__smolCreateWalletCalls.push(userLabel);
          return {
            rawResponse: { id: kid, type: 'public-key', challenge, rpId },
            keyIdBase64: kid,
            contractId: cid,
            signedTx: 'fixture-signed-xdr',
          };
        },
        send: async () => ({ status: 'SUCCESS' }),
      };
    },
    { cid: contractId, kid: keyId },
  );
}

const pill = (page: Page) => page.getByRole('button', { name: /Open account menu/i });

test.describe('Self-serve username editing and display', () => {
  test('invalid and reserved signup names are blocked before passkey creation', async ({ page }) => {
    const cid = contractFor('signup-guard');
    await page.setViewportSize({ width: 1280, height: 800 });
    await installSignupSeam(page, cid);

    const authRequests: string[] = [];
    page.on('request', (req) => {
      if (req.url() === `${API_URL}/auth/challenge` || req.url() === `${API_URL}/login`) {
        authRequests.push(req.url());
      }
    });

    await page.goto('/');
    await page.getByRole('button', { name: 'Sign in' }).first().click();
    const sheet = page.locator('dialog[open]');
    await sheet.getByText('Create account', { exact: true }).click();
    await expect(
      sheet.getByText('Use 2 to 32 letters, numbers, spaces, dots, dashes or underscores.'),
    ).toBeVisible();

    const input = sheet.getByLabel('Username');
    const submit = sheet.getByRole('button', { name: 'Create account' });

    // Too short
    await input.fill('a');
    await submit.click();
    await expect(sheet.getByRole('alert')).toHaveText(
      'Use 2 to 32 letters, numbers, spaces, dots, dashes or underscores.',
    );

    // A character other than letters, numbers, spaces, dots, dashes or underscores
    await input.fill('two/words');
    await submit.click();
    await expect(sheet.getByRole('alert')).toHaveText(
      'Use 2 to 32 letters, numbers, spaces, dots, dashes or underscores.',
    );

    // Punctuation-only
    await input.fill('...');
    await submit.click();
    await expect(sheet.getByRole('alert')).toHaveText(
      'Use 2 to 32 letters, numbers, spaces, dots, dashes or underscores.',
    );

    // Reserved name (separator-folded)
    await input.fill('Deleted_Account');
    await submit.click();
    await expect(sheet.getByRole('alert')).toHaveText("That name isn't available.");

    // Zero passkeys created and zero auth network calls made
    const callsBeforeValid = await page.evaluate(
      () => (globalThis as unknown as { __smolCreateWalletCalls: string[] }).__smolCreateWalletCalls.length,
    );
    expect(callsBeforeValid).toBe(0);
    expect(authRequests).toEqual([]);

    // Valid name (with surrounding spaces) trims canonically and succeeds
    await input.fill('  Synth_Pilot  ');
    const loginResp = page.waitForResponse(
      (res) => res.url() === `${API_URL}/login` && res.request().method() === 'POST',
    );
    await submit.click();
    await loginResp;

    const callsAfterValid = await page.evaluate(
      () => (globalThis as unknown as { __smolCreateWalletCalls: string[] }).__smolCreateWalletCalls,
    );
    expect(callsAfterValid).toEqual(['SMOL — Synth_Pilot']);
    await expect(pill(page)).toBeVisible();
    await expect(pill(page).locator('[data-account-name]')).toHaveText('Synth_Pilot');
    await expect(pill(page)).toHaveAccessibleName(/^Open account menu/);
  });

  test('missing-name "Set name" flow in AccountSheet persists and updates TopBar without breaking aria-label', async ({
    page,
    context,
  }) => {
    const cid = contractFor('missing-name');
    await page.setViewportSize({ width: 1280, height: 800 });
    await signInCookie(context, cid);
    await installStellarMock(page, () => ({ minted: [], balances: {}, kale: KALE(500) }));

    await page.goto('/');
    await expect(pill(page).locator('[data-header-balance]')).toHaveText('500 KALE', { timeout: 15_000 });
    await expect(pill(page)).toHaveAccessibleName('Open account menu, 500 KALE');
    await expect(pill(page).locator('[data-account-name]')).toHaveText(/^C[A-Z0-9]{5}…[A-Z0-9]{4}$/);

    await pill(page).click();
    const sheet = page.locator('dialog[open]');
    await expect(sheet.getByRole('heading', { name: 'Your library' })).toBeVisible();
    await expect(sheet.locator('[data-display-name]')).toHaveText('Not set');
    await expect(
      sheet.getByText('Shown on your songs and mixtapes instead of your wallet address.'),
    ).toBeVisible();
    await expect(sheet.getByRole('link', { name: 'Public profile' })).toHaveAttribute(
      'href',
      `/artists/${encodeURIComponent(cid)}`,
    );

    await sheet.getByRole('button', { name: 'Set name' }).click();
    const input = sheet.getByLabel('Display name');
    const saveBtn = sheet.getByRole('button', { name: 'Save' });

    // Reserved name shows inline error and disables Save
    await input.fill('smol');
    await expect(sheet.getByRole('alert')).toHaveText("That name isn't available.");
    await expect(saveBtn).toBeDisabled();

    // Valid name saves via PATCH /account/username with no Set-Cookie
    await input.fill('Star_Maker');
    await expect(saveBtn).toBeEnabled();
    const patchPromise = page.waitForResponse(
      (res) => res.url() === `${API_URL}/account/username` && res.request().method() === 'PATCH',
    );
    await saveBtn.click();
    const patchRes = await patchPromise;
    expect(patchRes.status()).toBe(200);
    expect(patchRes.headers()['set-cookie']).toBeUndefined();

    await expect(sheet.locator('[data-display-name]')).toHaveText('Star_Maker');
    await expect(sheet.getByRole('button', { name: 'Edit' })).toBeVisible();
    await expect(pill(page).locator('[data-account-name]')).toHaveText('Star_Maker');
    await expect(pill(page)).toHaveAccessibleName('Open account menu, 500 KALE');

    // Reloading the page hydrates live username from GET /session
    const sessionPromise = page.waitForResponse(`${API_URL}/session`);
    await page.reload();
    await sessionPromise;
    await expect(pill(page).locator('[data-account-name]')).toHaveText('Star_Maker');
  });

  test('inline display-name editing on /account validates, cancels on Escape, and saves', async ({
    page,
    context,
  }) => {
    const cid = contractFor('account-page');
    await page.setViewportSize({ width: 1280, height: 800 });
    await signInCookie(context, cid);

    // Seed an existing name via PATCH
    await page.goto('/account');
    await expect(page.getByRole('heading', { name: 'Account', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Set name' }).click();
    await page.getByLabel('Display name').fill('First_Name');
    const firstPatch = page.waitForResponse(
      (res) => res.url() === `${API_URL}/account/username` && res.request().method() === 'PATCH',
    );
    await page.getByRole('button', { name: 'Save' }).click();
    await firstPatch;
    await expect(page.locator('[data-display-name]')).toHaveText('First_Name');

    // Open Edit mode: Save disabled while unchanged, Escape cancels cleanly
    await page.getByRole('button', { name: 'Edit' }).click();
    const input = page.getByLabel('Display name');
    await expect(input).toHaveValue('First_Name');
    await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled();
    await input.press('Escape');
    await expect(page.locator('[data-display-name]')).toHaveText('First_Name');

    // Re-open Edit mode and rename
    await page.getByRole('button', { name: 'Edit' }).click();
    await input.fill('Updated.Name-1');
    const secondPatch = page.waitForResponse(
      (res) => res.url() === `${API_URL}/account/username` && res.request().method() === 'PATCH',
    );
    await page.getByRole('button', { name: 'Save' }).click();
    await secondPatch;

    await expect(page.locator('[data-display-name]')).toHaveText('Updated.Name-1');
    await expect(pill(page).locator('[data-account-name]')).toHaveText('Updated.Name-1');
  });

  test('renaming updates feed, mixtapes, mixtape detail, and artist views in place', async ({
    page,
    context,
  }) => {
    const owner = 'CMIXOWNERUNAME';
    await page.setViewportSize({ width: 1280, height: 800 });
    await signInCookie(context, owner);

    // Seed initial name on the fixture server
    const initRes = await page.request.patch(`${API_URL}/account/username`, {
      headers: { Cookie: `smol_token=${makeSmolJwt(owner)}` },
      data: { username: 'Alpha_Creator' },
    });
    expect(initRes.status()).toBe(200);

    let currentName = 'Alpha_Creator';
    const customTrack = {
      Id: 'first-smol',
      Title: 'Live Rename Track',
      Song_1: 'first',
      Address: owner,
      Public: 1,
      Plays: 10,
      Views: 25,
    };

    await page.route(`${API_URL}/**`, async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.method() === 'PATCH' && url.pathname === '/account/username') {
        const res = await route.fetch();
        if (res.status() === 200) {
          const json = await res.json();
          currentName = json.username;
          await route.fulfill({ response: res, json });
          return;
        }
        await route.fulfill({ response: res });
        return;
      }
      if (req.method() === 'GET' && url.pathname === '/') {
        await route.fulfill({
          json: {
            smols: [{ ...customTrack, Username: currentName }],
            users: [{ Address: owner, Username: currentName }],
            pagination: { hasMore: false, nextCursor: null },
          },
        });
        return;
      }
      if (req.method() === 'GET' && url.pathname === `/artists/${owner}/smols`) {
        await route.fulfill({
          json: {
            smols: [{ ...customTrack, Username: currentName }],
            artist: { Address: owner, Username: currentName },
            users: [{ Address: owner, Username: currentName }],
            pagination: { hasMore: false, nextCursor: null },
          },
        });
        return;
      }
      await route.continue();
    });

    // 1. Home feed shows initial name and updates in place on rename
    await page.goto('/');
    await expect(page.getByText('Alpha_Creator', { exact: true }).first()).toBeVisible();
    await pill(page).click();
    const sheet = page.locator('dialog[open]');
    await sheet.getByRole('button', { name: 'Edit' }).click();
    await sheet.getByLabel('Display name').fill('Beta_Creator');
    await sheet.getByRole('button', { name: 'Save' }).click();
    await expect(sheet.locator('[data-display-name]')).toHaveText('Beta_Creator');
    await sheet.getByRole('button', { name: 'Close' }).click();

    await expect(pill(page).locator('[data-account-name]')).toHaveText('Beta_Creator');
    await expect(page.locator('article').filter({ hasText: 'Live Rename Track' }).getByText('Beta_Creator')).toBeVisible();

    // 2. Mixtapes detail (owner cohort mx-uname-night-drive) shows creatorName + updates in place
    await page.goto('/mixtapes/mx-uname-night-drive');
    await expect(page.getByRole('link', { name: 'Beta_Creator' })).toBeVisible();
    await expect(page.getByText('Fixture Artist').first()).toBeVisible();

    await pill(page).click();
    const detailSheet = page.locator('dialog[open]');
    await detailSheet.getByRole('button', { name: 'Edit' }).click();
    await detailSheet.getByLabel('Display name').fill('Gamma_Creator');
    await detailSheet.getByRole('button', { name: 'Save' }).click();
    await detailSheet.getByRole('button', { name: 'Close' }).click();

    await expect(page.getByRole('link', { name: 'Gamma_Creator' })).toBeVisible();

    // 3. Artist page shows updated name and updates in place on another rename
    await page.goto(`/artists/${owner}`);
    await expect(page.getByRole('heading', { name: 'Gamma_Creator', exact: true })).toBeVisible();

    await pill(page).click();
    const artistSheet = page.locator('dialog[open]');
    await artistSheet.getByRole('button', { name: 'Edit' }).click();
    await artistSheet.getByLabel('Display name').fill('Delta_Creator');
    await artistSheet.getByRole('button', { name: 'Save' }).click();
    await artistSheet.getByRole('button', { name: 'Close' }).click();

    await expect(page.getByRole('heading', { name: 'Delta_Creator', exact: true })).toBeVisible();
  });

  test('cross-tab rename syncs TopBar in sibling tab without resetting KALE balance', async ({
    context,
  }) => {
    const cid = contractFor('cross-tab');
    await signInCookie(context, cid);

    const tabA = await context.newPage();
    const tabB = await context.newPage();
    await tabA.setViewportSize({ width: 1280, height: 800 });
    await tabB.setViewportSize({ width: 1280, height: 800 });

    const statsB = await installStellarMock(tabB, () => ({ minted: [], balances: {}, kale: KALE(750) }));
    await installStellarMock(tabA, () => ({ minted: [], balances: {}, kale: KALE(750) }));

    await tabA.goto('/');
    await tabB.goto('/');
    await expect(pill(tabB).locator('[data-header-balance]')).toHaveText('750 KALE', { timeout: 15_000 });
    const readsBeforeRename = statsB.getLedgerEntries;

    await pill(tabA).click();
    const sheetA = tabA.locator('dialog[open]');
    await sheetA.getByRole('button', { name: 'Set name' }).click();
    await sheetA.getByLabel('Display name').fill('Synced_Across_Tabs');
    await sheetA.getByRole('button', { name: 'Save' }).click();
    await expect(sheetA.locator('[data-display-name]')).toHaveText('Synced_Across_Tabs');

    // Tab B receives BroadcastChannel profile-updated without resetting balance or re-reading chain
    await expect(pill(tabB).locator('[data-account-name]')).toHaveText('Synced_Across_Tabs', { timeout: 10_000 });
    await expect(pill(tabB).locator('[data-header-balance]')).toHaveText('750 KALE');
    expect(statsB.getLedgerEntries).toBe(readsBeforeRename);

    await tabA.close();
    await tabB.close();
  });

  test('cross-tab cookie switch returns 409 SESSION_MISMATCH and never overwrites the other account', async ({
    page,
    context,
  }) => {
    const accountA = contractFor('mismatch-a');
    const accountB = contractFor('mismatch-b');
    await page.setViewportSize({ width: 1280, height: 800 });

    // Seed both accounts with distinct names
    expect(
      (
        await page.request.patch(`${API_URL}/account/username`, {
          headers: { Cookie: `smol_token=${makeSmolJwt(accountA, 'key-a')}` },
          data: { username: 'Account_A_Name' },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await page.request.patch(`${API_URL}/account/username`, {
          headers: { Cookie: `smol_token=${makeSmolJwt(accountB, 'key-b')}` },
          data: { username: 'Account_B_Safe' },
        })
      ).status(),
    ).toBe(200);

    await signInCookie(context, accountA, 'key-a');
    await page.goto('/account');
    await expect(page.locator('[data-display-name]')).toHaveText('Account_A_Name');

    // Open Edit while tab still believes it is Account A, then silently switch browser cookie to Account B
    await page.getByRole('button', { name: 'Edit' }).click();
    await signInCookie(context, accountB, 'key-b');

    await page.getByLabel('Display name').fill('Hijack_Attempt');
    const patchPromise = page.waitForResponse(
      (res) => res.url() === `${API_URL}/account/username` && res.request().method() === 'PATCH',
    );
    await page.getByRole('button', { name: 'Save' }).click();
    const patchRes = await patchPromise;
    expect(patchRes.status()).toBe(409);

    // Session reconciles to Account B with its original name untouched
    await expect(pill(page).locator('[data-account-name]')).toHaveText('Account_B_Safe', { timeout: 10_000 });
    await expect(page.locator('[data-display-name]')).toHaveText('Account_B_Safe');

    // Double-check Account B on the server was never mutated
    const sessionB = await (
      await page.request.get(`${API_URL}/session`, {
        headers: { Cookie: `smol_token=${makeSmolJwt(accountB, 'key-b')}` },
      })
    ).json();
    expect(sessionB.username).toBe('Account_B_Safe');
  });

  test('foreground visibilitychange reconciles cross-device rename without resetting KALE balance', async ({
    page,
    context,
  }) => {
    const cid = contractFor('foreground-sync');
    await page.setViewportSize({ width: 1280, height: 800 });
    await signInCookie(context, cid);
    const stats = await installStellarMock(page, () => ({ minted: [], balances: {}, kale: KALE(900) }));

    expect(
      (
        await page.request.patch(`${API_URL}/account/username`, {
          headers: { Cookie: `smol_token=${makeSmolJwt(cid)}` },
          data: { username: 'Web_Original' },
        })
      ).status(),
    ).toBe(200);

    await page.goto('/');
    await expect(pill(page).locator('[data-header-balance]')).toHaveText('900 KALE', { timeout: 15_000 });
    await expect(pill(page).locator('[data-account-name]')).toHaveText('Web_Original');
    const readsBefore = stats.getLedgerEntries;

    // Simulate another device (iOS/Android) renaming the account without touching web smol_auth_epoch
    expect(
      (
        await page.request.patch(`${API_URL}/account/username`, {
          headers: { Cookie: `smol_token=${makeSmolJwt(cid)}` },
          data: { username: 'Mobile_Renamed' },
        })
      ).status(),
    ).toBe(200);

    const sessionResp = page.waitForResponse(`${API_URL}/session`);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await sessionResp;

    await expect(pill(page).locator('[data-account-name]')).toHaveText('Mobile_Renamed');
    await expect(pill(page).locator('[data-header-balance]')).toHaveText('900 KALE');
    expect(stats.getLedgerEntries).toBe(readsBefore);
  });
});
