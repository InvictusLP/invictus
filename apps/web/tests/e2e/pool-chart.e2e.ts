import {
  CANDLE_INTERVAL_SECONDS,
  type Candle,
  type CandleInterval,
  candlePageSchema,
  liveServerMessageSchema,
  poolDetailSchema,
  poolPathSchema,
} from '@invictus/schemas';
import { expect, type Page, test, type WebSocketRoute } from '@playwright/test';
import { BUILD_EPOCH } from '../../mocks/config';
import { createMockRuntime } from '../../mocks/runtime';
import { poolPath, poolTopic } from '../../src/features/pool/model/listed';
import { poolRoute } from '../../src/lib/routes';

// Simulated answers in the shape of one real pool whose swaps are stored but whose chart has no covered bucket.
const AT = 1798630893;
const NOW = AT + 52;
const PRICE = '1584.836893996316677021';
const identity = poolPathSchema.parse([
  'robinhood',
  'uniswap',
  'v3',
  'uniswap-v3',
  '0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca',
]);
const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const listed = runtime.market.find((pool) => pool.identity.chain === 'robinhood' && pool.quote.symbol === 'USDG');
if (!listed) throw new Error('Expected a simulated Robinhood pool');
const seed = poolDetailSchema.parse(runtime.request(poolPath(listed.identity)).body);
const none = (reason: string) => ({ status: 'unavailable', reason });
const poolPrice = { status: 'exact', value: '1584.935330188806971974', observedAt: AT };
const detail = poolDetailSchema.parse({
  ...seed,
  pool: {
    ...seed.pool,
    identity,
    base: { ...seed.pool.base, symbol: 'WETH', decimals: 18 },
    quote: { ...seed.pool.quote, symbol: 'USDG', decimals: 6 },
    priceUsd: none('no USD price'),
  },
  poolPrice,
  quotePriceUsd: none('no USD price'),
  siblings: [],
  asOf: AT,
});
const swap = {
  id: '149750402-8',
  time: AT,
  side: 'sell',
  price: PRICE,
  base: '419360597622195840',
  quote: '664618147',
  valueUsd: none('no USD value stored for this swap'),
  trader: null,
  txHash: '0x6c0a4e909ad80431822fa2f138fc0cdbda2345c4e66e1405f3487e5abf63ede8',
};
const open = (interval: CandleInterval) => NOW - (NOW % CANDLE_INTERVAL_SECONDS[interval]);
const missing = (time: number): Candle => ({ time, kind: 'missing', coverage: 'missing', reason: 'no-data' });
const quiet = (interval: CandleInterval): Candle[] => {
  const time = open(interval);
  const span = CANDLE_INTERVAL_SECONDS[interval];
  return [
    { time: time - 2 * span, kind: 'no_trades', coverage: 'complete' },
    { time: time - span, kind: 'no_trades', coverage: 'complete' },
    missing(time),
  ];
};
const bar = (close = PRICE) => ({
  time: open('15m'),
  kind: 'traded',
  coverage: 'partial',
  basis: 'swap',
  open: '1584',
  high: '1586',
  low: '1583',
  close,
  volumeUsd: none('no USD value stored for this bucket'),
});
const snapshot = (swaps: unknown[], asOf = NOW, revision = 1, candle: unknown = missing(open('15m'))) => ({
  type: 'snapshot',
  topic: poolTopic(identity),
  revision,
  asOf,
  state: {
    price: poolPrice,
    priceUsd: none('no USD price'),
    interval: '15m',
    candle,
    swaps,
    liquidityRevision: 149750402,
  },
});
const send = (ws: WebSocketRoute, message: unknown) => ws.send(JSON.stringify(liveServerMessageSchema.parse(message)));

/** The pool over simulated answers; `candles` gives a page's items, or null for a failed read. */
async function openPool(
  page: Page,
  width: number,
  candles: (interval: CandleInterval) => Candle[] | null,
  swaps: unknown[] = [swap],
  { shown = detail, now = NOW, socket = true, candle = missing(open('15m')) as unknown, clock = now } = {},
) {
  const sockets: WebSocketRoute[] = [];
  const state = { swaps, sockets, online: socket, now, shown: shown as typeof detail | null, reads: 0, candle };
  await page.setViewportSize({ width, height: width < 1024 ? 840 : 920 });
  await page.clock.install({ time: clock * 1000 });
  await page.route('**/v1/**', (route) => {
    const { pathname, search, searchParams } = new URL(route.request().url());
    if (pathname === poolPath(identity)) {
      state.reads += 1;
      return state.shown ? route.fulfill({ json: state.shown }) : route.abort();
    }
    if (pathname === `${poolPath(identity)}/candles`) {
      const interval = searchParams.get('interval') as CandleInterval;
      const items = candles(interval);
      if (!items)
        return route.fulfill({
          status: 503,
          contentType: 'application/problem+json',
          json: { type: 'about:blank', title: 'Unavailable', status: 503, code: 'unavailable' },
        });
      const subject = { base: 'WETH', quote: 'USDG' };
      const body = { interval, subject, unit: 'quote', usdCoverage: null, items, older: null, asOf: NOW };
      return route.fulfill({ json: candlePageSchema.parse(body) });
    }
    const { status, body } = runtime.request(pathname + search);
    return route.fulfill({ status, json: body });
  });
  await page.routeWebSocket('**/v1/live', (ws) => {
    sockets.push(ws);
    if (!state.online) return void ws.close();
    ws.onMessage((frame) => {
      const { type } = JSON.parse(String(frame));
      if (type !== 'unsubscribe') send(ws, snapshot(state.swaps, state.now, sockets.length, state.candle));
    });
    send(ws, { type: 'hello' });
  });
  await page.goto(poolRoute(identity));
  await expect(page.locator('main header').first().getByRole('status')).toHaveText(
    socket ? 'Connected' : /Offline|Connecting/,
  );
  return state;
}
const lastTrade = (page: Page) => page.getByRole('button', { name: /^Last trade/ });

for (const width of [375, 1024, 1280]) {
  test(`simulated uncovered pool at ${width}px shows its last trade, not an empty market`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openPool(page, width, () => []);
    const trade = lastTrade(page);
    await expect(page.getByText('History unavailable')).toBeInViewport({ ratio: 1 });
    const name = await page.locator('.vela-sl-symbol').boundingBox();
    const message = await page.getByText('History unavailable').boundingBox();
    if (!name || !message) throw new Error('Expected the chart and its message');
    expect(message.y).toBeGreaterThanOrEqual(name.y + name.height);
    await expect(page.getByText(/^No trades/)).toHaveCount(0);
    await expect(trade).toBeInViewport({ ratio: 1 });
    await expect(trade).toContainText(/Last trade · 5[2-6]s ago/);
    await expect(trade).toContainText('Sell 1,584.84 USDG/WETH');
    await expect(page.locator('main header').first().getByText('Live', { exact: true })).toHaveCount(0);

    const exact = trade.getByText(`Sell ${PRICE} USDG/WETH`);
    await expect(exact).toBeHidden();
    await page.keyboard.press('Tab');
    await trade.focus();
    for (const text of [
      `Sell ${PRICE} USDG/WETH`,
      '0.41936059762219584 WETH → 664.618147 USDG',
      '2026-12-30 11:41:33 UTC',
      '0x6c0a…ede8',
    ])
      await expect(trade.getByText(text)).toBeInViewport({ ratio: 1 });
    await expect(trade).toHaveAccessibleName(new RegExp(`${PRICE} USDG/WETH.*2026-12-30 11:41:33 UTC`));
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);
  });
}

test('simulated reconnection keeps the age of the trade, and a rollback replaces it', async ({ page }) => {
  const state = await openPool(page, 1280, () => []);
  const trade = lastTrade(page);
  await expect(trade).toContainText(/5[2-6]s ago/);
  await page.clock.fastForward(120_000);
  await expect(trade).toContainText('2m ago');
  state.now = NOW + 120;
  await state.sockets.at(-1)?.close();
  await page.clock.runFor(2_000);
  await expect.poll(() => state.sockets.length).toBe(2);
  await expect(page.locator('main header').first().getByRole('status')).toHaveText('Connected');
  await expect(trade).toContainText('2m ago');
  const socket = state.sockets.at(-1);
  if (!socket) throw new Error('Expected a socket');
  send(socket, {
    type: 'delta',
    topic: poolTopic(identity),
    revision: 3,
    asOf: state.now,
    swaps: [{ ...swap, id: 'late', time: AT - 60, price: '1' }],
  });
  send(socket, { ...snapshot([{ ...swap, id: 'other', price: '2' }], state.now, 9), topic: `${poolTopic(identity)}0` });
  await page.clock.runFor(100);
  await expect(trade).toContainText('1,584.84 USDG/WETH');
  send(socket, snapshot([{ ...swap, id: 'fork', side: 'buy', time: AT - 60, price: '1583.5' }], state.now, 4));
  await expect(trade).toContainText('Buy 1,583.50 USDG/WETH');
  await expect(trade).toContainText('3m ago');
  send(socket, snapshot([], state.now, 5));
  await expect(trade).toHaveCount(0);
  await expect(page.getByText('History unavailable')).toBeVisible();
});

test('simulated covered quiet range names the range it covers', async ({ page }) => {
  await openPool(page, 1280, quiet, []);
  await expect(page.getByText(/^No trades/)).toBeVisible();
  await expect(page.getByText('2026-12-30 11:00 UTC – 2026-12-30 11:30 UTC')).toBeVisible();
  await expect(lastTrade(page)).toHaveCount(0);
});

test('simulated trade inside a range said to be quiet withdraws the claim', async ({ page }) => {
  await openPool(page, 1280, quiet, [{ ...swap, time: open('15m') - 60 }]);
  await expect(page.getByText('History unavailable')).toBeVisible();
  await expect(page.getByText(/^No trades/)).toHaveCount(0);
  await expect(lastTrade(page)).toBeVisible();
});

for (const width of [375, 1280]) {
  test(`simulated failed chart at ${width}px keeps the last trade and its retry`, async ({ page }) => {
    let failed = true;
    await openPool(page, width, () => (failed ? null : []));
    await page.clock.runFor(5_000);
    const retry = page.getByRole('button', { name: 'Try again' });
    await expect(retry).toBeInViewport({ ratio: 1 });
    await expect(lastTrade(page)).toBeInViewport({ ratio: 1 });
    failed = false;
    await retry.click();
    await expect(page.getByText('History unavailable')).toBeVisible();
  });
}

test('simulated first bar replaces the readout, not the word on its history, and keeps what was typed', async ({
  page,
}) => {
  const state = await openPool(page, 1280, () => []);
  const amount = page.getByRole('region', { name: 'Trade' }).getByRole('textbox').first();
  await amount.fill('12.5');
  const trade = lastTrade(page);
  await expect(trade).toBeVisible();
  const socket = state.sockets.at(-1);
  if (!socket) throw new Error('Expected a socket');
  send(socket, { type: 'delta', topic: poolTopic(identity), revision: 2, asOf: NOW + 1, candle: bar() });
  await expect(trade).toHaveCount(0);
  await expect(page.getByText('History unavailable')).toBeInViewport({ ratio: 1 });
  await expect(amount).toHaveValue('12.5');
});

test('simulated chart lets the timeframe change while it has no bar', async ({ page }) => {
  await openPool(page, 1280, (interval) => (interval === '1h' ? quiet('1h') : []), []);
  await expect(page.getByText('History unavailable')).toBeVisible();
  await page.getByRole('region', { name: 'Chart' }).getByText('15m', { exact: true }).first().click();
  await page.getByText('1h', { exact: true }).last().click();
  await expect(page.getByText(/^No trades/)).toBeVisible();
  await expect(page.getByText('2026-12-30 09:00 UTC – 2026-12-30 11:00 UTC')).toBeVisible();
});

for (const width of [375, 1280]) {
  test(`simulated 2.5-hour-old reserves at ${width}px keep their age with no socket and after it returns`, async ({
    page,
  }) => {
    const old = (value: string) => ({ status: 'stale', value, observedAt: AT });
    const shown = poolDetailSchema.parse({
      ...detail,
      poolPrice: { ...poolPrice, status: 'stale' },
      quotePriceUsd: none('No USDG observation'),
      reserves: { base: old('4476964228942900559618'), quote: old('1176644878738') },
    });
    const state = await openPool(page, width, () => [], [swap], { shown, now: AT + 9000, socket: false });
    if (width < 1024) await page.getByRole('tab', { name: 'Overview' }).click();
    const reserves = page.getByRole('region', { name: 'Reserves' });
    const rows = reserves.locator('summary');
    await expect(rows.nth(0)).toContainText('4.48K2h ago');
    await expect(rows.nth(1)).toContainText('1.18M2h ago');
    state.online = true;
    await page.clock.runFor(20_000);
    await expect(page.locator('main header').first().getByRole('status')).toHaveText('Connected');
    await expect(rows.nth(0)).toContainText('2h ago');
    await page.clock.fastForward(1_800_000);
    await expect(rows.nth(0)).toContainText('3h ago');
    await expect(rows.nth(1)).toContainText('3h ago');
    for (const row of [rows.nth(0), rows.nth(1)]) await row.press('Enter');
    for (const text of ['4476.964228942900559618 WETH', '1176644.878738 USDG', 'no USD price', 'No USDG observation'])
      await expect(reserves.getByText(text)).toBeVisible();
    await expect(reserves.getByText('Stale · 2026-12-30 11:41 UTC')).toHaveCount(2);
  });
}

for (const first of ['the snapshot', 'a delta']) {
  test(`simulated bar in ${first} keeps the retry of a failed history`, async ({ page }) => {
    const state = await openPool(page, 1280, () => null, [swap], first === 'a delta' ? {} : { candle: bar() });
    await page.clock.runFor(5_000);
    const retry = page.getByRole('button', { name: 'Try again' });
    await expect(retry).toBeVisible();
    const socket = state.sockets.at(-1);
    if (!socket) throw new Error('Expected a socket');
    send(socket, { type: 'delta', topic: poolTopic(identity), revision: 2, asOf: NOW + 1, candle: bar('1585') });
    await page.clock.runFor(1_000);
    await expect(retry).toBeInViewport({ ratio: 1 });
    await expect(lastTrade(page)).toBeInViewport({ ratio: 1 });
  });
}

test('simulated bar on a covered quiet range ends the claim', async ({ page }) => {
  const state = await openPool(page, 1280, quiet, []);
  await expect(page.getByText(/^No trades/)).toBeVisible();
  const socket = state.sockets.at(-1);
  if (!socket) throw new Error('Expected a socket');
  send(socket, { type: 'delta', topic: poolTopic(identity), revision: 2, asOf: NOW + 1, candle: bar() });
  await expect(page.getByText(/^No trades/)).toHaveCount(0);
  await expect(page.getByText('History unavailable')).toHaveCount(0);
});

test('simulated rollback of the only trade takes its bar off the chart', async ({ page }) => {
  let reads = 0;
  const state = await openPool(
    page,
    1280,
    () => {
      reads += 1;
      return quiet('15m');
    },
    [],
  );
  await expect(page.getByText(/^No trades/)).toBeVisible();
  const chart = page.getByRole('region', { name: 'Chart' });
  const close = chart.getByText(/1,?700/).first();
  const socket = state.sockets.at(-1);
  if (!socket) throw new Error('Expected a socket');
  const traded = { ...bar('1700'), high: '1700' };
  send(socket, { type: 'delta', topic: poolTopic(identity), revision: 2, asOf: NOW + 1, candle: traded });
  await expect(close).toBeVisible();
  const before = reads;
  send(socket, snapshot([], NOW + 2, 3));
  await expect(page.getByText(/^No trades/)).toBeVisible();
  await expect(close).toBeHidden();
  await page.clock.runFor(10_000);
  expect(reads).toBe(before + 1);
});

const fresh = (asOf: number) => {
  const now = (value: string) => ({ status: 'exact', value, observedAt: asOf });
  return poolDetailSchema.parse({
    ...detail,
    asOf,
    poolPrice: now('1600'),
    quotePriceUsd: now('1'),
    pool: { ...detail.pool, priceUsd: now('1600') },
    reserves: { base: now('9999000000000000000000'), quote: now('9999000000') },
  });
};
const setHidden = (page: Page, hidden: boolean) =>
  page.evaluate((value) => {
    Object.defineProperty(document, 'hidden', { value, configurable: true });
    Object.defineProperty(document, 'visibilityState', { value: value ? 'hidden' : 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
  }, hidden);

for (const gap of ['a hidden tab', 'a lost connection']) {
  test(`simulated reserves after ${gap} are read again, and keep their age until a read succeeds`, async ({ page }) => {
    const shown = fresh(AT);
    const state = await openPool(page, 1280, () => [], [swap], { shown });
    const row = page.getByRole('region', { name: 'Reserves' }).locator('summary').nth(1);
    const status = page.locator('main header').first().getByRole('status');
    const leave = async () => {
      if (gap === 'a hidden tab') return setHidden(page, true);
      state.online = false;
      state.shown = null;
      await state.sockets.at(-1)?.close();
      await expect(status).toHaveText('Offline');
    };
    const back = async (answer: typeof detail | null) => {
      state.shown = answer;
      state.online = true;
      if (gap === 'a hidden tab') await setHidden(page, false);
      else await page.getByRole('button', { name: 'Reconnect' }).click();
      await page.clock.runFor(5_000);
      await expect(status).toHaveText('Connected');
    };
    await expect(row).toContainText('10K');
    await expect(row).toContainText(/5\ds ago/);

    await leave();
    await page.clock.fastForward(300_000);
    state.now = NOW + 300;
    let reads = state.reads;
    await back(null);
    await expect(row).toContainText('5m ago');
    const tried = state.reads - reads;
    expect(tried).toBeLessThanOrEqual(3);
    await page.clock.runFor(120_000);
    expect(state.reads - reads).toBe(tried);
    await expect(row).toContainText('7m ago');

    await leave();
    await page.clock.fastForward(300_000);
    state.now = NOW + 730;
    reads = state.reads;
    await back(fresh(state.now));
    await expect(row).toContainText(/\D\ds ago/);
    expect(state.reads - reads).toBeGreaterThan(0);
  });
}

for (const width of [375, 1024, 1280]) {
  test(`simulated failed chart at ${width}px fits the exact trade on focus`, async ({ page }) => {
    await openPool(page, width, () => null);
    await page.clock.runFor(5_000);
    const trade = lastTrade(page);
    await page.keyboard.press('Tab');
    await trade.focus();
    for (const text of [`Sell ${PRICE} USDG/WETH`, '2026-12-30 11:41:33 UTC', '0x6c0a…ede8'])
      await expect(trade.getByText(text)).toBeInViewport({ ratio: 1 });
  });
}

test('simulated rollback whose read fails keeps the retry', async ({ page }) => {
  const errors: Error[] = [];
  page.on('pageerror', (error) => errors.push(error));
  let failed = false;
  const state = await openPool(page, 1280, (interval) => (failed ? null : quiet(interval)), []);
  await expect(page.getByText(/^No trades/)).toBeVisible();
  const socket = state.sockets.at(-1);
  if (!socket) throw new Error('Expected a socket');
  send(socket, { type: 'delta', topic: poolTopic(identity), revision: 2, asOf: NOW + 1, candle: bar() });
  await expect(page.getByText(/^No trades/)).toHaveCount(0);
  failed = true;
  send(socket, snapshot([], NOW + 2, 3));
  await page.clock.runFor(5_000);
  const retry = page.getByRole('button', { name: 'Try again' });
  await expect(retry).toBeVisible();
  failed = false;
  await retry.click();
  await expect(page.getByText(/^No trades/)).toBeVisible();
  expect(errors).toEqual([]);
});

test('simulated repeated snapshots do not repeat a failing detail read each time', async ({ page }) => {
  const state = await openPool(page, 1280, () => [], [swap], { shown: fresh(AT) });
  state.shown = null;
  await setHidden(page, true);
  await setHidden(page, false);
  const reads = state.reads;
  for (let second = 0; second < 60; second += 1) {
    const socket = state.sockets.at(-1);
    if (!socket) throw new Error('Expected a socket');
    send(socket, snapshot([swap], NOW + second, 10 + second));
    await page.clock.runFor(1_000);
  }
  expect(state.reads - reads).toBeLessThanOrEqual(12);
  const row = page.getByRole('region', { name: 'Reserves' }).locator('summary').nth(1);
  await expect(row).toContainText(/1m ago/);
  state.shown = fresh(NOW + 60);
  await page.clock.runFor(60_000);
  const socket = state.sockets.at(-1);
  if (!socket) throw new Error('Expected a socket');
  send(socket, snapshot([swap], NOW + 121, 90));
  await page.clock.runFor(1_000);
  await expect(row).toContainText('1m ago');
});

for (const [name, skew] of [
  ['fast', 10_800],
  ['slow', -10_800],
] as const) {
  test(`simulated ${name} device clock does not change the age of a reserve once the server has spoken`, async ({
    page,
  }) => {
    await openPool(page, 1280, () => [], [swap], { shown: fresh(AT), clock: NOW + skew });
    const row = page.getByRole('region', { name: 'Reserves' }).locator('summary').nth(1);
    await expect(row).toContainText(/5\ds ago/);
    await expect(lastTrade(page)).toContainText(/5\ds ago/);
    await page.clock.fastForward(840_000);
    await expect(row).toContainText('14m ago');
    await expect(lastTrade(page)).toContainText('14m ago');
  });
}

for (const width of [375, 1280]) {
  test(`simulated pool at ${width}px says nothing of market hours, connected or not`, async ({ page }) => {
    const state = await openPool(page, width, () => []);
    const market = page.locator('.vela-sl-market');
    await expect(page.locator('.vela-sl-symbol')).toBeVisible();
    await expect(market).toBeHidden();
    state.online = false;
    await state.sockets.at(-1)?.close();
    await expect(page.locator('main header').first().getByRole('status')).toHaveText('Offline');
    await expect(market).toBeHidden();
  });

  test(`simulated reserves at ${width}px fit their age and worth in the row`, async ({ page }) => {
    const shown = fresh(NOW);
    const older = { ...shown, quotePriceUsd: { status: 'exact' as const, value: '1', observedAt: NOW - 7200 } };
    await openPool(page, width, () => [], [swap], { shown: older });
    if (width < 1024) await page.getByRole('tab', { name: 'Overview' }).click();
    await page.clock.fastForward(1_700_000);
    const row = page.getByRole('region', { name: 'Reserves' }).locator('summary').nth(1);
    await expect(row).toContainText('10K 28m ago');
    await expect(row).toContainText(/\$10\.0K.*2h ago/);
    expect(await row.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  });
}

test('simulated ages go on after the device clock is set back with no new message', async ({ page }) => {
  await openPool(page, 1280, () => [], [swap], { clock: NOW + 10_800 });
  await expect(lastTrade(page)).toContainText(/5\ds ago/);
  await page.clock.setSystemTime((NOW + 5) * 1000);
  await page.clock.runFor(2_000);
  await page.clock.fastForward(1_800_000);
  await expect(lastTrade(page)).toContainText('30m ago');
});

for (const width of [375, 1280]) {
  test(`simulated range in seconds at ${width}px breaks between its bounds, clear of the chart tools`, async ({
    page,
  }) => {
    const items = Array.from({ length: 6 }, (_, index) => ({
      time: open('5s') - 30 + index * 5,
      kind: 'no_trades' as const,
      coverage: 'complete' as const,
    }));
    await openPool(page, width, () => items, [], { shown: { ...detail, intervals: ['5s'] } });
    const bounds = page.getByText(/^2026-12-30 \d\d:\d\d:\d\d UTC( –)?$/);
    await expect(bounds).toHaveCount(2);
    const tools = await page.getByRole('region', { name: 'Chart' }).getByRole('button').all();
    for (const bound of await bounds.all()) {
      const lines = await bound.evaluate((element) => [...element.getClientRects()].map(({ y }) => Math.round(y)));
      expect(new Set(lines).size).toBe(1);
      const text = await bound.boundingBox();
      for (const tool of tools) {
        const box = await tool.boundingBox();
        if (!box || !text) continue;
        const beside = box.y < text.y + text.height && text.y < box.y + box.height;
        const gap = Math.max(box.x - text.x - text.width, text.x - box.x - box.width);
        if (beside) expect(gap).toBeGreaterThanOrEqual(4);
      }
    }
  });
}
