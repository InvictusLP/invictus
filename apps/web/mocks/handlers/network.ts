// `GET /v1/network`: the native prices, the cost of a swap and the RPC providers of each chain. The figures move a
// little with time and are the same for the same `now`, like the market.
import { type NetworkStatus, networkStatusSchema } from '@/internal/schemas/public';
import { decimal } from '../data/pools.ts';
import { createRandom } from '../data/random.ts';
import type { MockResponse, Scenario } from './pools.ts';

// The price is in cents, the cost of a swap in hundredths of a cent, a latency in milliseconds. The providers are the
// owner's (2026-10-23): Alchemy and dRPC on every EVM chain, Triton and Helius on Solana.
const CHAINS = [
  {
    chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
    symbol: 'SOL',
    cents: 18_420,
    gas: 4,
    rpcs: [
      ['triton', 'Triton', 41],
      ['helius', 'Helius', 38],
    ],
  },
  {
    chain: 'eip155:1',
    symbol: 'ETH',
    cents: 412_655,
    gas: 21_800,
    rpcs: [
      ['alchemy', 'Alchemy', 84],
      ['drpc', 'dRPC', 117],
    ],
  },
  {
    chain: 'eip155:8453',
    symbol: 'ETH',
    cents: 412_655,
    gas: 90,
    rpcs: [
      ['alchemy', 'Alchemy', 62],
      ['drpc', 'dRPC', 86],
    ],
  },
  {
    chain: 'eip155:4663',
    symbol: 'ETH',
    cents: 412_655,
    gas: 3_400,
    rpcs: [
      ['alchemy', 'Alchemy', 118],
      ['drpc', 'dRPC', 165],
    ],
  },
  {
    chain: 'eip155:56',
    symbol: 'BNB',
    cents: 71_230,
    gas: 600,
    rpcs: [
      ['alchemy', 'Alchemy', 93],
      ['drpc', 'dRPC', 130],
    ],
  },
  {
    chain: 'eip155:5042',
    symbol: 'USDC',
    cents: 100,
    gas: 110,
    rpcs: [
      ['alchemy', 'Alchemy', 133],
      ['drpc', 'dRPC', 186],
    ],
  },
  {
    chain: 'eip155:999',
    symbol: 'HYPE',
    cents: 4_871,
    gas: 240,
    rpcs: [
      ['alchemy', 'Alchemy', 109],
      ['drpc', 'dRPC', 152],
    ],
  },
] as const;

/** A value moved by up to `percent` percent, the same for the same seed. */
const wobble = (value: number, percent: number, seed: number) =>
  Math.max(1, Math.round(value * (1 + ((createRandom(seed).next() - 0.5) * 2 * percent) / 100)));

export const networkStatus = (scenario: Scenario, now: number): MockResponse => {
  if (scenario === 'error-500')
    return { status: 500, body: { error: { code: 'internal', message: 'The network status could not be read.' } } };
  const step = Math.floor(now / 10);
  const body: NetworkStatus = {
    chains: CHAINS.map((entry, index) => ({
      chain: entry.chain,
      native: {
        symbol: entry.symbol,
        // One asset has one price, whichever chain it is the native asset of.
        priceUsd: {
          status: 'ok',
          value: decimal(BigInt(wobble(entry.cents, 0.4, step + entry.symbol.length * 97)), 2),
          observedAt: now,
        },
      },
      gasUsd:
        scenario === 'degraded' && index % 3 === 1
          ? { status: 'unavailable', reason: 'The fee of this chain was not read.' }
          : { status: 'ok', value: decimal(BigInt(wobble(entry.gas, 25, step + index * 13)), 4), observedAt: now },
      rpcs: entry.rpcs.map(([id, name, latency], at) => ({
        id,
        name,
        latencyMs:
          scenario === 'degraded' && at === 1
            ? { status: 'unavailable', reason: 'This provider did not answer the last check.' }
            : { status: 'ok', value: wobble(latency, 18, step + index * 31 + at * 7), observedAt: now },
      })),
    })),
    asOf: now,
  };
  return { status: 200, body: networkStatusSchema.parse(body) };
};
