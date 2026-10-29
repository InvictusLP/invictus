// The ledger of one mock account: its positions, open and closed, with what each earned and lost on every day it was
// open. Every figure of the portfolio pages is derived from this one list, so the summary, the performance views and
// the calendar always agree. Amounts are whole cents.
import type { PoolDefinition } from './pools.ts';
import { createRandom } from './random.ts';

const DAY = 86_400;
/** How far back the account's history goes. */
export const HISTORY_DAYS = 182;
/**
 * How many positions the account has closed: about two a day, so most days of the daily chart have a result, and
 * many have a gain and a loss side by side.
 */
const CLOSED = 340;

/** The number of a UTC day, and that day as text (`2026-10-14`). */
export const dayNumber = (seconds: number) => Math.floor(seconds / DAY);
export const dayText = (day: number) => new Date(day * DAY * 1000).toISOString().slice(0, 10);

export type LedgerDay = {
  fees: bigint;
  /** What the deposit gained or lost by price alone, had it only been held. */
  hold: bigint;
  /** What providing liquidity cost against holding: never above zero. */
  divergence: bigint;
  /** The part of the day the position was in range, in percent. */
  inRange: number;
};

export type LedgerPosition = {
  id: string;
  pool: PoolDefinition;
  capital: bigint;
  /** The day it was opened and, once closed, the day it was closed. */
  opened: number;
  closed: number | null;
  /** One entry for each day from `opened` to `closed`, or to today. */
  days: LedgerDay[];
  gasOpen: bigint;
  gasClose: bigint;
  partial: boolean;
  /** Of an open position: where the price is in its range (0 to 100 inside it), and the fees not yet claimed. */
  pricePosition: number;
  unclaimed: bigint;
};

const scale = (amount: bigint, hundredthsOfPercent: number) => (amount * BigInt(hundredthsOfPercent)) / 10_000n;

/** The positions of the mock account. The same seed, market and day give the same ledger. */
export const generateLedger = (seed: number, market: readonly PoolDefinition[], today: number): LedgerPosition[] => {
  const random = createRandom(seed ^ 0x51ed);
  // A liquidity provider returns to a few pools: fourteen of them, spread over the market.
  const pools = Array.from({ length: 14 }, (_, index) => market[(index * 47 + 5) % market.length] as PoolDefinition);

  const position = (
    index: number,
    opened: number,
    closed: number | null,
    chosen?: { pool: PoolDefinition; where: number },
  ): LedgerPosition => {
    const pool = chosen?.pool ?? random.pick(pools);
    const capital = BigInt(random.int(300, 9000)) * 100n;
    const expensive = pool.identity.chain === 'eip155:1';
    // About one position in four goes wrong, so the account has red days among its green ones.
    const sour = random.chance(0.24);
    const days = Array.from({ length: (closed ?? today) - opened + 1 }, (): LedgerDay => {
      const inRange = random.chance(0.72) ? 100 : random.int(0, 90);
      // Most positions meet a price that drifts up a little; a sour one meets a price that falls, and loses.
      const hold = scale(capital, sour ? random.int(-185, 110) : random.int(-105, 200));
      const moved = hold < 0n ? -hold : hold;
      return {
        // A position earns only while it is in range.
        fees: (scale(capital, random.int(8, 60)) * BigInt(inRange)) / 100n,
        hold,
        divergence: -(moved * BigInt(random.int(5, 22))) / 100n,
        inRange,
      };
    });
    const where = random.next();
    return {
      id: `pos-${String(index + 1).padStart(3, '0')}`,
      pool,
      capital,
      opened,
      closed,
      days,
      gasOpen: BigInt(expensive ? random.int(400, 2500) : random.int(4, 60)),
      gasClose: closed === null ? 0n : BigInt(expensive ? random.int(400, 2500) : random.int(4, 60)),
      partial: closed !== null && random.chance(0.06),
      // Most open positions are well inside their range, some are near an end, a few are outside.
      pricePosition: chosen
        ? chosen.where
        : where < 0.6
          ? random.int(22, 78)
          : where < 0.82
            ? random.pick([4, 7, 92, 95])
            : random.pick([-12, -4, 106, 118]),
      unclaimed: days.slice(-random.int(1, 5)).reduce((sum, day) => sum + day.fees, 0n),
    };
  };

  const closed = Array.from({ length: CLOSED }, (_, index) => {
    const end = today - random.int(0, HISTORY_DAYS - 14);
    return position(index, end - random.int(1, 12), end);
  });
  // One open position in a pool of each kind the market has, every protocol and every pool type of it (a tick pool,
  // a bin pool, a pool with no price grid), so the positions page shows each of them. Where the price sits in the
  // range is spread on purpose: most inside, some near an edge, some outside, on either side.
  const kinds = new Map<string, PoolDefinition>();
  for (const pool of market)
    kinds.set(
      `${pool.identity.protocol}/${pool.identity.variant}`,
      kinds.get(`${pool.identity.protocol}/${pool.identity.variant}`) ?? pool,
    );
  // Spread over the pools that have a range: a pool with no price grid is never out of it.
  // In parts of the range: some far outside, by one to three widths of it, which stay out by tens of percent; some
  // just outside or near an edge, which the live price carries in and out again.
  const SPREAD = [50, 8, -320, 35, 400, 66, 92, 22, -14, 58, 115, 44];
  let ranged = 0;
  const open = [...kinds.values()].map((pool, index) =>
    position(CLOSED + index, today - random.int(0, 20), null, {
      pool,
      where: pool.spacing === null ? 50 : (SPREAD[ranged++ % SPREAD.length] ?? 50),
    }),
  );
  return [...closed, ...open];
};

/** The tokens the mock account holds outside its positions. The price is in cents, the amount in millionths. */
export const WALLETS = [
  {
    id: 'wallet-1',
    name: 'Main',
    kind: 'embedded',
    family: 'evm',
    address: '0x7a4e19c3b5d2f8a6e0c4b7d9f1a3e5c7b9d13f2c',
    holdings: [
      { symbol: 'ETH', name: 'Ether', chain: 'eip155:8453', address: null, micro: 1_840_000n, cents: 412_655n },
      {
        symbol: 'USDC',
        name: 'USD Coin',
        chain: 'eip155:8453',
        address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
        micro: 6_420_500_000n,
        cents: 100n,
      },
      // Part of it is held for an operation in flight: in the wallet, not spendable until that ends.
      {
        symbol: 'WETH',
        name: 'Wrapped Ether',
        chain: 'eip155:8453',
        address: '0x4200000000000000000000000000000000000006',
        micro: 900_000n,
        cents: 412_655n,
        reservedMicro: 150_000n,
      },
      // The bridged dollar of Base beside Circle's own USDC: two tokens, never added up as one.
      {
        symbol: 'USDbC',
        name: 'USD Base Coin (bridged)',
        chain: 'eip155:8453',
        address: '0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca',
        micro: 310_000_000n,
        cents: 100n,
      },
      { symbol: 'ETH', name: 'Ether', chain: 'eip155:4663', address: null, micro: 420_000n, cents: 412_655n },
      { symbol: 'BNB', name: 'BNB', chain: 'eip155:56', address: null, micro: 3_100_000n, cents: 71_230n },
      // Read from the balance on chain, not on the token list: a new token, kept because it has a price and is safe.
      {
        symbol: 'GLINT',
        name: 'Glint',
        chain: 'eip155:8453',
        address: '0x5e2b7c9a1d3f4e6a8b0c2d4e6f8a0b1c3d5e7f9a',
        micro: 12_500_000_000n,
        cents: 42n,
        listing: 'discovered',
      },
      // Also on chain, and left out of the answer: a honeypot, priced but impossible to sell...
      {
        symbol: 'SAFU',
        name: 'Safu Moon',
        chain: 'eip155:8453',
        address: '0x9d1c3e5f7a9b0c2d4e6f8a1b3c5d7e9f0a2b4c6d',
        micro: 80_000_000_000n,
        cents: 300n,
        listing: 'discovered',
        honeypot: true,
      },
      // ...and an airdrop of spam with no price.
      {
        symbol: 'CLAIM',
        name: 'Visit claim-rewards.xyz',
        chain: 'eip155:8453',
        address: '0x1f3a5c7e9b0d2f4a6c8e0b1d3f5a7c9e2b4d6f8a',
        micro: 1_000_000_000_000n,
        cents: 0n,
        listing: 'discovered',
      },
    ],
  },
  {
    id: 'wallet-2',
    name: 'Solana',
    kind: 'embedded',
    family: 'solana',
    address: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
    holdings: [
      {
        symbol: 'SOL',
        name: 'Solana',
        chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
        address: null,
        micro: 24_650_000n,
        cents: 18_420n,
      },
      {
        symbol: 'USDC',
        name: 'USD Coin',
        chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
        address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
        micro: 1_250_000_000n,
        cents: 100n,
        // A bridge on its way here: not in the balance and not spendable until it lands.
        inTransitMicro: 500_000_000n,
      },
    ],
  },
  {
    id: 'wallet-3',
    name: 'Ledger',
    kind: 'linked',
    family: 'evm',
    address: '0x3c1d8e5f7a9b2c4d6e8f0a1b3c5d7e9f1a2b4c6d',
    holdings: [
      { symbol: 'ETH', name: 'Ether', chain: 'eip155:1', address: null, micro: 650_000n, cents: 412_655n },
      { symbol: 'HYPE', name: 'Hyperliquid', chain: 'eip155:999', address: null, micro: 310_000_000n, cents: 4_871n },
    ],
  },
] as const;

/** The decimals of each token the mock holds, on every chain it is held on (`OFFICIAL` for these tokens). */
export const DECIMALS: Record<string, number> = {
  ETH: 18,
  WETH: 18,
  USDC: 6,
  USDbC: 6,
  BNB: 18,
  SOL: 9,
  HYPE: 18,
  GLINT: 18,
};
/** Which tokens are a stable coin or a wrapped asset, and whether issued on their chain or bridged to it. */
export const issuanceOf = (symbol: string): 'canonical' | 'bridged' | null =>
  symbol === 'USDbC' ? 'bridged' : ['USDC', 'USDT', 'USDG', 'WETH'].includes(symbol) ? 'canonical' : null;

/** The value of a holding in cents. */
export const holdingCents = (holding: { micro: bigint; cents: bigint }) => (holding.micro * holding.cents) / 1_000_000n;
