import { expect, test } from '@playwright/test';

// Every static shell, at the three widths the layout is built for: it answers, throws nothing, scrolls sideways at no
// width, and reaches nothing but its own origin (the browser calls only INVICTUS).
const WIDTHS = [
  { name: 'phone', width: 375, height: 800 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1280, height: 800 },
] as const;
// A known pool in the seeded mock market. Navigating straight here exercises the static pool shell rewrite.
const POOL_PATH = '/pool/ethereum/pancake/v3/main/0x07bec4f2d2de69b36876ed56b0733c86f2b06634';
const SHELLS = [
  '/',
  POOL_PATH,
  '/alerts/',
  '/portfolio/',
  '/positions/',
  '/rewards/',
  '/settings/',
  '/terms/',
  '/privacy/',
  '/risk/',
];

for (const { name, width, height } of WIDTHS) {
  test.describe(`${name} ${width}px`, () => {
    test.use({ viewport: { width, height } });

    for (const path of SHELLS) {
      test(`${path} renders in place`, async ({ page, context, baseURL }, testInfo) => {
        const origin = baseURL ? new URL(baseURL).origin : undefined;
        const errors: string[] = [];
        const outside: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        context.on('request', (request) => {
          const url = request.url();
          if (!url.startsWith('data:') && !url.startsWith('blob:') && new URL(url).origin !== origin) {
            outside.push(url);
          }
        });
        const response = await page.goto(path, { waitUntil: 'load' });
        expect(response?.status()).toBe(200);
        await expect(page.locator('body')).toBeVisible();
        if (path === '/' || path === POOL_PATH) {
          // Fresh browser contexts open the mock release announcement once. Dismiss it as a visitor would.
          const announcement = page.getByRole('dialog', { name: "What's new" });
          await expect(announcement).toBeVisible({ timeout: 10_000 });
          await page.keyboard.press('Escape');
          await expect(announcement).toBeHidden();
        }
        if (path === '/') {
          const pools = page.getByRole('table', { name: 'Pools' });
          const poolLink = pools.getByRole('link', { name: /^Open .+ \/ .+$/ }).first();
          await expect(poolLink).toBeVisible();
          await expect(poolLink).toHaveAttribute('href', /^\/pool\//);
        }
        if (path === POOL_PATH) {
          await expect(page.getByRole('heading', { name: 'OXR / USDT', exact: true })).toBeVisible();
          await expect(page.getByRole('button', { name: 'Other pools of OXR' })).toBeVisible();
          await expect(page.getByText('Loading the chart', { exact: true })).toBeHidden();
        }
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, 'horizontal scroll').toBeLessThanOrEqual(0);
        if (name !== 'tablet' && (path === '/' || path === POOL_PATH)) {
          const screen = path === '/' ? 'market' : 'pool';
          await page.screenshot({ path: testInfo.outputPath(`${screen}-${name}.png`), animations: 'disabled' });
        }
        if (name === 'desktop' && path === '/') {
          await test.step('Sign in opens the demo account', async () => {
            await page.getByRole('button', { name: 'Sign in', exact: true }).click();
            await expect(page.getByRole('button', { name: 'Account of Trader', exact: true })).toBeVisible();
          });
        }
        expect(errors).toEqual([]);
        expect(outside, 'requests to other origins').toEqual([]);
      });
    }
  });
}
