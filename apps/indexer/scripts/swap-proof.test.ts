import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type AbiEvent, encodeAbiParameters, encodeEventTopics, type Hex, toEventSelector } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  type ChainSwap,
  compareSwaps,
  decodeSwapLog,
  ETHEREUM_SWAP_EVENTS,
  ETHEREUM_SWAP_SELECTORS,
  type EthereumSwapVariant,
  ProofTimeoutError,
  readOrderedLogRanges,
  type StoredSwap,
  type SwapProofLog,
} from './swap-proof.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROTOCOLS_DIR = resolve(HERE, '../../../packages/protocols/src');

const ABI_PATHS: Record<EthereumSwapVariant, string> = {
  'uniswap/v2': 'uniswap/abi/v2-pair.json',
  'uniswap/v3': 'uniswap/abi/v3-pool.json',
  'uniswap/v4': 'uniswap/abi/v4-pool-manager.json',
  'pancake/v3': 'pancake/abi/v3-pool.json',
  'metric/omm': 'metric/abi/pool.json',
};

const POOL_ADDR = '0x1111111111111111111111111111111111111111';
const SENDER = '0x2222222222222222222222222222222222222222';
const RECIPIENT = '0x3333333333333333333333333333333333333333';
const V4_POOL_ID = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const BLOCK_HASH = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const TX_HASH_1 = '0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';
const TX_HASH_2 = '0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd';

const encodeSwapLog = (
  variant: EthereumSwapVariant,
  opts: {
    address?: string;
    blockNumber: number;
    txHash: string;
    logIndex: number;
    args: Record<string, unknown>;
  },
): SwapProofLog => {
  const event = ETHEREUM_SWAP_EVENTS[variant];
  const indexedInputs = event.inputs.filter((i) => i.indexed);
  const nonIndexedInputs = event.inputs.filter((i) => !i.indexed);
  const topics = encodeEventTopics({
    abi: [event],
    eventName: 'Swap',
    args: Object.fromEntries(indexedInputs.map((i) => [i.name ?? '', opts.args[i.name ?? '']])),
  });
  const data = encodeAbiParameters(
    nonIndexedInputs,
    nonIndexedInputs.map((i) => opts.args[i.name ?? '']),
  );
  return {
    address: opts.address ?? POOL_ADDR,
    topics: topics as Hex[],
    data,
    blockNumber: `0x${opts.blockNumber.toString(16)}`,
    blockHash: BLOCK_HASH,
    transactionHash: opts.txHash,
    transactionIndex: '0x0',
    logIndex: `0x${opts.logIndex.toString(16)}`,
  };
};

const packInt128Pair = (high: bigint, low: bigint): bigint => {
  const mask = (1n << 128n) - 1n;
  return ((high & mask) << 128n) | (low & mask);
};

const toStored = (swap: ChainSwap, poolId = '1'): StoredSwap => ({
  poolId,
  poolRef: swap.poolRef,
  variant: swap.variant,
  blockNumber: swap.blockNumber,
  blockHash: swap.blockHash,
  txHash: swap.txHash,
  eventIndex: swap.eventIndex,
  eventOrdinal: 0,
  amount0: swap.amount0,
  amount1: swap.amount1,
  sqrtPrice: swap.sqrtPrice,
  tick: swap.tick,
  liquidity: swap.liquidity,
});

describe('ETHEREUM_SWAP_EVENTS', () => {
  it('matches the verified ABI Swap event inputs and selectors for all five Ethereum variants', () => {
    for (const [variant, relPath] of Object.entries(ABI_PATHS) as [EthereumSwapVariant, string][]) {
      const abi = JSON.parse(readFileSync(resolve(PROTOCOLS_DIR, relPath), 'utf8')) as AbiEvent[];
      const verified = abi.find((item) => item.type === 'event' && item.name === 'Swap');
      if (verified === undefined) throw new Error(`${variant} verified Swap event missing`);
      expect(ETHEREUM_SWAP_SELECTORS[variant]).toBe(toEventSelector(verified));
      const declaredInputs = ETHEREUM_SWAP_EVENTS[variant].inputs.map((i) => ({
        name: i.name,
        type: i.type,
        indexed: Boolean(i.indexed),
      }));
      const verifiedInputs = verified.inputs.map((i) => ({
        name: i.name,
        type: i.type,
        indexed: Boolean(i.indexed),
      }));
      expect(declaredInputs).toEqual(verifiedInputs);
    }
  });
});

describe('decodeSwapLog & compareSwaps', () => {
  it('decodes and matches canonical swaps across all five Ethereum variants', () => {
    const v2 = decodeSwapLog(
      'uniswap/v2',
      encodeSwapLog('uniswap/v2', {
        blockNumber: 100,
        txHash: TX_HASH_1,
        logIndex: 1,
        args: { sender: SENDER, amount0In: 500n, amount1In: 0n, amount0Out: 0n, amount1Out: 900n, to: RECIPIENT },
      }),
    );
    expect(v2.amount0).toBe(500n);
    expect(v2.amount1).toBe(-900n);

    const v3 = decodeSwapLog(
      'uniswap/v3',
      encodeSwapLog('uniswap/v3', {
        blockNumber: 101,
        txHash: TX_HASH_1,
        logIndex: 2,
        args: {
          sender: SENDER,
          recipient: RECIPIENT,
          amount0: -1000n,
          amount1: 2000n,
          sqrtPriceX96: 79228162514264337593543950336n,
          liquidity: 500000n,
          tick: -120,
        },
      }),
    );

    const v4 = decodeSwapLog(
      'uniswap/v4',
      encodeSwapLog('uniswap/v4', {
        blockNumber: 102,
        txHash: TX_HASH_1,
        logIndex: 3,
        args: {
          id: V4_POOL_ID,
          sender: SENDER,
          amount0: -300n,
          amount1: 450n,
          sqrtPriceX96: 79228162514264337593543950336n,
          liquidity: 999n,
          tick: 15,
          fee: 3000,
        },
      }),
    );
    expect(v4.poolRef).toBe(V4_POOL_ID);
    expect(v4.amount0).toBe(300n);
    expect(v4.amount1).toBe(-450n);

    const cake = decodeSwapLog(
      'pancake/v3',
      encodeSwapLog('pancake/v3', {
        blockNumber: 103,
        txHash: TX_HASH_1,
        logIndex: 4,
        args: {
          sender: SENDER,
          recipient: RECIPIENT,
          amount0: 700n,
          amount1: -800n,
          sqrtPriceX96: 123456n,
          liquidity: 777n,
          tick: 42,
          protocolFeesToken0: 1n,
          protocolFeesToken1: 0n,
        },
      }),
    );

    const metricValid = decodeSwapLog(
      'metric/omm',
      encodeSwapLog('metric/omm', {
        blockNumber: 104,
        txHash: TX_HASH_1,
        logIndex: 5,
        args: {
          sender: SENDER,
          recipient: RECIPIENT,
          details: 0n,
          amountDeltas: packInt128Pair(250n, -125n),
          platformFees: 0n,
        },
      }),
    );
    expect(metricValid.skippedByRule).toBe(false);
    expect(metricValid.amount0).toBe(250n);
    expect(metricValid.amount1).toBe(-125n);

    const metricOneSided = decodeSwapLog(
      'metric/omm',
      encodeSwapLog('metric/omm', {
        blockNumber: 105,
        txHash: TX_HASH_2,
        logIndex: 0,
        args: {
          sender: SENDER,
          recipient: RECIPIENT,
          details: 0n,
          amountDeltas: packInt128Pair(100n, 0n),
          platformFees: 0n,
        },
      }),
    );
    expect(metricOneSided.skippedByRule).toBe(true);

    const chainSwaps = [v2, v3, v4, cake, metricValid, metricOneSided];
    const storedSwaps = [v2, v3, v4, cake, metricValid].map((s, idx) => toStored(s, String(idx + 1)));
    const report = compareSwaps({ chainSwaps, storedSwaps });
    expect(report).toMatchObject({
      ok: true,
      reason: 'ok',
      nonemptyScope: true,
      chainSwaps: 5,
      storedSwaps: 5,
      matched: 5,
      skippedByRule: 1,
      missing: [],
      extra: [],
      dbDuplicates: [],
      chainDuplicates: [],
      mismatches: [],
    });
  });

  it('fails closed on empty scope', () => {
    const report = compareSwaps({ chainSwaps: [], storedSwaps: [] });
    expect(report.ok).toBe(false);
    expect(report.reason).toBe('empty_scope');
    expect(report.nonemptyScope).toBe(false);
  });

  it('detects missing, extra, and duplicate swaps', () => {
    const swapA = decodeSwapLog(
      'uniswap/v3',
      encodeSwapLog('uniswap/v3', {
        blockNumber: 200,
        txHash: TX_HASH_1,
        logIndex: 1,
        args: {
          sender: SENDER,
          recipient: RECIPIENT,
          amount0: 10n,
          amount1: -20n,
          sqrtPriceX96: 100n,
          liquidity: 50n,
          tick: 1,
        },
      }),
    );
    const swapB = decodeSwapLog(
      'uniswap/v3',
      encodeSwapLog('uniswap/v3', {
        blockNumber: 201,
        txHash: TX_HASH_2,
        logIndex: 2,
        args: {
          sender: SENDER,
          recipient: RECIPIENT,
          amount0: 30n,
          amount1: -40n,
          sqrtPriceX96: 200n,
          liquidity: 60n,
          tick: 2,
        },
      }),
    );

    const storedB = toStored(swapB);
    const report = compareSwaps({
      chainSwaps: [swapA, swapA],
      storedSwaps: [storedB, storedB],
    });

    expect(report.ok).toBe(false);
    expect(report.reason).toBe('diff');
    expect(report.missing).toHaveLength(1);
    expect(report.extra).toHaveLength(1);
    expect(report.chainDuplicates).toHaveLength(1);
    expect(report.dbDuplicates).toHaveLength(1);
  });

  it('detects amount, sqrt_price, tick, and liquidity mismatches', () => {
    const chainSwap = decodeSwapLog(
      'uniswap/v3',
      encodeSwapLog('uniswap/v3', {
        blockNumber: 300,
        txHash: TX_HASH_1,
        logIndex: 0,
        args: {
          sender: SENDER,
          recipient: RECIPIENT,
          amount0: 100n,
          amount1: -200n,
          sqrtPriceX96: 900n,
          liquidity: 800n,
          tick: 10,
        },
      }),
    );
    const badStored: StoredSwap = {
      ...toStored(chainSwap),
      amount0: 101n,
      amount1: -199n,
      sqrtPrice: 901n,
      tick: 11,
      liquidity: 801n,
    };

    const report = compareSwaps({ chainSwaps: [chainSwap], storedSwaps: [badStored] });
    expect(report.ok).toBe(false);
    expect(report.reason).toBe('diff');
    expect(report.mismatches.map((m) => m.field)).toEqual(['amount0', 'amount1', 'sqrt_price', 'tick', 'liquidity']);
  });
});

describe('readOrderedLogRanges', () => {
  it('reads bounded ascending spans and returns logs sorted by block and log index', async () => {
    const ranges: Array<[number, number]> = [];
    const log1 = encodeSwapLog('uniswap/v2', {
      blockNumber: 105,
      txHash: TX_HASH_1,
      logIndex: 3,
      args: { sender: SENDER, amount0In: 1n, amount1In: 0n, amount0Out: 0n, amount1Out: 2n, to: RECIPIENT },
    });
    const log2 = encodeSwapLog('uniswap/v2', {
      blockNumber: 105,
      txHash: TX_HASH_1,
      logIndex: 1,
      args: { sender: SENDER, amount0In: 2n, amount1In: 0n, amount0Out: 0n, amount1Out: 3n, to: RECIPIENT },
    });

    const logs = await readOrderedLogRanges({
      fromBlock: 100,
      toBlock: 125,
      span: 10,
      timeoutMs: 5000,
      fetchLogs: async (from, to) => {
        ranges.push([from, to]);
        return from === 100 ? [log1, log2] : [];
      },
    });

    expect(ranges).toEqual([
      [100, 109],
      [110, 119],
      [120, 125],
    ]);
    expect(logs.map((l) => Number(BigInt(l.logIndex)))).toEqual([1, 3]);
  });

  it('fails closed with ProofTimeoutError when fetchLogs exceeds timeoutMs', async () => {
    await expect(
      readOrderedLogRanges({
        fromBlock: 100,
        toBlock: 109,
        span: 10,
        timeoutMs: 25,
        fetchLogs: () => new Promise((resolvePromise) => setTimeout(() => resolvePromise([]), 200)),
      }),
    ).rejects.toBeInstanceOf(ProofTimeoutError);
  });
});
