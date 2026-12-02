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

const PROTOCOLS = resolve(dirname(fileURLToPath(import.meta.url)), '../../../packages/protocols/src');
const ABI_PATHS: Record<EthereumSwapVariant, string> = {
  'uniswap/v2': 'uniswap/abi/v2-pair.json',
  'uniswap/v3': 'uniswap/abi/v3-pool.json',
  'uniswap/v4': 'uniswap/abi/v4-pool-manager.json',
  'pancake/v3': 'pancake/abi/v3-pool.json',
  'metric/omm': 'metric/abi/pool.json',
};

const POOL = '0x1111111111111111111111111111111111111111';
const SENDER = '0x2222222222222222222222222222222222222222';
const RECIPIENT = '0x3333333333333333333333333333333333333333';
const V4_ID = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const BLOCK_HASH = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const TX1 = '0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';
const TX2 = '0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd';

const makeLog = (
  variant: EthereumSwapVariant,
  blockNumber: number,
  txHash: string,
  logIndex: number,
  args: Record<string, unknown>,
): SwapProofLog => {
  const event = ETHEREUM_SWAP_EVENTS[variant];
  const indexed = event.inputs.filter((i) => i.indexed);
  const nonIndexed = event.inputs.filter((i) => !i.indexed);
  return {
    address: POOL,
    topics: encodeEventTopics({
      abi: [event],
      eventName: 'Swap',
      args: Object.fromEntries(indexed.map((i) => [i.name ?? '', args[i.name ?? '']])),
    }) as Hex[],
    data: encodeAbiParameters(
      nonIndexed,
      nonIndexed.map((i) => args[i.name ?? '']),
    ),
    blockNumber: `0x${blockNumber.toString(16)}`,
    blockHash: BLOCK_HASH,
    transactionHash: txHash,
    transactionIndex: '0x0',
    logIndex: `0x${logIndex.toString(16)}`,
  };
};

const packInt128Pair = (high: bigint, low: bigint): bigint => {
  const mask = (1n << 128n) - 1n;
  return ((high & mask) << 128n) | (low & mask);
};

const toStored = (s: ChainSwap, poolId = '1'): StoredSwap => ({
  poolId,
  poolRef: s.poolRef,
  variant: s.variant,
  blockNumber: s.blockNumber,
  blockHash: s.blockHash,
  txHash: s.txHash,
  eventIndex: s.eventIndex,
  eventOrdinal: 0,
  amount0: s.amount0,
  amount1: s.amount1,
  sqrtPrice: s.sqrtPrice,
  tick: s.tick,
  liquidity: s.liquidity,
});

describe('ETHEREUM_SWAP_EVENTS', () => {
  it('matches verified ABI Swap inputs and selectors for all five Ethereum variants', () => {
    for (const [variant, relPath] of Object.entries(ABI_PATHS) as [EthereumSwapVariant, string][]) {
      const abi = JSON.parse(readFileSync(resolve(PROTOCOLS, relPath), 'utf8')) as AbiEvent[];
      const verified = abi.find((item) => item.type === 'event' && item.name === 'Swap');
      if (verified === undefined) throw new Error(`${variant} verified Swap event missing`);
      expect(ETHEREUM_SWAP_SELECTORS[variant]).toBe(toEventSelector(verified));
      expect(ETHEREUM_SWAP_EVENTS[variant].inputs.map((i) => [i.name, i.type, Boolean(i.indexed)])).toEqual(
        verified.inputs.map((i) => [i.name, i.type, Boolean(i.indexed)]),
      );
    }
  });
});

describe('decodeSwapLog & compareSwaps', () => {
  it('decodes and matches canonical swaps across all five Ethereum variants', () => {
    const v2 = decodeSwapLog(
      'uniswap/v2',
      makeLog('uniswap/v2', 100, TX1, 1, {
        sender: SENDER,
        amount0In: 500n,
        amount1In: 0n,
        amount0Out: 0n,
        amount1Out: 900n,
        to: RECIPIENT,
      }),
    );
    const v3 = decodeSwapLog(
      'uniswap/v3',
      makeLog('uniswap/v3', 101, TX1, 2, {
        sender: SENDER,
        recipient: RECIPIENT,
        amount0: -1000n,
        amount1: 2000n,
        sqrtPriceX96: 79228162514264337593543950336n,
        liquidity: 500000n,
        tick: -120,
      }),
    );
    const v4 = decodeSwapLog(
      'uniswap/v4',
      makeLog('uniswap/v4', 102, TX1, 3, {
        id: V4_ID,
        sender: SENDER,
        amount0: -300n,
        amount1: 450n,
        sqrtPriceX96: 79228162514264337593543950336n,
        liquidity: 999n,
        tick: 15,
        fee: 3000,
      }),
    );
    expect(v4.poolRef).toBe(V4_ID);
    expect([v4.amount0, v4.amount1]).toEqual([300n, -450n]);

    const cake = decodeSwapLog(
      'pancake/v3',
      makeLog('pancake/v3', 103, TX1, 4, {
        sender: SENDER,
        recipient: RECIPIENT,
        amount0: 700n,
        amount1: -800n,
        sqrtPriceX96: 123456n,
        liquidity: 777n,
        tick: 42,
        protocolFeesToken0: 1n,
        protocolFeesToken1: 0n,
      }),
    );
    const metricOk = decodeSwapLog(
      'metric/omm',
      makeLog('metric/omm', 104, TX1, 5, {
        sender: SENDER,
        recipient: RECIPIENT,
        details: 0n,
        amountDeltas: packInt128Pair(250n, -125n),
        platformFees: 0n,
      }),
    );
    const metricSkip = decodeSwapLog(
      'metric/omm',
      makeLog('metric/omm', 105, TX2, 0, {
        sender: SENDER,
        recipient: RECIPIENT,
        details: 0n,
        amountDeltas: packInt128Pair(100n, 0n),
        platformFees: 0n,
      }),
    );

    const report = compareSwaps({
      chainSwaps: [v2, v3, v4, cake, metricOk, metricSkip],
      storedSwaps: [v2, v3, v4, cake, metricOk].map((s, idx) => toStored(s, String(idx + 1))),
    });
    expect(report).toMatchObject({ ok: true, reason: 'ok', nonemptyScope: true, matched: 5, skippedByRule: 1 });
  });

  it('fails closed on empty scope, missing, extra, duplicates, and field mismatches', () => {
    expect(compareSwaps({ chainSwaps: [], storedSwaps: [] })).toMatchObject({
      ok: false,
      reason: 'empty_scope',
      nonemptyScope: false,
    });

    const swapA = decodeSwapLog(
      'uniswap/v3',
      makeLog('uniswap/v3', 200, TX1, 1, {
        sender: SENDER,
        recipient: RECIPIENT,
        amount0: 10n,
        amount1: -20n,
        sqrtPriceX96: 100n,
        liquidity: 50n,
        tick: 1,
      }),
    );
    const swapB = decodeSwapLog(
      'uniswap/v3',
      makeLog('uniswap/v3', 201, TX2, 2, {
        sender: SENDER,
        recipient: RECIPIENT,
        amount0: 30n,
        amount1: -40n,
        sqrtPriceX96: 200n,
        liquidity: 60n,
        tick: 2,
      }),
    );
    const dupDiff = compareSwaps({ chainSwaps: [swapA, swapA], storedSwaps: [toStored(swapB), toStored(swapB)] });
    expect(dupDiff.ok).toBe(false);
    expect(dupDiff.missing).toHaveLength(1);
    expect(dupDiff.extra).toHaveLength(1);
    expect(dupDiff.chainDuplicates).toHaveLength(1);
    expect(dupDiff.dbDuplicates).toHaveLength(1);

    const badStored: StoredSwap = {
      ...toStored(swapA),
      amount0: 11n,
      amount1: -19n,
      sqrtPrice: 101n,
      tick: 2,
      liquidity: 51n,
    };
    const mismatch = compareSwaps({ chainSwaps: [swapA], storedSwaps: [badStored] });
    expect(mismatch.ok).toBe(false);
    expect(mismatch.mismatches.map((m) => m.field)).toEqual(['amount0', 'amount1', 'sqrt_price', 'tick', 'liquidity']);
  });
});

describe('readOrderedLogRanges', () => {
  it('reads bounded ascending spans, sorts logs, and fails closed on timeout', async () => {
    const ranges: Array<[number, number]> = [];
    const l1 = makeLog('uniswap/v2', 105, TX1, 3, {
      sender: SENDER,
      amount0In: 1n,
      amount1In: 0n,
      amount0Out: 0n,
      amount1Out: 2n,
      to: RECIPIENT,
    });
    const l2 = makeLog('uniswap/v2', 105, TX1, 1, {
      sender: SENDER,
      amount0In: 2n,
      amount1In: 0n,
      amount0Out: 0n,
      amount1Out: 3n,
      to: RECIPIENT,
    });

    const logs = await readOrderedLogRanges({
      fromBlock: 100,
      toBlock: 125,
      span: 10,
      timeoutMs: 5000,
      fetchLogs: async (from, to) => {
        ranges.push([from, to]);
        return from === 100 ? [l1, l2] : [];
      },
    });
    expect(ranges).toEqual([
      [100, 109],
      [110, 119],
      [120, 125],
    ]);
    expect(logs.map((l) => Number(BigInt(l.logIndex)))).toEqual([1, 3]);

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
