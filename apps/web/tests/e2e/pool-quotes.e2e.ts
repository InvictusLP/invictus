import { expect, type Page, type Route, test } from '@playwright/test';
import { build } from 'esbuild';
import { BUILD_EPOCH } from '../../mocks/config';
import { createMockRuntime } from '../../mocks/runtime';
import { poolPath } from '../../src/features/pool/model/listed';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const quotePath = /\/(zap|swap)-quote\?/;

let script: string;
test.beforeAll(async () => {
  const { outputFiles } = await build({
    stdin: {
      contents: `
        import { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { TooltipProvider } from '@/components/ui/tooltip';
        import { QueryProvider } from '@/providers/query';
        import { TradePanel } from '@/features/pool/components/trade-panel';
        import { SwapPanel } from '@/features/pool/components/swap-panel';
        function Panel() {
          const [range, onRange] = useState(null);
          const props = {
            identity: window.detail.pool.identity,
            detail: window.detail,
            onReview: spec => document.querySelector('output').textContent = spec.rows({})[0].value,
          };
          return location.hash === '#Swap'
            ? <SwapPanel {...props} />
            : <TradePanel {...props} range={range} onRange={onRange} liquidityRevision={null} zapAmount={null} />;
        }
        createRoot(document.querySelector('main')).render(
          <QueryProvider><TooltipProvider><Panel /></TooltipProvider></QueryProvider>
        );`,
      loader: 'tsx',
      resolveDir: process.cwd(),
    },
    alias: {
      '@/providers/auth': `data:text/javascript,export const useAuth = () => ({status:'signed-in'}); export const useAccountId = () => 'simulated';`,
    },
    bundle: true,
    write: false,
    format: 'esm',
    jsx: 'automatic',
    tsconfig: 'tsconfig.json',
    define: {
      'process.env.NODE_ENV': '"production"',
      'process.env.NEXT_PUBLIC_MOCK_MODE': '"false"',
      'process.env': '{}',
    },
  });
  script = outputFiles[0]?.text ?? '';
});

function answer(route: Route, at = BUILD_EPOCH) {
  const { pathname, search } = new URL(route.request().url());
  expect(route.request().method()).toBe('GET');
  const { status, body } = runtime.request(pathname + search, {}, at);
  return route.fulfill({ status, json: body });
}

async function hold(page: Page, start: () => Promise<void>) {
  const next = Promise.withResolvers<Route>();
  await page.route(quotePath, (route) => next.resolve(route), { times: 1 });
  await start();
  return next.promise;
}

async function open(page: Page, tab: 'Deposit' | 'Swap', base = 'RIQU') {
  const pool = runtime.market.find(
    (p) => p.identity.protocol === 'meteora' && p.base.symbol === base && p.quote.symbol === 'SOL',
  );
  if (!pool) throw new Error(`Expected the simulated ${base} / SOL pool`);
  const detail = runtime.request(poolPath(pool.identity)).body;
  await page.clock.install({ time: new Date(BUILD_EPOCH * 1000) });
  await page.addInitScript((detail) => {
    Object.assign(window, { detail });
    const read = window.fetch;
    window.fetch = (url, init) => read(url, String(url).includes('-quote?') ? { ...init, signal: null } : init);
  }, detail);
  await page.route('**/v1/**', (route) => answer(route));
  await page.route('**/panels.js', (route) => route.fulfill({ contentType: 'text/javascript', body: script }));
  await page.route('**/panels', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<main></main><output></output><script type="module" src="/panels.js"></script>',
    }),
  );
  await page.goto(`/panels#${tab}`);
  const input = page.getByRole('textbox', { name: 'Amount of SOL to pay', exact: true });
  const terms = page.getByRole('region', { name: tab, exact: true });
  const action = page.locator('footer').getByRole('button');
  const review = page.locator('output');
  await input.fill('0.2');
  await expect(terms).toContainText('Least received');
  if (base === 'RIQU') await expect(terms).toContainText(tab === 'Deposit' ? '$36.84' : '0.1465 RIQU');
  await expect(action).toBeEnabled();
  return { input, terms, action, review };
}

for (const tab of ['Deposit', 'Swap'] as const) {
  test(`${tab} checks the input again when a reply arrives during the typing pause`, async ({ page }) => {
    const { input, terms, action, review } = await open(page, tab, 'OXQU');
    const old = await hold(page, () => action.click());
    await page.clock.pauseAt(new Date((BUILD_EPOCH + 10) * 1000));
    await input.fill('1.2');
    await answer(old);
    await expect(action).toHaveAccessibleName('Finding the best route');
    await expect(action).toBeDisabled();
    await expect(terms).toHaveCount(0);
    await expect(review).toBeEmpty();
    await page.clock.resume();
    await expect(terms).toBeVisible();
    await expect(action).toBeEnabled();
    await action.click();
    await expect(review).toHaveText('1.2000 SOL');
    await expect(input).toHaveValue('1.2');
  });

  test(`${tab} shows terms only for the edited amount, even when replies arrive out of order`, async ({ page }) => {
    const { input, terms, action, review } = await open(page, tab);
    const old = await hold(page, () => action.click());
    const pending = hold(page, () => input.fill('1.2'));
    await expect(input).toHaveValue('1.2');
    await expect(terms).toHaveCount(0);
    if (tab === 'Swap') await expect(page.getByText('0.1480', { exact: true })).toHaveCount(0);
    await expect(action).toBeDisabled();
    const expected = tab === 'Deposit' ? '$221.04' : '0.7969 RIQU';
    await answer(await pending);
    await expect(terms).toContainText(expected);
    await answer(old);
    const late = await old.request().response();
    expect(late).not.toBeNull();
    await late?.finished();
    await expect(action).toHaveAccessibleName('Over your limits');
    await expect(action).toBeDisabled();
    await expect(terms).toContainText(expected);
    await expect(review).toBeEmpty();
    await expect(input).toHaveValue('1.2');
    const changed = await hold(page, () => input.fill('0.25'));
    await expect(terms).toHaveCount(0);
    await expect(action).toBeDisabled();
    await answer(changed);
    await expect(action).toBeEnabled();
    await action.click();
    await expect(review).toHaveText('0.2500 SOL');
    await expect(input).toHaveValue('0.25');
  });

  test(`${tab} requires a fresh, successful read before review`, async ({ page }) => {
    const { input, terms, action, review } = await open(page, tab);
    const failed = await hold(page, () => action.click());
    await failed.fulfill({
      status: 409,
      json: { type: 'about:blank', title: 'Quote declined', status: 409, code: 'declined' },
    });
    await expect(page.getByRole('alert')).toContainText('Quote declined');
    await expect(terms).toHaveCount(0);
    await expect(action).toBeDisabled();
    await expect(review).toBeEmpty();
    await expect(input).toHaveValue('0.2');
    await input.fill('0.25');
    await expect(terms).toBeVisible();
    const expired = await hold(page, () => action.click());
    await answer(expired, BUILD_EPOCH - 30);
    await expect(action).toHaveAccessibleName('Refresh the quote');
    await expect(review).toBeEmpty();
    await action.click();
    await expect(action).toHaveAccessibleName(tab === 'Deposit' ? 'Add $46' : 'Swap');
    await action.click();
    await expect(review).toHaveText('0.2500 SOL');
  });
}
