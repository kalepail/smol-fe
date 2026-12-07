import { expect, test } from '@playwright/test';

const OWNER_CONTRACT = 'CFIXTUREUSER0000000000000000000000000000000000000000000001';

function fakeSmolJwt() {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ sub: OWNER_CONTRACT, key: 'fixture-key-1', exp: Math.floor(Date.now() / 1000) + 3600 })
  ).toString('base64url');
  return `${header}.${payload}.sig`;
}

const VIEWPORTS = [
  { tag: 'mobile', width: 390, height: 844 },
  { tag: 'desktop', width: 1440, height: 900 },
];

for (const vp of VIEWPORTS) {
  test(`legal links in auth sheet, account sheet, /account, and /terms + /privacy (${vp.tag})`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });

    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // 1. Signed-out: open AuthSheet -> verify 44x44px Terms/Privacy/CC BY 4.0 links -> navigate to /terms
    await page.goto('/');
    await page.getByRole('button', { name: 'Sign in' }).first().click();
    const authDialog = page.locator('dialog[open]');
    const authLegal = authDialog.getByRole('navigation', { name: 'About and legal' });
    await expect(authLegal).toBeVisible();
    await expect(authLegal.getByRole('link', { name: 'Terms', exact: true })).toHaveAttribute('href', '/terms');
    await expect(authLegal.getByRole('link', { name: 'Privacy', exact: true })).toHaveAttribute('href', '/privacy');
    await expect(authLegal.getByRole('link', { name: 'CC BY 4.0', exact: true })).toHaveAttribute(
      'href',
      'https://creativecommons.org/licenses/by/4.0/'
    );

    const authLinkDims = await page.evaluate(() =>
      Array.from(document.querySelectorAll('dialog[open] nav[aria-label="About and legal"] a')).map((a) => {
        const r = a.getBoundingClientRect();
        return { w: r.width, h: r.height };
      })
    );
    expect(authLinkDims.length, `AuthSheet legal links found (${vp.tag})`).toBeGreaterThanOrEqual(3);
    for (const dim of authLinkDims) {
      expect(dim.w, `AuthSheet legal link width < 44px (${vp.tag})`).toBeGreaterThanOrEqual(43.5);
      expect(dim.h, `AuthSheet legal link height < 44px (${vp.tag})`).toBeGreaterThanOrEqual(43.5);
    }

    await authLegal.getByRole('link', { name: 'Terms', exact: true }).click();
    await expect(page).toHaveURL(/\/terms$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Terms of Service' })).toBeVisible();
    await expect(page.getByText('available under Creative Commons Attribution 4.0 (CC BY 4.0)')).toBeVisible();
    await expect(page.getByText('Creative Commons Attribution 4.0 International License (CC BY 4.0)')).toBeVisible();
    await expect(page.getByText('film, TV, broadcast radio, Studio Games')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

    // Cross-link to Privacy Policy
    await page.getByRole('link', { name: 'Privacy Policy', exact: true }).first().click();
    await expect(page).toHaveURL(/\/privacy$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeVisible();
    await expect(page.getByText('smol_token').first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'privacy@smol.xyz' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

    // 2. Signed-in: AccountSheet + /account legal links
    await context.addCookies([
      { name: 'smol_token', httpOnly: true, value: fakeSmolJwt(), url: 'http://127.0.0.1:4328' },
    ]);
    await page.goto('/');
    await page.getByRole('button', { name: /Open account menu/ }).click();
    const acctDialog = page.locator('dialog[open]');
    const acctLegal = acctDialog.getByRole('navigation', { name: 'About and legal' });
    await expect(acctLegal).toBeVisible();
    await expect(acctLegal.getByRole('link', { name: 'Terms', exact: true })).toHaveAttribute('href', '/terms');
    await expect(acctLegal.getByRole('link', { name: 'Privacy', exact: true })).toHaveAttribute('href', '/privacy');

    const acctLinkDims = await page.evaluate(() =>
      Array.from(document.querySelectorAll('dialog[open] nav[aria-label="About and legal"] a')).map((a) => {
        const r = a.getBoundingClientRect();
        return { w: r.width, h: r.height };
      })
    );
    expect(acctLinkDims.length, `AccountSheet legal links found (${vp.tag})`).toBeGreaterThanOrEqual(3);
    for (const dim of acctLinkDims) {
      expect(dim.w, `AccountSheet legal link width < 44px (${vp.tag})`).toBeGreaterThanOrEqual(43.5);
      expect(dim.h, `AccountSheet legal link height < 44px (${vp.tag})`).toBeGreaterThanOrEqual(43.5);
    }

    await acctDialog.getByRole('link', { name: 'Account & transfers' }).click();
    await expect(page).toHaveURL(/\/account$/);
    const pageLegal = page.getByRole('navigation', { name: 'Legal' });
    await expect(pageLegal).toBeVisible();
    await expect(pageLegal.getByRole('link', { name: 'Terms', exact: true })).toHaveAttribute('href', '/terms');
    await expect(pageLegal.getByRole('link', { name: 'Privacy', exact: true })).toHaveAttribute('href', '/privacy');

    expect(pageErrors, 'No uncaught page errors').toEqual([]);
  });
}
