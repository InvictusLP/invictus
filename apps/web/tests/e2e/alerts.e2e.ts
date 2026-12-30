import { positionListSchema } from '@invictus/schemas';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { build } from 'esbuild';
import { BUILD_EPOCH } from '../../mocks/config';
import { createMockRuntime } from '../../mocks/runtime';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });

for (const width of [375, 1280]) {
  test(`signed out at ${width}px, Alerts speaks of alerts and is reached by keyboard`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.route('**/v1/**', (route) => {
      const { pathname, search } = new URL(route.request().url());
      const { status, body } = runtime.request(pathname + search);
      return route.fulfill({ status, json: body });
    });
    await page.goto('/alerts/');
    const main = page.locator('main');
    await expect(main.getByRole('heading', { name: 'Your alerts' })).toBeVisible();
    await expect(main).not.toContainText(/liquidity|balances|earnings/i);
    await expect(main.locator('.content-enter')).toHaveCSS('animation-name', 'none');
    const signIn = main.getByRole('button', { name: 'Sign in' });
    await expect(main.getByRole('button')).toHaveCount(1);
    for (let press = 0; press < 40; press += 1) {
      await page.keyboard.press('Tab');
      if (await signIn.evaluate((element) => element === document.activeElement)) break;
    }
    await expect(signIn).toBeFocused();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
}

test('signed out, the alert dialog of a pool lets go of the focus before sign-in opens', async ({ page, baseURL }) => {
  // The sign-in vendor is never reached: only what this app does before it opens is under test.
  await page.route(
    (url) => url.origin !== baseURL,
    (route) => route.abort(),
  );
  await page.route('**/v1/**', (route) => {
    const { pathname, search } = new URL(route.request().url());
    const { status, body } = runtime.request(pathname + search);
    return route.fulfill({ status, json: body });
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.locator('main a[href*="/pool/"]').first().click();
  await page
    .getByRole('button', { name: /^Alerts, / })
    .first()
    .press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Alerts' });
  await expect(dialog).toContainText('Your alerts');
  await expect(dialog.getByRole('button', { name: /^(Price|Add)/ })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Sign in' }).press('Enter');
  await expect(dialog).toHaveCount(0);
});

async function returnsFocus(page: Page, bell: Locator) {
  const dialog = page.getByRole('dialog', { name: 'Alerts' });
  for (const way of ['Escape', 'Close', 'Escape']) {
    await bell.press('Enter');
    await expect(dialog).toBeFocused();
    // The bell's own tooltip takes an Escape pressed before it has faded.
    await expect(page.locator('[role="tooltip"]', { hasText: 'Alerts' })).toHaveCount(0);
    if (way === 'Escape') await page.keyboard.press('Escape');
    else await dialog.getByRole('button', { name: 'Close', exact: true }).press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(bell).toBeFocused();
  }
}

test('closing the alert dialog returns focus to the pool footer', async ({ page }) => {
  await page.route('**/v1/**', (route) => {
    const { pathname, search } = new URL(route.request().url());
    const { status, body } = runtime.request(pathname + search);
    return route.fulfill({ status, json: body });
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.locator('main a[href*="/pool/"]').first().click();
  await returnsFocus(page, page.locator('main footer').getByRole('button', { name: /^Alerts, / }));
});

test('closing the alert dialog returns focus to the position row that opened it', async ({ page }) => {
  // The exported Positions screen needs a real session, so its rows are mounted alone, with simulated positions.
  const { outputFiles } = await build({
    stdin: {
      contents: `
        import { createRoot } from 'react-dom/client';
        import { TooltipProvider } from '@/components/ui/tooltip';
        import { PositionRow } from '@/features/positions/components/position-row';
        import { QueryProvider } from '@/providers/query';
        createRoot(document.querySelector('ul')).render(
          <QueryProvider><TooltipProvider>
            {window.positions.map((each) => <PositionRow key={each.id} position={each} asOf={0} onAction={() => {}} />)}
          </TooltipProvider></QueryProvider>,
        );`,
      loader: 'tsx',
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: 'esm',
    jsx: 'automatic',
    tsconfig: 'tsconfig.json',
    external: ['*/auth-vendor.tsx'],
    define: {
      'process.env.NODE_ENV': '"production"',
      'process.env.NEXT_PUBLIC_MOCK_MODE': '"false"',
      'process.env': '{}',
    },
  });
  const { positions } = positionListSchema.parse(runtime.request('/v1/me/positions').body);
  await page.addInitScript((rows) => Object.assign(window, { positions: rows }), positions.slice(0, 2));
  await page.route('**/rows.js', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: outputFiles[0]?.text ?? '' }),
  );
  await page.route('**/rows', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<ul></ul><script type="module" src="/rows.js"></script>' }),
  );
  await page.goto('/rows');
  const bells = page.getByRole('listitem').getByRole('button', { name: /^Alerts, / });
  await expect(bells).toHaveCount(2);
  await returnsFocus(page, bells.nth(1));
});
