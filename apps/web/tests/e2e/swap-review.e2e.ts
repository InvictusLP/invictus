import { expect, type Page, type Route, test } from '@playwright/test';
import { build } from 'esbuild';
import { BUILD_EPOCH } from '../../mocks/config';
import { createMockRuntime } from '../../mocks/runtime';
import { poolPath } from '../../src/features/pool/model/listed';

// The real panels and the real send, with "Review before sending" off: what is posted is counted, and refused.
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
        import { PreferencesProvider } from '@/providers/preferences';
        import { TradePanel } from '@/features/pool/components/trade-panel';
        import { SwapPanel } from '@/features/pool/components/swap-panel';
        window.reviews = 0;
        function Panel() {
          const [range, onRange] = useState(null);
          const client = useQueryClient();
          const wallets = queryKeys.wallets('simulated');
          window.changeWallet = () => client.setQueryData(wallets, list => ({
            ...list, wallets: list.wallets.map(wallet => wallet.family === 'solana' ? {...wallet, id: wallet.id + '2'} : wallet),
          }));
          window.reloadWallets = () => void client.resetQueries({queryKey: wallets});
          window.refetchWallets = () => void client.refetchQueries({queryKey: wallets});
          const { detail } = window;
          const props = { identity: detail.pool.identity, detail, onReview: () => { window.reviews += 1; } };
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
      '@/providers/auth': `data:text/javascript,export const useAuth = () => ({status: 'signed-in'}); export const useAccountId = () => 'simulated';`,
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

// biome-ignore lint/suspicious/noExplicitAny: the tests bend an answer in ways its type does not allow.
type Change = (body: any) => void;

async function open(page: Page, tab: 'Deposit' | 'Swap', shown: Change = () => {}) {
  const pool = runtime.market.find(
    (p) => p.identity.protocol === 'meteora' && p.base.symbol === 'RIQU' && p.quote.symbol === 'SOL',
  );
  if (!pool) throw new Error('Expected the simulated RIQU / SOL pool');
  const detail = runtime.request(poolPath(pool.identity)).body;
  const posts: unknown[] = [];
  let change = shown;
  let held: ((route: Route) => void) | null = null;
  const answer = (route: Route) => {
    const { pathname, search } = new URL(route.request().url());
    const { status, body } = runtime.request(pathname + search, {}, BUILD_EPOCH);
    const json = structuredClone(body);
    if (quotePath.test(route.request().url())) change(json);
    return route.fulfill({ status, json });
  };
  await page.clock.install({ time: new Date(BUILD_EPOCH * 1000) });
  await page.addInitScript((detail) => {
    Object.assign(window, { detail });
    localStorage.setItem('invictus:preferences', JSON.stringify({ confirmTransactions: false, maxGasUsd: 'off' }));
  }, detail);
  await page.route('**/v1/**', (route) => {
    if (route.request().method() !== 'GET') {
      posts.push(route.request().postDataJSON());
      return route.fulfill({ status: 503, json: {} });
    }
    if (held && quotePath.test(route.request().url())) return held(route);
    return answer(route);
  });
  await page.route('**/panels.js', (route) => route.fulfill({ contentType: 'text/javascript', body: script }));
  await page.route('**/panels', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<main></main><script type="module" src="/panels.js"></script>' }),
  );
  await page.goto(`/panels#${tab}`);
  await page.getByRole('textbox', { name: 'Amount of SOL to pay', exact: true }).fill('0.2');
  const action = page.locator('footer').getByRole('button');
  await expect(action).toHaveText(tab === 'Swap' ? 'Swap' : 'Add $37');
  await expect(action).toBeEnabled();
  return {
    action,
    posts,
    reviews: () => page.evaluate<number>('window.reviews'),
    /** Presses the button and holds the last quote, changed as asked, until the returned call. */
    press: async (last: Change) => {
      const asked = Promise.withResolvers<Route>();
      held = asked.resolve;
      await action.click();
      const route = await asked.promise;
      held = null;
      change = last;
      return () => answer(route);
    },
  };
}

const more: Change = (quote) => {
  quote.receives.units = String(BigInt(quote.receives.units) + 100n);
  quote.minimum = String(BigInt(quote.minimum) + 100n);
};
const less: Change = (quote) => {
  quote.minimum = String(BigInt(quote.minimum) - 1n);
};
const mixed: Change = (quote) => {
  more(quote);
  quote.fees.networkUsd.value = '9';
};
const warned: Change = (quote) => {
  quote.warnings.push('Check the amount');
};
const noFee: Change = (quote) => {
  quote.fees.networkUsd = { status: 'unavailable', reason: 'not read' };
};
const added: Change = (quote) => {
  quote.fees.taxUsd = '1';
};
const missingOffer: Change = (quote) => {
  quote.route.compared[0].receives = null;
};
const same: Change = () => {};

const swaps: [string, Change, Change, boolean][] = [
  ['the same', same, same, true],
  ['better', same, more, true],
  ['no longer warned about', warned, same, true],
  ['worse', same, less, false],
  ['better and worse', same, mixed, false],
  ['newly warned about', same, warned, false],
  ['missing a figure', same, noFee, false],
  ['missing the same figure as before', noFee, noFee, false],
  ['given a new field', same, added, false],
  ['given the same unknown field as before', added, added, false],
  ['missing a route amount', same, missingOffer, false],
  ['still missing a route amount', missingOffer, missingOffer, false],
];
for (const [name, shown, last, sent] of swaps)
  test(`Swap with review off ${sent ? 'is sent' : 'opens review'} when the last quote is ${name}`, async ({ page }) => {
    const { press, posts, reviews, action } = await open(page, 'Swap', shown);
    await (await press(last))();
    await expect.poll(async () => [posts.length, await reviews()]).toEqual(sent ? [1, 0] : [0, 1]);
    await expect(action).toBeEnabled();
    expect([posts.length, await reviews()]).toEqual(sent ? [1, 0] : [0, 1]);
    if (sent) expect(posts[0]).toMatchObject({ kind: 'swap', amount: '200000000' });
  });

test('Swap with a field missing from the last quote neither sends nor opens review', async ({ page }) => {
  const { press, posts, reviews, action } = await open(page, 'Swap');
  const release = await press((quote) => {
    delete quote.minimum;
  });
  await release();
  await expect(action).toHaveText('No quote');
  await expect(action).toBeDisabled();
  expect([posts.length, await reviews()]).toEqual([0, 0]);
});

test('Swap with review off drops a better quote when the wallet changed', async ({ page }) => {
  const { press, posts, reviews, action } = await open(page, 'Swap');
  const release = await press(more);
  await page.evaluate('window.changeWallet()');
  await release();
  await expect(action).toHaveText('Swap');
  await expect(action).toBeEnabled();
  expect([posts.length, await reviews()]).toEqual([0, 0]);
});

const betterDeposit: Change = (quote) => {
  quote.minimum.base = String(BigInt(quote.minimum.base) + 1n);
};
for (const [name, last, sent] of [
  ['the same', same, true],
  ['better', betterDeposit, false],
] as const)
  test(`Deposit with review off ${sent ? 'is sent' : 'opens review'} when the last quote is ${name}`, async ({
    page,
  }) => {
    const { press, posts, reviews, action } = await open(page, 'Deposit');
    await (await press(last))();
    await expect.poll(async () => [posts.length, await reviews()]).toEqual(sent ? [1, 0] : [0, 1]);
    await expect(action).toBeEnabled();
    expect([posts.length, await reviews()]).toEqual(sent ? [1, 0] : [0, 1]);
  });

for (const read of ['reloadWallets', 'refetchWallets'])
  test(`Swap reads the wallets again when they could not be read (${read})`, async ({ page }) => {
    const { action, posts, reviews } = await open(page, 'Swap');
    let down = true;
    await page.route('**/v1/me/wallets*', (route) =>
      down
        ? route.fulfill({
            status: 503,
            json: { type: 'about:blank', title: 'Unavailable', status: 503, code: 'unavailable' },
          })
        : route.fallback(),
    );
    await page.evaluate(`window.${read}()`);
    await expect(action).toHaveText('Try again', { timeout: 15_000 });
    await expect(page.locator('footer').getByRole('alert')).toHaveText('Your wallets could not be read');
    down = false;
    const asked = page.waitForRequest('**/v1/me/wallets*');
    await action.click();
    await asked;
    await expect(action).toHaveText('Swap');
    await expect(action).toBeEnabled();
    expect([posts.length, await reviews()]).toEqual([0, 0]);
  });
