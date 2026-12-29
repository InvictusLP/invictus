import { setTimeout } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import { base58 } from '@invictus/protocols';
import { CANDLE_INTERVALS, type OperationId, operations, zapQuoteSchema } from '@invictus/schemas';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { STREAMED } from '../../src/routes.ts';
import { defaultSettings } from '../../src/settings.ts';
import { webOrigin } from '../fakes/services.ts';
import { PORTED, PORTED_STREAMS, PORTED_WRITES, RUST_ONLY } from './coverage.ts';
import { CLMM, CPMM, DAMM, DENSE, DLMM, EMPTY, FULL, OTHER, seed, seedRanking, tokenHash, USDC } from './seed.ts';
import {
  type Answer,
  type Ask,
  agreed,
  askRust,
  askTypeScript,
  cookie,
  signIn,
  startRust,
  startTypeScript,
} from './servers.ts';

let database: TestDatabase;
let owner: pg.Pool;
let reader: pg.Pool;
let redis: Redis;
let app: FastifyInstance;
let rust: Awaited<ReturnType<typeof startRust>>;

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = database.pool({ max: 2 });
  await seed(owner);
  reader = database.pool({ max: 4, options: '-c role=api' });
  redis = new Redis(inject('redisUrl'));
  await signIn(owner, redis, SESSIONS, EMPTY);
  await start();
  await same('/v1/me/rewards/leaderboard', 503, as('full'));
  await seedRanking(owner);
});

async function start(): Promise<void> {
  app = await startTypeScript(reader, redis);
  rust = await startRust(database.url);
}

const SESSIONS = {
  [tokenHash('full')]: FULL,
  [tokenHash('empty')]: EMPTY,
  [tokenHash('other')]: OTHER,
  [tokenHash('ended')]: '',
};

const as = (token: string): Ask => ({ headers: cookie(token) });

afterAll(async () => {
  await rust?.stop();
  await app?.close();
  redis?.disconnect();
  await Promise.all([owner?.end(), reader?.end()]);
  await database?.drop();
});

/**
 * Both answers to one request. The two processes read their own clocks, so a second or an epoch can turn between the
 * two reads; a pair that differs is asked again, and a real difference stays. A cached answer keeps its second for as
 * long as it is kept, so nothing is asked at the end of one.
 */
async function both(path: string, ask?: Ask): Promise<[typescript: Answer, rust: Answer]> {
  let pair: [Answer, Answer] | undefined;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const left = 1000 - (Date.now() % 1000);
    if (left < 100) await setTimeout(left);
    pair = await Promise.all([askTypeScript(app, path, ask), askRust(rust.port, path, ask)]);
    if (isDeepStrictEqual(agreed(pair[0]), agreed(pair[1]))) break;
  }
  return pair as [Answer, Answer];
}

/** The names a `Vary` header holds. */
const varies = ({ headers }: Answer): string[] => String(headers.vary ?? '').split(/,\s*/);

async function same(path: string, status: number, ask?: Ask): Promise<Answer> {
  const [typescript, answered] = await both(path, ask);
  expect(agreed(answered), path).toEqual(agreed(typescript));
  expect(varies(answered), path).toContain('Origin');
  if (status < 400) expect(varies(answered), path).toEqual(expect.arrayContaining(varies(typescript)));
  else expect(answered.headers, path).not.toHaveProperty('etag');
  expect(typescript.status, path).toBe(status);
  return answered;
}

const pool = (tail: string, key = `0x${'2'.padStart(40, '0')}`) => `/v1/pools/base/uniswap/v3/base/${key}${tail}`;

/** A constant-product pool by the byte its address repeats. */
const reserve = (tail: string, byte: string) => `/v1/pools/base/uniswap/v2/base/0x${byte.repeat(20)}${tail}`;
const tick = (tail: string, n: number) => pool(tail, `0x${n.toString(16).padStart(40, '0')}`);
const dlmm = (tail: string) => `/v1/pools/solana/meteora/dlmm/solana/${DLMM}${tail}`;

const range = (tail: string, n: number) => tick(`/range-estimate${tail}`, n);
const swap = (tail: string, n = 1) => tick(`/swap-quote${tail}`, n);
const solana = (tail: string, variant: string, key: string) =>
  `/v1/pools/solana/${variant}/solana/${key}/swap-quote${tail}`;
const BAND = 'low=400000000000&high=500000000000';

const PAGED: readonly [query: string, status: number][] = [
  ['', 200],
  ['?cursor=50', 200],
  ['?cursor=9999', 200],
  ['?cursor=x', 400],
  ['?cursor=10000', 400],
  ['?cursor=', 400],
  ['?cursor=1&cursor=2', 400],
];
const paged = (path: string) => PAGED.map(([query, status]) => [`${path}${query}`, status] as [string, number]);
/** The seeded position `i`, which is in the pool `1 + i % 3` of Uniswap v3 on Base. */
const replay = (i: number, pool = 1 + (i % 3)) =>
  `/v1/me/positions/${encodeURIComponent(`base:uniswap:v3:base:0x${pool.toString(16).padStart(40, '0')}:${i * 77}`)}/replay`;
const GROUPED = ['token', 'pair', 'pool', 'position'];
const approvals = (byte: string) => `/v1/me/wallets/evm:0x${byte.repeat(20)}/approvals`;
const check = (kind: string, value: string, status = 200): [string, number] => [
  `/v1/me/handles/check?kind=${kind}&value=${encodeURIComponent(value)}`,
  status,
];

/** What is asked of each ported operation, and the status both must answer with. */
const CASES: Record<(typeof PORTED)[number], readonly [path: string, status: number][]> = {
  getNetworkStatus: [
    ['/v1/network', 200],
    ['/v1/network?ignored=1', 200],
  ],
  listAnnouncements: [['/v1/announcements', 200]],
  getExchangeRates: [['/v1/rates', 200]],
  listTokens: [
    ['/v1/tokens?chain=base', 200],
    ['/v1/tokens?chain=base&limit=2', 200],
    ['/v1/tokens?chain=base&q=usd', 200],
    ['/v1/tokens?chain=base&q=100%25', 200],
    ['/v1/tokens?chain=base&q=%EF%BC%B5%EF%BC%B3%EF%BC%A4', 200],
    ['/v1/tokens?chain=base&q=0xBB', 200],
    ['/v1/tokens?chain=base&q=+usdc+', 200],
    ['/v1/tokens?chain=solana', 200],
    ['/v1/tokens?chain=solana&q=soltok', 200],
    ['/v1/tokens?chain=bsc', 200],
    ['/v1/tokens', 400],
    ['/v1/tokens?chain=optimism', 400],
    ['/v1/tokens?chain=base&chain=solana', 400],
    ['/v1/tokens?chain=base&limit=0', 400],
    ['/v1/tokens?chain=base&limit=101', 400],
    ['/v1/tokens?chain=base&limit=1.5', 400],
    ['/v1/tokens?chain=base&limit=abc', 400],
    ['/v1/tokens?chain=base&limit=1&limit=2', 400],
    ['/v1/tokens?chain=base&limit=1e1', 200],
    [`/v1/tokens?chain=base&q=${'a'.repeat(81)}`, 400],
    ['/v1/tokens?chain=base&q=a&q=b', 400],
    ['/v1/tokens?chain=base&one=1&two=2', 400],
  ],
  getToken: [
    [`/v1/tokens/base/${USDC}`, 200],
    [`/v1/tokens/base/${USDC.toUpperCase().replace('0X', '0x')}`, 200],
    [`/v1/tokens/base/0x${'bb'.repeat(20)}`, 200],
    [`/v1/tokens/base/0x${'cc'.repeat(20)}`, 200],
    [`/v1/tokens/ethereum/0x${'dd'.repeat(20)}`, 200],
    [`/v1/tokens/base/0x${'ee'.repeat(20)}`, 404],
    [`/v1/tokens/base/0x${'12'.repeat(20)}`, 404],
    [`/v1/tokens/ethereum/${USDC}`, 404],
    ['/v1/tokens/base/nope', 404],
    ['/v1/tokens/solana/nope', 404],
    [`/v1/tokens/optimism/${USDC}`, 400],
    [`/v1/tokens/base/${'a'.repeat(65)}`, 400],
  ],
  searchPools: [
    ['/v1/search', 200],
    ['/v1/search?q=', 200],
    ['/v1/search?limit=2', 200],
    ['/v1/search?limit=20&q=+zed+', 200],
    ['/v1/search?limit=20&q=z', 200],
    ['/v1/search?q=ZED%2FUSDC', 200],
    ['/v1/search?q=zed-us', 200],
    ['/v1/search?q=zed%C2%A0usdc%20more', 200],
    ['/v1/search?q=usdc%2Fzed', 200],
    ['/v1/search?q=sol', 200],
    ['/v1/search?q=%EF%BC%B5%EF%BC%B3%EF%BC%A4', 200],
    ['/v1/search?q=%25', 200],
    ['/v1/search?q=_', 200],
    ['/v1/search?q=%2F', 200],
    ['/v1/search?q=-+-', 200],
    ['/v1/search?q=zzz', 200],
    ['/v1/search?q=aaa', 200],
    [`/v1/search?q=${USDC}`, 200],
    [`/v1/search?q=0x${'AA'.repeat(20)}`, 200],
    [`/v1/search?q=0x${'2'.padStart(40, '0')}`, 200],
    [`/v1/search?q=${DLMM}`, 200],
    [`/v1/search?q=0x${'ff'.repeat(32)}`, 200],
    [`/v1/search?q=${'a'.repeat(81)}`, 400],
    [`/v1/search?q=${encodeURIComponent('😀'.repeat(80))}`, 200],
    ['/v1/search?limit=0', 400],
    ['/v1/search?limit=21&q=a&q=b', 400],
    ['/v1/search?more=1', 400],
  ],
  listPools: [
    ['/v1/pools', 200],
    ['/v1/pools?limit=100', 200],
    ...['tvl', 'volume', 'fees', 'apr', 'price', 'marketCap', 'fdv', 'age'].flatMap((sort) =>
      ['asc', 'desc'].map((way) => [`/v1/pools?sort=${sort}&direction=${way}&limit=5`, 200] as [string, number]),
    ),
    ['/v1/pools?chain=base&limit=3', 200],
    ['/v1/pools?chain=solana', 200],
    ['/v1/pools?chain=bsc', 200],
    ['/v1/pools?timeframe=1h', 200],
    ['/v1/pools?timeframe=4h', 200],
    ['/v1/pools?minTvlUsd=100&maxTvlUsd=100', 200],
    ['/v1/pools?minVolumeUsd=30&maxFeesUsd=0.2&minAprPercent=1', 200],
    ['/v1/pools?minMarketCapUsd=1&minFeePercent=0.05&maxFeePercent=0.05', 200],
    ['/v1/pools?minPriceChangePercent=-2&maxPriceChangePercent=0', 200],
    ['/v1/pools?minPoolAgeMinutes=30&maxPoolAgeMinutes=1000&minTokenAgeHours=1', 200],
    ['/v1/pools?minSpacing=30&maxSpacing=60', 200],
    ['/v1/pools?protocols=meteora,uniswap&variants=dlmm', 200],
    ['/v1/pools?launchpads=pump&tags=new,rwa', 200],
    ['/v1/pools?protocols=&tags=', 200],
    ['/v1/pools?hasHook=true', 200],
    ['/v1/pools?hasHook=false', 400],
    ['/v1/pools?chain=base,solana', 400],
    ['/v1/pools?sort=unknown&timeframe=2h&limit=0&minTvlUsd=abc&protocols=uniswap,nope&variants=V3', 400],
    ['/v1/pools?minTvlUsd=1.&maxTvlUsd=1.1234567&minFeesUsd=1&minFeesUsd=2', 400],
    ['/v1/pools?cursor=not-a-cursor', 400],
    [`/v1/pools?cursor=${'a'.repeat(513)}`, 400],
    [`/v1/pools?sort=age&cursor=${Buffer.from('["age","2026-13-45 00:00:00+00","1"]').toString('base64url')}`, 400],
    [`/v1/pools?cursor=${Buffer.from('["tvl",null,"3"]').toString('base64url')}`, 200],
  ],
  getPoolFacets: [
    ['/v1/pools/facets?chain=base', 200],
    ['/v1/pools/facets', 503],
    ['/v1/pools/facets?chain=solana', 503],
    ['/v1/pools/facets?chain=base&sort=tvl', 400],
    ['/v1/pools/facets?tab=top', 400],
  ],
  getPoolStats: [
    [pool('/stats'), 200],
    [pool('/stats', `0x${'1'.padStart(40, '0')}`), 200],
    [pool('/stats', `0x${'5'.padStart(40, '0')}`), 200],
    [pool('/stats', `0x${'a'.padStart(40, '0')}`), 200],
    [pool('/stats', `0x${'c'.padStart(40, '0')}`), 200],
    [pool('/stats', `0x${'99'.repeat(20)}`), 200],
    [pool('/stats', `0x${'77'.repeat(20)}`), 404],
    [pool('/stats', 'nope'), 404],
    [`/v1/pools/base/${'u'.repeat(33)}/v3/base/0x${'99'.repeat(20)}/stats`, 400],
    [`/v1/pools/optimism/uniswap/v3/base/0x${'99'.repeat(20)}/stats`, 400],
  ],
  getPoolAnalytics: [
    [tick('/analytics', 1), 200],
    [tick('/analytics', 2), 200],
    [tick('/analytics', 3), 200],
    [tick('/analytics', 12), 200],
    [pool('/analytics', `0x${'77'.repeat(20)}`), 404],
  ],
  listPoolCandles: [
    ...CANDLE_INTERVALS.flatMap((interval) =>
      ['quote', 'usd'].flatMap((unit) => [
        [tick(`/candles?interval=${interval}&unit=${unit}&limit=100`, 1), 200] as [string, number],
        [reserve(`/candles?interval=${interval}&unit=${unit}&limit=50`, 'd1'), 200] as [string, number],
      ]),
    ),
    [tick('/candles?interval=1m', 1), 200],
    [tick('/candles?interval=5s&limit=1000', 1), 200],
    [tick('/candles?interval=1m', 2), 200],
    [tick('/candles?interval=1s&limit=5', 6), 200],
    [tick('/candles?interval=1m&limit=5', 6), 200],
    [tick('/candles?interval=1m&before=0', 1), 200],
    [tick('/candles?interval=1h&before=61', 1), 200],
    [tick('/candles?interval=1h&before=9007199254740991&limit=3', 1), 200],
    [tick(`/candles?interval=30s&before=${DENSE + 30}&limit=3`, 7), 200],
    [tick(`/candles?interval=1s&before=${DENSE + 30}&limit=100`, 7), 200],
    [dlmm('/candles?interval=1s&limit=5'), 200],
    [pool('/candles?interval=1m', `0x${'99'.repeat(20)}`), 200],
    [reserve('/candles?interval=1m', 'd4'), 503],
    [pool('/candles?interval=1m', `0x${'77'.repeat(20)}`), 404],
    [tick('/candles', 1), 400],
    [tick('/candles?interval=1w&before=-1&limit=1001&unit=eur&extra=1', 1), 400],
    [tick('/candles?interval=1m&before=1.5', 1), 400],
    [tick('/candles?interval=1m&before=9007199254740992', 1), 400],
    [tick('/candles?interval=1m&before=soon&limit=1e30', 1), 400],
    [tick('/candles?interval=1m&before=-1e30', 1), 400],
    ['/v1/pools/optimism/uniswap/v3/base/0x1/candles?interval=1w', 400],
  ],
  getPoolDepth: [
    [tick('/depth', 1), 200],
    [tick('/depth', 2), 200],
    [tick('/depth', 3), 503],
    [tick('/depth', 4), 503],
    [tick('/depth', 5), 503],
    [tick('/depth', 6), 503],
    [pool('/depth', `0x${'99'.repeat(20)}`), 503],
    [dlmm('/depth'), 200],
    [reserve('/depth', 'd1'), 200],
    [reserve('/depth', 'd2'), 503],
    [reserve('/depth', 'd3'), 503],
    [reserve('/depth', 'd4'), 503],
    [pool('/depth', `0x${'77'.repeat(20)}`), 404],
  ],
  getPool: [
    ...[1, 2, 3, 4, 5, 6, 12].map((n) => [tick('', n), 200] as [string, number]),
    [pool('', `0x${'99'.repeat(20)}`), 404],
    [dlmm(''), 200],
    [reserve('', 'd1'), 200],
    [reserve('', 'd2'), 200],
    [reserve('', 'd3'), 200],
    [reserve('', 'd4'), 404],
    [tick('?extra=1', 1), 200],
    [pool('', `0x${'77'.repeat(20)}`), 404],
    [pool('', 'nope'), 404],
  ],
  estimatePoolRange: [
    ...[1, 3, 5].map((days) => [range(`?${BAND}&lookbackDays=${days}`, 8), 200] as [string, number]),
    [range('?low=430000000000.5&high=450000000000&lookbackDays=5', 8), 200],
    [range('?low=1&high=2&lookbackDays=5', 8), 200],
    [range('?low=0.000001&high=99999999999999999999&lookbackDays=5', 8), 200],
    [range(`?${BAND}&lookbackDays=6`, 8), 200],
    [range(`?${BAND}`, 1), 200],
    [range(`?${BAND}`, 7), 200],
    [range(`?${BAND}`, 9), 200],
    [range(`?${BAND}&lookbackDays=31`, 9), 200],
    [range(`?${BAND}`, 10), 200],
    [range('?low=2&high=2', 8), 400],
    [range('?low=0&high=2', 8), 400],
    [range('?low=-1&high=2', 8), 400],
    [range('?low=1&high=1000000000000000000000000000000000000000000000000000000000000000', 8), 400],
    [range('', 8), 400],
    [range('?low=1e5&high=&lookbackDays=0', 8), 400],
    [range(`?low=${'1'.repeat(81)}&high=x${'1'.repeat(81)}&lookbackDays=91`, 8), 400],
    [range('?low=1&low=2&high=3', 8), 400],
    [pool(`/range-estimate?${BAND}`, `0x${'99'.repeat(20)}`), 503],
    [reserve(`/range-estimate?${BAND}`, 'd1'), 503],
    [dlmm(`/range-estimate?${BAND}`), 503],
    [pool(`/range-estimate?${BAND}`, `0x${'77'.repeat(20)}`), 404],
  ],
  quoteSwap: [
    ...['base', 'quote'].flatMap((sell) =>
      ['1000', '1000000000000000', '123456789012345678'].flatMap((amount) => [
        [swap(`?sell=${sell}&amount=${amount}`), 200] as [string, number],
        // A thousandth of a trillionth of the 18-decimal token buys less than one unit of the 6-decimal one.
        [
          reserve(`/swap-quote?sell=${sell}&amount=${amount}`, 'd1'),
          sell === 'quote' && amount === '1000' ? 400 : 200,
        ] as [string, number],
      ]),
    ),
    ...['base', 'quote'].flatMap((sell) =>
      ['100000', '123456789'].flatMap((amount) =>
        [
          ['raydium/cpmm', CPMM],
          ['meteora/damm-v2', DAMM],
          ['raydium/clmm', CLMM],
        ].map(
          ([variant, key]) =>
            [solana(`?sell=${sell}&amount=${amount}`, variant as string, key as string), 200] as [string, number],
        ),
      ),
    ),
    [swap('?amount=1000000&slippage=0.25&speed=turbo'), 200],
    [swap('?amount=1000000&slippage=100'), 200],
    [swap('?amount=1000000&slippage=0'), 200],
    [swap('?amount=1000000&slippage=auto&counter=quote'), 200],
    [swap('?amount=1'), 400],
    [swap('?amount=0'), 400],
    [swap(`?amount=${2n ** 256n - 1n}`), 503],
    [swap(`?amount=${2n ** 256n}`), 400],
    [swap('?amount=01'), 400],
    [swap(`?amount=${'9'.repeat(79)}`), 400],
    [swap(''), 400],
    [swap('?amount=1&amount=2&sell=both&pay=&receive=a&counter=x&slippage=lots&speed=slow'), 400],
    [swap('?amount=5&slippage=1&slippage=2'), 400],
    [swap(`?amount=5&slippage=x${'1'.repeat(81)}`), 400],
    [swap('?amount=5&pay=USDC'), 400],
    [swap('?amount=5&receive=USDC'), 400],
    [swap('?amount=5&counter=native'), 400],
    [swap('?amount=1000000', 2), 200],
    ...[3, 4, 5, 6].map((n) => [swap('?amount=1000000', n), 503] as [string, number]),
    [reserve('/swap-quote?sell=base&amount=1', 'd1'), 200],
    [reserve('/swap-quote?amount=1000', 'd2'), 503],
    [reserve('/swap-quote?amount=1000', 'd3'), 503],
    [reserve('/swap-quote?amount=1000', 'd4'), 404],
    [dlmm('/swap-quote?amount=1000'), 503],
    [solana('?amount=1', 'raydium/cpmm', CPMM), 503],
    [solana('?amount=0', 'raydium/cpmm', CPMM), 400],
    [solana(`?amount=${2n ** 64n}`, 'raydium/cpmm', CPMM), 503],
    [solana(`?amount=${2n ** 63n}`, 'raydium/clmm', CLMM), 503],
    [solana(`?amount=${2n ** 63n}`, 'meteora/damm-v2', DAMM), 200],
    [solana(`?sell=base&amount=${2n ** 64n}`, 'meteora/damm-v2', DAMM), 503],
    [pool('/swap-quote?amount=5', `0x${'77'.repeat(20)}`), 404],
    ['/v1/pools/optimism/uniswap/v3/base/0x1/swap-quote?amount=x', 400],
  ],
  getProfile: [['/v1/me/profile', 200]],
  checkHandle: [
    check('username', 'free_name'),
    ...['lp_maxi', 'taken_one', 'parity_user', 'parityboth', 'paritycode', 'LP_MAXI', 'ab', 'a b', 'é'.repeat(8)].map(
      (v) => check('username', v),
    ),
    ...['lpMAXI', 'takencode', 'ParityCode', 'PARITYBOTH', 'parity_user', 'Free1'].map((v) => check('code', v)),
    check('name', 'x', 400),
    check('code', 'x'.repeat(33), 400),
    check('code', '', 400),
    ['/v1/me/handles/check', 400],
    ['/v1/me/handles/check?kind=code&kind=username&value=a&value=b', 400],
  ],
  listSessions: [
    ['/v1/me/sessions', 200],
    ['/v1/me/sessions?limit=2', 200],
    ['/v1/me/sessions?limit=2&cursor=2', 200],
    ['/v1/me/sessions?limit=0', 400],
    ['/v1/me/sessions?limit=51&cursor=', 400],
    ['/v1/me/sessions?cursor=x', 400],
  ],
  listInbox: [
    ['/v1/me/inbox', 200],
    ['/v1/me/inbox?limit=50', 200],
    ['/v1/me/inbox?unread=true&limit=5', 200],
    ['/v1/me/inbox?unread=true&limit=5&cursor=5', 200],
    ['/v1/me/inbox?unread=false', 400],
    ['/v1/me/inbox?cursor=x', 400],
    ['/v1/me/inbox?limit=x&cursor=', 400],
  ],
  listLeaderboard: paged('/v1/me/rewards/leaderboard'),
  listReferred: paged('/v1/me/rewards/referred'),
  listClaims: paged('/v1/me/rewards/claims'),
  getMe: [
    ['/v1/me', 200],
    ['/v1/me?unknown=1', 200],
  ],
  getSettings: [['/v1/me/settings', 200]],
  listWallets: [['/v1/me/wallets', 200]],
  listApprovals: [
    [approvals('a1'), 200],
    [`/v1/me/wallets/solana:${base58(Buffer.alloc(32, 0xa2))}/approvals`, 200],
    [`${approvals('a1')}?chain=ethereum`, 200],
    [`${approvals('a1')}?chain=base&limit=2&cursor=1`, 200],
    [approvals('a5'), 200],
    ...['a3', 'a6', 'a7', 'ff'].map((byte): [string, number] => [approvals(byte), 404]),
    ['/v1/me/wallets/evm:abc/approvals', 404],
    ['/v1/me/wallets/evm:abc/approvals?cursor=x', 400],
    [`${approvals('a1')}?limit=101&chain=doge&cursor=`, 400],
    ['/v1/me/wallets/btc:abc/approvals?limit=0', 400],
  ],
  listAlertRules: [
    ['/v1/me/alerts', 200],
    ['/v1/me/alerts?limit=5', 200],
    ['/v1/me/alerts?limit=5&cursor=5', 200],
    ...['pool:base/uni_swap:x', 'token:base:0x1', 'token:none', 'account:me', 'trader:x'].map(
      (subject): [string, number] => [`/v1/me/alerts?subject=${encodeURIComponent(subject)}`, 200],
    ),
    ...['wallet:x', 'pool:', 'pool', 'pool:a\nb', `pool:${'x'.repeat(205)}`, `wallet:${'x'.repeat(205)}`].map(
      (subject): [string, number] => [`/v1/me/alerts?subject=${encodeURIComponent(subject)}`, 400],
    ),
    ['/v1/me/alerts?cursor=x', 400],
  ],
  listOperations: [
    ['/v1/operations', 200],
    ['/v1/operations?limit=7', 200],
    ['/v1/operations?limit=7&cursor=7', 200],
    ['/v1/operations?limit=100&status=open', 200],
    ['/v1/operations?limit=100&status=final&kind=swap', 200],
    ['/v1/operations?kind=limit-order', 200],
    ...['pool:base/uni_swap', 'position:base/uniXswap:7', 'wallet:evm:0xabc', 'operation:x', 'pool:%'].map(
      (subject): [string, number] => [`/v1/operations?limit=100&subject=${encodeURIComponent(subject)}`, 200],
    ),
    ['/v1/operations?subject=pool:base/uni_swap&kind=zap&status=final&limit=2&cursor=1', 200],
    ['/v1/operations?subject=a&kind=steal&status=done', 400],
    ['/v1/operations?subject=trader:x', 400],
    [`/v1/operations?subject=pool:${'x'.repeat(206)}`, 400],
    ['/v1/operations?cursor=x', 400],
  ],
  listPositions: [
    ['/v1/me/positions', 200],
    ['/v1/me/positions?limit=3', 200],
    ['/v1/me/positions?limit=0', 400],
    ['/v1/me/positions?limit=101&cursor=', 400],
    ['/v1/me/positions?cursor=x', 400],
    [`/v1/me/positions?cursor=${'A'.repeat(22)}`, 400],
    [`/v1/me/positions?cursor=${'='.repeat(22)}`, 400],
  ],
  getPositionReplay: [
    [replay(11), 200],
    [replay(12), 500],
    ...[
      replay(13),
      replay(14),
      replay(60),
      replay(1),
      replay(11, 9),
      '/v1/me/positions/x/replay',
      '/v1/me/positions/a:b:c:d:e:f/replay',
    ].map((path): [string, number] => [path, 404]),
  ],
  getPortfolioSummary: [
    ['/v1/me/portfolio/summary', 200],
    ...['7d', '14d', '30d'].map((period): [string, number] => [`/v1/me/portfolio/summary?period=${period}`, 200]),
    ...['base', 'solana', 'ethereum'].map((chain): [string, number] => [
      `/v1/me/portfolio/summary?chain=${chain}`,
      200,
    ]),
    ['/v1/me/portfolio/summary?chain=arc', 404],
    ['/v1/me/portfolio/summary?chain=optimism&period=1d&group=x&month=2026', 400],
  ],
  getPortfolioPerformance: [
    ['/v1/me/portfolio/performance', 200],
    ...GROUPED.map((group): [string, number] => [`/v1/me/portfolio/performance?group=${group}`, 200]),
    ...['7d', '14d'].map((period): [string, number] => [
      `/v1/me/portfolio/performance?period=${period}&group=pair&chain=base`,
      200,
    ]),
    ['/v1/me/portfolio/performance?chain=solana', 200],
    ['/v1/me/portfolio/performance?chain=ethereum&group=token', 200],
    ['/v1/me/portfolio/performance?chain=arc', 404],
    ['/v1/me/portfolio/performance?month=2026-1', 400],
  ],
  listPortfolioHistory: [
    ['/v1/me/portfolio/history?cursor=0', 200],
    ['/v1/me/portfolio/history?cursor=25', 200],
    ...GROUPED.map((group): [string, number] => [`/v1/me/portfolio/history?cursor=1&group=${group}&period=14d`, 200]),
    ['/v1/me/portfolio/history?cursor=9999&chain=base', 200],
    ['/v1/me/portfolio/history?cursor=0&chain=arc', 404],
    ['/v1/me/portfolio/history?cursor=x', 400],
    ['/v1/me/portfolio/history?month=2026-01', 400],
    ['/v1/me/portfolio/history', 400],
  ],
  getPortfolioCalendar: [
    ['/v1/me/portfolio/calendar', 200],
    ...[1, 3, 9].map((back): [string, number] => {
      const month = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - back))
        .toISOString()
        .slice(0, 7);
      return [`/v1/me/portfolio/calendar?month=${month}`, 200];
    }),
    ['/v1/me/portfolio/calendar?chain=base', 200],
    ['/v1/me/portfolio/calendar?chain=solana', 200],
    ['/v1/me/portfolio/calendar?chain=arc', 404],
    ['/v1/me/portfolio/calendar?month=2026-13', 400],
    ['/v1/me/portfolio/calendar?month=2026-00&chain=arc', 400],
    ['/v1/me/portfolio/calendar?month=26-01', 400],
  ],
  getOperation: [
    ...Array.from({ length: 21 }, (_, i): [string, number] => [
      `/v1/operations/operation-${String(i + 1).padStart(4, '0')}`,
      200,
    ]),
    ['/v1/operations/not-your-swap', 404],
    ['/v1/operations/operation-9999', 404],
    ['/v1/operations/short', 400],
    ['/v1/operations/operation%200001', 400],
  ],
};

/** The operations of an account are asked by the one with rows, unless a case names another caller. */
const PRIVATE = new Set<string>(operations.filter(({ auth }) => auth !== 'none').map(({ operationId }) => operationId));

describe.each(Object.entries(CASES))('%s', (id, cases) => {
  it.each(cases)('%s answers %i the same', async (path, status) => {
    await same(path, status, PRIVATE.has(id) ? as('full') : undefined);
  });

  it.runIf(PRIVATE.has(id))('is the same to an account without rows and to a caller without a session', async () => {
    const [path] = cases[0] as readonly [string, number];
    const named = operations.some(({ operationId, path }) => operationId === id && path.includes('{'));
    const { body } = await same(path, named ? 404 : 200, as('empty'));
    // Another account's 777 dollars: an amount is text and a time a number, which may hold those digits too.
    expect(JSON.stringify(body)).not.toMatch(/someone-else|not-your|lp_maxi|"777/i);
    for (const ask of [
      undefined,
      as('ended'),
      as('nobody'),
      as(''),
      { headers: { authorization: 'Bearer x', ...as('full')?.headers } },
    ])
      await same(path, 401, ask);
    // Who is calling is asked before what: a broken input says nothing to a stranger.
    await same(`${path.split('?')[0]}?cursor=x&limit=0`, 401);
  });
});

describe('rows that break the contract', () => {
  it.each([
    ['/v1/me/wallets', 200],
    ['/v1/me', 200],
    ['/v1/me/positions', 200],
    [replay(60), 200],
    ['/v1/me/portfolio/summary', 200],
    ['/v1/me/portfolio/performance', 200],
    ['/v1/me/portfolio/calendar', 200],
    ['/v1/operations?status=final', 200],
    ['/v1/operations/not-your-swap', 200],
    ['/v1/operations', 500],
    ['/v1/operations/not-your-order', 500],
    ['/v1/operations/not-your-review', 500],
    ['/v1/me/settings', 500],
    ['/v1/me/alerts', 500],
  ])('%s of their own account answers %i the same', async (path, status) => {
    await same(path, status, as('other'));
  });
});

it('walks the open positions with either server’s cursors to the same rows', async () => {
  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const { body } = await same(`/v1/me/positions?limit=2${cursor ? `&cursor=${cursor}` : ''}`, 200, as('full'));
    const page = body as { positions: { id: string; state: string }[]; nextCursor: string | null };
    seen.push(...page.positions.map(({ id }) => id));
    if (cursor) await same(`/v1/me/positions?cursor=${cursor}`, 400, as('other'));
    cursor = page.nextCursor;
  } while (cursor);
  // One of the eight is in a pool that cannot be named.
  expect(new Set(seen).size).toBe(7);
  expect(seen).toHaveLength(7);
});

it('serves the ids TypeScript refuses for their length', async () => {
  // Fastify takes 100 characters of a path parameter, the contract 200; every Solana and Uniswap v4 id is longer.
  const { body } = await askTypeScript(app, '/v1/me/portfolio/history?cursor=0&chain=solana', as('full'));
  const ids = [...new Set(JSON.stringify(body).match(/solana(:[\w-]+){5}/g))];
  const answers = await Promise.all(
    [...ids, 'x'.repeat(201)].map(async (id) => {
      const path = `/v1/me/positions/${encodeURIComponent(id)}/replay`;
      expect((await askTypeScript(app, path, as('full'))).status).toBe(414);
      return askRust(rust.port, path, as('full'));
    }),
  );
  expect(ids.length).toBeGreaterThan(1);
  expect(answers.at(-1)).toMatchObject({ status: 400, body: { errors: [{ field: 'path.id' }] } });
  expect(answers.filter(({ status }) => status === 200)).toHaveLength(1);
  expect(answers.filter(({ status }) => status === 404)).toHaveLength(ids.length - 1);
});

it('compares an account that has something to show', async () => {
  const asked = async (path: string, token: string) => (await askRust(rust.port, path, as(token))).body;
  expect(await asked('/v1/me/wallets', 'other')).toMatchObject({
    totalUsd: { status: 'stale', value: '1751.958950' },
    wallets: [{ percent: expect.any(String) }, {}],
  });
  expect(await asked('/v1/me/wallets', 'full')).toMatchObject({
    totalUsd: { status: 'unavailable' },
    wallets: [
      { holdings: [{ available: '1199999999999999999' }, {}, {}] },
      { valueUsd: { value: '500.833333' } },
      {},
      {},
    ],
  });
  const { items } = (await asked(approvals('a1'), 'full')) as { items: { unlimited: boolean }[] };
  expect(new Set(items.map(({ unlimited }) => unlimited))).toEqual(new Set([true, false]));
  const review = {
    transactions: [{ signingPayload: { format: 'evm-call' } }, {}, {}],
    fees: { tipUsd: { value: '1.25' } },
  };
  expect(await asked('/v1/operations/operation-0009', 'full')).toMatchObject({ status: 'review', review });
  const { positions } = (await asked('/v1/me/positions', 'full')) as { positions: { state: string }[] };
  expect(new Set(positions.map(({ state }) => state))).toEqual(new Set(['in-range', 'near-edge', 'out-of-range']));
  const { events, pnlUsd } = (await asked(replay(11), 'full')) as { events: unknown[]; pnlUsd: unknown[] };
  expect(events).toHaveLength(32);
  expect(pnlUsd).toMatchObject([null, { status: 'unavailable' }, { value: '-3.5' }, { value: '4' }]);
  const { days, rows } = (await asked('/v1/me/portfolio/performance?chain=base', 'full')) as Record<string, unknown[]>;
  expect(days?.length).toBeGreaterThan(20);
  expect(rows).toHaveLength(22);
});

it('says what the open positions made and what a claim would pay', async () => {
  const asked = async (path: string) => (await askRust(rust.port, path, as('other'))).body;
  const at = Math.floor(Date.now() / 1000);
  const set = async (amounts: string[] | null) => {
    const state = amounts ? JSON.stringify({ unclaimed: { amounts, at } }) : '{}';
    await owner.query('UPDATE market.positions SET state = $1 WHERE position_id = 9', [state]);
  };
  const summary = () => asked('/v1/me/portfolio/summary');
  const missing = { status: 'unavailable', reason: 'the unclaimed fees is not stored yet' };
  expect(await summary()).toMatchObject({ unclaimedFeesUsd: missing, unclaimed: { positions: 0, largest: null } });

  // Position 9 is in pool 1; it is worth 299.9999997, paid out 10 and 5 of fees, and took 60.
  await owner.query(
    "UPDATE portfolio.holdings SET exit_usd = 10, fees_usd = 5 WHERE position_id = 9 AND status = 'open'",
  );
  await owner.query('UPDATE portfolio.totals SET capital_usd = 940 WHERE principal_id = $1 AND chain_no IS NULL', [
    OTHER,
  ]);
  const { rows } = await owner.query<{ usd: string; base0: boolean }>(
    `SELECT (3 / 10::numeric ^ t0.decimals * p0.price_usd + 2000000 / 10::numeric ^ t1.decimals * p1.price_usd)::text AS usd,
       c.base_token_id = p.token0_id AS base0
     FROM market.positions pos JOIN market.pools p USING (pool_id) JOIN market.pool_cards c USING (pool_id)
       JOIN asset.tokens t0 ON t0.token_id = p.token0_id JOIN asset.tokens t1 ON t1.token_id = p.token1_id
       JOIN asset.prices p0 ON p0.token_id = p.token0_id JOIN asset.prices p1 ON p1.token_id = p.token1_id
     WHERE pos.position_id = 9`,
  );
  await set(['3', '2000000']);
  const usd = Number(rows[0]?.usd);
  expect(usd).toBeGreaterThan(0);
  const whole = (await summary()) as Record<string, { value: string }> & { unclaimed: { largest: unknown } };
  expect(Number(whole.unclaimedFeesUsd?.value)).toBeCloseTo(usd, 5);
  expect(whole.unclaimed).toMatchObject({ positions: 1, largest: { valueUsd: whole.unclaimedFeesUsd } });
  const pnl = 299.9999997 + usd + 10 + 5 - 60 + 777;
  expect(Number(whole.totalPnlUsd?.value)).toBeCloseTo(pnl, 5);
  expect(Number(whole.totalReturnPercent?.value)).toBeCloseTo(pnl / 10, 3);
  const { positions } = (await asked('/v1/me/positions')) as { positions: unknown[] };
  const [base, quote] = rows[0]?.base0 ? ['3', '2000000'] : ['2000000', '3'];
  expect(positions).toMatchObject([
    { unclaimed: { value: { base, quote } }, unclaimedUsd: { value: whole.unclaimedFeesUsd?.value } },
  ]);

  await owner.query(
    "UPDATE portfolio.holdings SET exit_usd = NULL, fees_usd = NULL WHERE position_id = 9 AND status = 'open'",
  );
  expect(await summary()).toMatchObject({
    totalPnlUsd: { status: 'unavailable' },
    unclaimedFeesUsd: { value: expect.any(String) },
  });
  await set(null);
});

it('compares figures of a replayed range, not only refusals', async () => {
  const { body } = await askRust(rust.port, range(`?${BAND}&lookbackDays=5`, 8));
  const { inRangePercent, feeAprPercent, versusHoldPercent } = body as Record<
    string,
    { status: string; value: string }
  >;
  for (const figure of [inRangePercent, feeAprPercent, versusHoldPercent]) {
    expect(figure).toMatchObject({ status: 'exact' });
    expect(Number(figure?.value), JSON.stringify(body)).not.toBe(0);
  }
});

it('refuses a slippage that would raise the minimum above the output or below zero', async () => {
  for (const slippage of ['-1', '100.01']) {
    const answered = await askRust(rust.port, swap(`?amount=1000000&slippage=${slippage}`));
    expect(answered, slippage).toMatchObject({
      status: 400,
      body: { code: 'invalid_input', title: 'The slippage must be between 0 and 100 percent' },
    });
  }
});

describe('the shared layer', () => {
  it('walks the list with either server’s cursors to the same rows', async () => {
    for (const sort of ['tvl', 'volume', 'age', 'marketCap']) {
      let cursor: string | null = null;
      let pages = 0;
      do {
        const next: string = cursor ? `&cursor=${cursor}` : '';
        const { body } = await same(`/v1/pools?sort=${sort}&limit=4${next}`, 200);
        cursor = (body as { nextCursor: string | null }).nextCursor;
        pages += 1;
      } while (cursor);
      expect(pages, sort).toBeGreaterThan(2);
    }
  });

  it('answers 304 for an entity the caller holds', async () => {
    const { headers } = await same('/v1/announcements', 200);
    await same('/v1/announcements', 304, { headers: { 'if-none-match': `"other", W/${headers.etag}` } });
    await same('/v1/announcements', 200, { headers: { 'if-none-match': '"other"' } });
  });

  it('is the same to the web origin and to any other', async () => {
    for (const origin of [webOrigin, 'https://evil.test'])
      for (const path of ['/v1/announcements', '/v1/pools?chain=bad', '/v1/nowhere'])
        await same(path, path.endsWith('announcements') ? 200 : path.endsWith('bad') ? 400 : 404, {
          headers: { origin },
        });
  });

  it('answers a preflight of the web origin the same', async () => {
    await same('/v1/pools', 204, {
      method: 'OPTIONS',
      headers: { origin: webOrigin, 'access-control-request-method': 'GET' },
    });
  });

  it('is a 404 problem for a path and a method the contract does not have', async () => {
    await same('/v1/nowhere', 404);
    await same('/v1/network/', 404);
  });
});

describe('single-token deposits', () => {
  const path = '/zap-quote?range=full&amountBase=1000000';
  it.each([reserve(path, 'd1'), tick(path, 1)])('answers the zap contract for %s', async (url) => {
    const answer = await askRust(rust.port, url);
    expect(answer.status).toBe(200);
    expect(zapQuoteSchema.parse(answer.body).swap?.priceImpactPercent.status).toBe('exact');
  });
  it.each([
    [tick('/zap-quote?range=custom&amountBase=100', 1), 400],
    [reserve(path, 'd4'), 404],
    [reserve(path, 'd2'), 503],
    [tick(path, 2), 503],
  ] as const)('refuses %s', async (url, status) => {
    expect((await askRust(rust.port, url)).status).toBe(status);
  });
});

describe('coverage', () => {
  const ported = new Set<OperationId>([...PORTED, ...PORTED_WRITES, ...PORTED_STREAMS, ...RUST_ONLY]);
  const publicOperations = operations.filter(({ callers }) => callers.some((caller) => caller !== 'service'));

  it.each([
    [
      '/v1/me/wallets',
      { family: 'evm', name: 'A', privyWalletId: 'privy-1', origin: 'created' },
      'wallets_unavailable',
    ],
    ['/v1/me/identities', { privyToken: 'any' }, 'identities_unavailable'],
  ])('answers 503 on %s while the vendor is not configured', async (path, body, code) => {
    // The two share this database, and with it the keys that are taken.
    const ask = (side: string) =>
      ({
        method: 'POST',
        headers: {
          ...{ origin: webOrigin, 'content-type': 'application/json', 'idempotency-key': `${side}-${code}` },
          ...cookie('full'),
        },
        body: JSON.stringify(body),
      }) as const;
    const [typescript, answered] = await Promise.all([
      askTypeScript(app, path, ask('typescript')),
      askRust(rust.port, path, ask('rust')),
    ]);
    expect(agreed(answered)).toEqual(agreed(typescript));
    expect(answered).toMatchObject({ status: 503, body: { code } });
  });

  it('answers 501 for each operation that is not ported, by its name', async () => {
    const missing = publicOperations.filter(({ operationId }) => !ported.has(operationId));
    for (const { operationId, method, path } of missing) {
      const answered = await askRust(rust.port, path.replace(/\{\w+\}/g, 'x'), {
        method: method.toUpperCase() as 'GET',
        headers: { origin: webOrigin },
      });
      expect(answered, operationId).toMatchObject({
        status: 501,
        body: { code: 'not_implemented', detail: `${operationId} is not served yet.` },
      });
    }
    const streamed = (STREAMED as readonly string[]).filter((id) => !ported.has(id as OperationId));
    console.info(
      `parity: ${ported.size} of ${publicOperations.length} public operations ported, ${missing.length} missing (${streamed.length} streamed)`,
    );
  });
});

describe('stored settings', () => {
  beforeAll(async () => {
    const market = {
      ...{ staleAfterSeconds: 1, securityStaleAfterSeconds: 60, ratesStaleAfterSeconds: 1, analyticsDays: 7 },
      ...{ candlePlaces: 4, secondsMaxSwaps: 1000, swapDays: 2 },
      ...{ depthBinTicks: 250, depthBinsEachSide: 5, depthPlaces: 6 },
    };
    const rows = {
      'api.market': market,
      'api.network': { staleAfterSeconds: 1 },
      'api.cors': { maxAgeSeconds: 60 },
      'api.quote': {
        autoSlippagePercent: { pegged: '0.2', high: '0.6', mid: '1.5', low: '2.5', micro: '6', fresh: '7' },
      },
      'api.account': {
        open: true,
        consents: [
          { kind: 'terms', version: '2026-01', url: '/legal/terms' },
          { kind: 'risk', version: '2026-01', url: '/legal/risk' },
        ],
      },
      'api.preferences': {
        defaults: { ...defaultSettings['api.preferences'].defaults, displayCurrency: 'IDR', slippagePercent: '2' },
        bounds: { slippagePercent: { options: ['2', 'auto'] }, maxGasUsd: { min: '1', max: '2' } },
      },
      'api.portfolio': { nearEdgePercent: 50, positionsPage: { default: 2, max: 3 } },
      'api.gate': { ...defaultSettings['api.gate'], sessionIdleMs: 5_400_000, sessionAbsoluteMs: 129_600_000 },
      // Not valid, so its default stands in both.
      'api.cache': { maxBytes: 1 },
    };
    for (const [key, value] of Object.entries(rows))
      await owner.query(
        'INSERT INTO system.settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2',
        [key, JSON.stringify(value)],
      );
    await Promise.all([rust.stop(), app.close()]);
    await start();
  });

  it.each([
    '/v1/network',
    '/v1/rates',
    '/v1/pools?limit=100',
    `/v1/tokens/base/0x${'bb'.repeat(20)}`,
    tick('', 1),
    tick('/stats', 1),
    tick('/analytics', 1),
    tick('/depth', 1),
    dlmm('/depth'),
    reserve('/depth', 'd1'),
    tick('/candles?interval=1h&limit=100', 1),
    tick(`/candles?interval=1s&before=${DENSE + 30}&limit=100`, 7),
    range(`?${BAND}&lookbackDays=2`, 8),
    range(`?${BAND}&lookbackDays=3`, 8),
    swap('?amount=123456789012345678'),
    solana('?sell=base&amount=123456789', 'raydium/clmm', CLMM),
  ])('%s moves with them the same', async (path) => {
    await same(path, 200);
  });

  it('shows their values, not the defaults', async () => {
    const { body } = await same(swap('?amount=123456789012345678'), 200);
    expect(body).toMatchObject({ slippagePercent: '1.5' });
    const depth = await same(tick('/depth', 1), 200);
    expect((depth.body as { bins: unknown[] }).bins).toHaveLength(11);
    const preflight = { origin: webOrigin, 'access-control-request-method': 'GET' };
    const { headers } = await same('/v1/pools', 204, { method: 'OPTIONS', headers: preflight });
    expect(headers).toMatchObject({ 'access-control-max-age': '60' });
    const me = await same('/v1/me', 200, as('full'));
    expect((me.body as { requiredConsents: unknown[] }).requiredConsents).toMatchObject([{ kind: 'risk' }]);
    const chosen = await same('/v1/me/settings', 200, as('full'));
    expect(chosen.body).toMatchObject({ settings: { displayCurrency: 'IDR' }, bounds: { maxGasUsd: { max: '2' } } });
    const open = await same('/v1/me/positions', 200, as('full'));
    expect((open.body as { positions: unknown[] }).positions).toHaveLength(2);
    await same('/v1/me/positions?limit=4', 400, as('full'));
    await same('/v1/me/portfolio/summary', 200, as('full'));
    const devices = await same('/v1/me/sessions', 200, as('full'));
    expect((devices.body as { sessions: unknown[] }).sessions).toHaveLength(1);
  });
});
