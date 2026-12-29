import { expect, test } from '@playwright/test';

// Every static shell, at the three widths the layout is built for: it answers, throws nothing, scrolls sideways at no
// width, and reaches nothing but its own origin (the browser calls only INVICTUS).
const WIDTHS = [
  { name: 'phone', width: 375, height: 800 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1280, height: 800 },
] as const;
const SHELLS = [
  '/',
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
      test(`${path} renders in place`, async ({ page, baseURL }) => {
        const errors: string[] = [];
        const outside: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        page.on('request', (request) => {
          const url = request.url();
          if (!url.startsWith('data:') && !url.startsWith('blob:') && !url.startsWith(baseURL ?? '')) outside.push(url);
        });
        const response = await page.goto(path, { waitUntil: 'load' });
        expect(response?.status()).toBe(200);
        await expect(page.locator('body')).toBeVisible();
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, 'horizontal scroll').toBeLessThanOrEqual(0);
        expect(errors).toEqual([]);
        expect(outside, 'requests to other origins').toEqual([]);
      });
    }
  });
}

test('legal documents contain the full text without loading JavaScript or account data', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (request) => {
    if (['script', 'fetch', 'xhr'].includes(request.resourceType())) requests.push(new URL(request.url()).pathname);
  });
  for (const route of ['/terms/', '/privacy/', '/risk/', '/legal/terms/', '/legal/risk/']) {
    await page.goto(route);
    await expect(page.locator('main h1')).toBeVisible();
    await expect(page.locator('main p').first()).toBeVisible();
    await expect(page.locator('script')).toHaveCount(0);
  }
  expect(requests).toEqual([]);
});

test('precompressed pages keep their content, type and CSP in every encoding', async ({ request }) => {
  const get = (encoding: string) => request.get('/terms/', { headers: { 'Accept-Encoding': encoding } });
  const plain = await get('identity');
  expect(plain.status()).toBe(200);
  expect(plain.headers()['content-encoding']).toBeUndefined();
  for (const encoding of ['br', 'gzip']) {
    const compressed = await get(encoding);
    expect(compressed.status()).toBe(200);
    expect(compressed.headers()['content-encoding']).toBe(encoding);
    expect(compressed.headers().vary).toContain('Accept-Encoding');
    expect(compressed.headers()['content-type']).toBe(plain.headers()['content-type']);
    expect(compressed.headers()['content-security-policy']).toBe(plain.headers()['content-security-policy']);
    expect(await compressed.text()).toBe(await plain.text());
  }
  expect((await get('*;q=0')).status()).toBe(406);
});

test('the first connection failure reaches the on-demand toast host', async ({ page }) => {
  await page.route('**/v1/network', (route) => route.fulfill({ status: 503 }));
  await page.goto('/');
  await expect(page.getByText('Connection lost', { exact: true })).toBeVisible({ timeout: 10000 });
  await page.getByRole('button', { name: 'Dismiss', exact: true }).first().click();
  await expect(page.getByText('Connection lost', { exact: true })).toHaveCount(0);
});

test('standalone 404 keeps browser history without mounting the app', async ({ page }) => {
  await page.goto('/terms/');
  const resources: string[] = [];
  page.on('request', (request) => {
    if (['script', 'fetch', 'xhr'].includes(request.resourceType())) resources.push(request.url());
  });
  const response = await page.goto('/unknown-page/');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('link', { name: 'Back to Discover' })).toBeVisible();
  await page.getByRole('button', { name: 'Go back' }).click();
  await expect(page).toHaveURL(/\/terms\/$/);
  expect(resources).toEqual([]);
});
