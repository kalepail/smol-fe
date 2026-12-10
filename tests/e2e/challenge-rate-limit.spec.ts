import { expect, test, type Page } from '@playwright/test';

const API_URL = 'http://127.0.0.1:4329';
const USER_CONTRACT = 'CFIXTUREUSER0000000000000000000000000000000000000000000001';
const USER_KEY_ID = 'fixture-key-1';

async function installPasskeySeam(page: Page) {
  await page.addInitScript(
    ({ cid, kid }) => {
      (globalThis as unknown as { __smolAuthSeams?: unknown }).__smolAuthSeams = {
        connectWallet: async ({ challenge, rpId }: { challenge: string; rpId: string }) => ({
          rawResponse: { id: kid, type: 'public-key', challenge, rpId },
          keyIdBase64: kid,
          contractId: cid,
        }),
        createWallet: async (_app: string, _user: string, { challenge, rpId }: { challenge: string; rpId: string }) => ({
          rawResponse: { id: kid, type: 'public-key', challenge, rpId },
          keyIdBase64: kid,
          contractId: cid,
          signedTx: 'fixture-signed-xdr',
        }),
        send: async () => ({ status: 'SUCCESS' }),
      };
    },
    { cid: USER_CONTRACT, kid: USER_KEY_ID },
  );
}

test.describe('Passkey challenge 429 countdown @isolated', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeEach(async ({ request }) => {
    await request.delete(`${API_URL}/__rate-limit-challenge`);
  });

  test.afterEach(async ({ request }) => {
    await request.delete(`${API_URL}/__rate-limit-challenge`);
  });

  test('shows live countdown, disables passkey buttons across modes, never auto-retries, and recovers when done', async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await installPasskeySeam(page);
    await request.post(`${API_URL}/__rate-limit-challenge`, {
      data: { count: 1, retryAfter: 3 },
    });

    const challengeCalls: number[] = [];
    page.on('request', (req) => {
      if (req.url() === `${API_URL}/auth/challenge` && req.method() === 'POST') {
        challengeCalls.push(Date.now());
      }
    });

    await page.goto('/');
    await page.getByRole('button', { name: 'Sign in' }).first().click();
    const sheet = page.locator('dialog[open]');
    const signInButton = sheet.getByRole('button', { name: 'Sign in with passkey' });

    await signInButton.click();

    const alert = sheet.locator('[data-challenge-rate-limit]');
    await expect(alert).toBeVisible();
    await expect(alert).toHaveText(
      /Too many passkey requests from this network\. Try again in [23] seconds\./,
    );
    await expect(signInButton).toBeDisabled();

    // Switching to Create account keeps the countdown visible and disables Create account too.
    await sheet.getByText('Create account', { exact: true }).click();
    await sheet.getByLabel('Username').fill('Rate Test');
    const createButton = sheet.getByRole('button', { name: 'Create account' });
    await expect(alert).toBeVisible();
    await expect(createButton).toBeDisabled();

    // Switch back to Sign in and watch it reach 1 second and clear on its own.
    await sheet.getByText('Sign in', { exact: true }).click();
    await expect(alert).toHaveText(
      'Too many passkey requests from this network. Try again in 1 second.',
      { timeout: 3_500 },
    );
    await expect(alert).toBeHidden({ timeout: 2_500 });
    await expect(signInButton).toBeEnabled();

    // Zero automatic retry calls were made while waiting or after clearing.
    expect(challengeCalls.length).toBe(1);

    // Manual retry now succeeds.
    const loginResp = page.waitForResponse(
      (res) => res.url() === `${API_URL}/login` && res.request().method() === 'POST',
    );
    await signInButton.click();
    await loginResp;
    expect(challengeCalls.length).toBe(2);
    await expect(sheet).toBeHidden();
  });

  test('falls back to 60 seconds when Retry-After is missing on signup', async ({ page, request }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await installPasskeySeam(page);
    await request.post(`${API_URL}/__rate-limit-challenge`, {
      data: { count: 1, retryAfter: null },
    });

    await page.goto('/');
    await page.getByRole('button', { name: 'Sign in' }).first().click();
    const sheet = page.locator('dialog[open]');
    await sheet.getByText('Create account', { exact: true }).click();
    await sheet.getByLabel('Username').fill('Fallback User');
    const createButton = sheet.getByRole('button', { name: 'Create account' });

    await createButton.click();

    const alert = sheet.locator('[data-challenge-rate-limit]');
    await expect(alert).toHaveText(
      /Too many passkey requests from this network\. Try again in (59|60) seconds\./,
    );
    await expect(createButton).toBeDisabled();
  });

  test('rounds up to minutes past 90 seconds', async ({ page, request }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await installPasskeySeam(page);
    await request.post(`${API_URL}/__rate-limit-challenge`, {
      data: { count: 1, retryAfter: 91 },
    });

    await page.goto('/');
    await page.getByRole('button', { name: 'Sign in' }).first().click();
    const sheet = page.locator('dialog[open]');
    await sheet.getByRole('button', { name: 'Sign in with passkey' }).click();

    const alert = sheet.locator('[data-challenge-rate-limit]');
    await expect(alert).toHaveText(
      'Too many passkey requests from this network. Try again in 2 minutes.',
    );
  });
});
