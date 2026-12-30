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
        import { useQueryClient } from '@tanstack/react-query';
        import { queryKeys } from '@/api';
        import { TooltipProvider } from '@/components/ui/tooltip';
        import { QueryProvider } from '@/providers/query';
        import { applyPreferences, PreferencesProvider } from '@/providers/preferences';
        import { poolKeyOf } from '@/features/pool/model/listed';
        import { TradePanel } from '@/features/pool/components/trade-panel';
        import { SwapPanel } from '@/features/pool/components/swap-panel';
        function Panel() {
          const [range, onRange] = useState(null);
          const [, setSignedOut] = useState(false);
          const client = useQueryClient();
          const { detail } = window;
          const wallets = queryKeys.wallets('simulated');
          window.changeWallet = () => client.setQueryData(wallets, list => ({
            ...list, wallets: list.wallets.map(wallet => wallet.family === 'solana' ? {...wallet, id: wallet.id + '2'} : wallet),
          }));
          window.signOut = () => { window.signedOut = true; setSignedOut(true); };
          window.reloadWallets = () => void client.resetQueries({queryKey: wallets});
          window.changeLimit = () => applyPreferences({priceImpactPercent: '0.1'});
          window.tick = () => client.setQueryData(queryKeys.poolLive(poolKeyOf(detail.pool.identity)), {
            price: {...detail.poolPrice, value: '1.36269'}, asOf: detail.asOf + 1,
          });
          const props = {
            identity: detail.pool.identity,
            detail,
            onReview: spec => {
              const output = document.querySelector('output');
              output.textContent = spec.rows({})[0].value;
              output.dataset.request = JSON.stringify(spec.operation({}));
            },
          };
          return location.hash === '#Swap'
            ? <SwapPanel {...props} />
            : <TradePanel {...props} range={range} onRange={onRange} liquidityRevision={null} zapAmount={null} />;
        }
        createRoot(document.querySelector('main')).render(
          <QueryProvider><PreferencesProvider><TooltipProvider><Panel /></TooltipProvider></PreferencesProvider></QueryProvider>
        );`,
      loader: 'tsx',
      resolveDir: process.cwd(),
    },
    alias: {
      '@/providers/auth': `data:text/javascript,export const useAuth = () => ({status: window.signedOut ? 'signed-out' : 'signed-in'}); export const useAccountId = () => 'simulated';`,
      '@/features/actions/components/action-dialog': `data:text/javascript,export const ActionDialog = () => null; export const useSendSpec = () => () => document.querySelector('output').textContent = 'Direct action';`,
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

async function open(page: Page, tab: 'Deposit' | 'Swap', base = 'RIQU', confirmTransactions = true) {
  const pool = runtime.market.find(
    (p) => p.identity.protocol === 'meteora' && p.base.symbol === base && p.quote.symbol === 'SOL',
  );
  if (!pool) throw new Error(`Expected the simulated ${base} / SOL pool`);
  const detail = runtime.request(poolPath(pool.identity)).body;
  await page.clock.install({ time: new Date(BUILD_EPOCH * 1000) });
  await page.addInitScript(
    ({ detail, confirmTransactions }) => {
      Object.assign(window, { detail });
      localStorage.setItem('invictus:preferences', JSON.stringify({ confirmTransactions }));
      const read = window.fetch;
      window.fetch = (url, init) => read(url, String(url).includes('-quote?') ? { ...init, signal: null } : init);
    },
    { detail, confirmTransactions },
  );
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

test('Swap carries the receive units across a turn during a periodic read', async ({ page }) => {
  const { action, terms } = await open(page, 'Swap');
  const refresh = await hold(page, () => page.clock.fastForward(15_500));
  await expect(action).toBeDisabled();
  const turn = page.getByRole('button', { name: 'Pay with RIQU instead', exact: true });
  const pending = hold(page, () => turn.click());
  const amount = page.getByRole('textbox', { name: 'Amount of RIQU to pay', exact: true });
  await expect(amount).toHaveValue('0.147986972');
  const reversed = await pending;
  expect(new URL(reversed.request().url()).searchParams.get('amount')).toBe('147986972');
  await answer(refresh, BUILD_EPOCH + 16);
  await expect(terms).toHaveCount(0);
  await expect(action).toBeDisabled();
  await expect(amount).toHaveValue('0.147986972');
  await answer(reversed, BUILD_EPOCH + 16);
  await expect(terms).toContainText('SOL');
});

for (const confirm of [true, false]) {
  test(`Deposit reviews the exact quoted split and range across a price tick (review: ${confirm})`, async ({
    page,
  }) => {
    const { action, review, input } = await open(page, 'Deposit', 'RIQU', confirm);
    const range = page.getByRole('slider', { name: 'Move the range' });
    const original = await range.getAttribute('aria-valuetext');
    const final = await hold(page, () => action.click());
    const asked = new URL(final.request().url()).searchParams;
    await page.evaluate('window.tick()');
    await expect(range).not.toHaveAttribute('aria-valuetext', original ?? '');
    await answer(final);
    await expect(review).toHaveText('0.2000 SOL');
    expect(JSON.parse((await review.getAttribute('data-request')) ?? 'null')).toMatchObject({
      amountBase: asked.get('amountBase'),
      amountQuote: asked.get('amountQuote'),
      range: { low: asked.get('low'), high: asked.get('high') },
      weights: asked.get('weights'),
      strategy: asked.get('strategy'),
    });
    await expect(input).toHaveValue('0.2');
  });

  for (const tab of ['Deposit', 'Swap'] as const) {
    test(`${tab} respects a tighter impact limit during the final read (review: ${confirm})`, async ({ page }) => {
      const { action, review, input } = await open(page, tab, 'RIQU', confirm);
      const final = await hold(page, () => action.click());
      await page.evaluate('window.changeLimit()');
      await answer(final);
      await expect(action).toHaveAccessibleName('Over your limits');
      await expect(action).toBeDisabled();
      await expect(review).toBeEmpty();
      await expect(input).toHaveValue('0.2');
    });

    for (const [change, run] of [
      ['wallet change', 'window.changeWallet()'],
      ['sign-out', 'window.signOut()'],
    ] as const) {
      test(`${tab} drops the press on a ${change} during the final read (review: ${confirm})`, async ({ page }) => {
        const { action, review } = await open(page, tab, 'RIQU', confirm);
        const final = await hold(page, () => action.click());
        await page.evaluate(run);
        await answer(final);
        await expect(action).toHaveAccessibleName(
          change === 'sign-out' ? 'Sign in' : tab === 'Deposit' ? 'Add $37' : 'Swap',
        );
        await expect(action).toBeEnabled();
        await expect(review).toBeEmpty();
        await expect(page.getByRole('textbox').first()).toHaveValue('0.2');
      });
    }

    test(`${tab} says why it is unavailable without a wallet (review: ${confirm})`, async ({ page }) => {
      const { action, review, terms } = await open(page, tab, 'RIQU', confirm);
      await page.route('**/v1/me/wallets*', (route) =>
        route.fulfill({
          status: 503,
          json: { type: 'about:blank', title: 'Unavailable', status: 503, code: 'unavailable' },
        }),
      );
      await page.evaluate('window.reloadWallets()');
      if (tab === 'Deposit') await page.getByRole('textbox').first().fill('30');
      await expect(terms).toBeVisible();
      await expect(page.locator('footer').getByRole('alert')).toHaveText(
        tab === 'Deposit' ? 'There is no wallet of this chain to deposit from' : 'Your wallets could not be read',
        { timeout: 15_000 },
      );
      if (tab === 'Deposit') await expect(action).toBeDisabled();
      else await expect(action).toHaveAccessibleName('Try again');
      await expect(review).toBeEmpty();
    });
  }
}

for (const tab of ['Deposit', 'Swap'] as const) {
  test(`${tab} waits for the wallets before it can be pressed`, async ({ page }) => {
    const { action, terms } = await open(page, tab);
    const wallets = Promise.withResolvers<Route>();
    await page.route('**/v1/me/wallets*', (route) => wallets.resolve(route), { times: 1 });
    await page.evaluate('window.reloadWallets()');
    const held = await wallets.promise;
    if (tab === 'Deposit') await page.getByRole('textbox').first().fill('30');
    await expect(terms).toBeVisible();
    await expect(action).toHaveAccessibleName('Reading your session');
    await expect(action).toHaveAttribute('aria-disabled', 'true');
    await expect(page.locator('footer').getByRole('alert')).toHaveCount(0);
    await answer(held);
    await expect(action).toHaveAttribute('aria-busy', 'false');
  });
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
