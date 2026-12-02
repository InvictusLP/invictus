import { type AbiEvent, decodeEventLog, type Hex, toEventSelector } from 'viem';

export type EthereumSwapVariant = 'uniswap/v2' | 'uniswap/v3' | 'uniswap/v4' | 'pancake/v3' | 'metric/omm';

export type SwapProofLog = Readonly<{
  address: string;
  topics: readonly string[];
  data: string;
  blockNumber: string;
  blockHash: string;
  transactionHash: string;
  transactionIndex: string;
  logIndex: string;
}>;

export type ChainSwap = Readonly<{
  variant: EthereumSwapVariant;
  poolRef: string;
  blockNumber: bigint;
  blockHash: string;
  txHash: string;
  eventIndex: number;
  amount0: bigint;
  amount1: bigint;
  sqrtPrice: bigint | null;
  tick: number | null;
  liquidity: bigint | null;
  skippedByRule: boolean;
}>;

export type StoredSwap = Readonly<{
  poolId: string;
  poolRef: string;
  variant: EthereumSwapVariant;
  blockNumber: bigint;
  blockHash: string;
  txHash: string;
  eventIndex: number;
  eventOrdinal: number;
  amount0: bigint;
  amount1: bigint;
  sqrtPrice: bigint | null;
  tick: number | null;
  liquidity: bigint | null;
}>;

export type SwapMismatch = Readonly<{
  key: string;
  poolRef: string;
  variant: EthereumSwapVariant;
  field: 'amount0' | 'amount1' | 'sqrt_price' | 'tick' | 'liquidity';
  expected: string;
  actual: string;
}>;

export type SwapProofReport = Readonly<{
  ok: boolean;
  reason: 'ok' | 'empty_scope' | 'diff';
  nonemptyScope: boolean;
  chainSwaps: number;
  storedSwaps: number;
  matched: number;
  skippedByRule: number;
  missing: readonly string[];
  extra: readonly string[];
  dbDuplicates: readonly string[];
  chainDuplicates: readonly string[];
  mismatches: readonly SwapMismatch[];
}>;

export class ProofTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`check-run timed out after ${timeoutMs}ms`);
    this.name = 'ProofTimeoutError';
  }
}

export const MAX_SPAN = 1000;
const MAX_REPORT_SAMPLES = 50;
const MASK_128 = (1n << 128n) - 1n;
const SIGN_128 = 1n << 127n;
const MOD_128 = 1n << 128n;

const TICK_VARIANTS = new Set<EthereumSwapVariant>(['uniswap/v3', 'uniswap/v4', 'pancake/v3']);

/** Independently declared Swap event ABI inputs from public contract sources, keyed by `<protocol>/<variant>`. */
export const ETHEREUM_SWAP_EVENTS: Record<EthereumSwapVariant, AbiEvent> = {
  'uniswap/v2': {
    name: 'Swap',
    type: 'event',
    anonymous: false,
    inputs: [
      { name: 'sender', type: 'address', indexed: true },
      { name: 'amount0In', type: 'uint256', indexed: false },
      { name: 'amount1In', type: 'uint256', indexed: false },
      { name: 'amount0Out', type: 'uint256', indexed: false },
      { name: 'amount1Out', type: 'uint256', indexed: false },
      { name: 'to', type: 'address', indexed: true },
    ],
  },
  'uniswap/v3': {
    name: 'Swap',
    type: 'event',
    anonymous: false,
    inputs: [
      { name: 'sender', type: 'address', indexed: true },
      { name: 'recipient', type: 'address', indexed: true },
      { name: 'amount0', type: 'int256', indexed: false },
      { name: 'amount1', type: 'int256', indexed: false },
      { name: 'sqrtPriceX96', type: 'uint160', indexed: false },
      { name: 'liquidity', type: 'uint128', indexed: false },
      { name: 'tick', type: 'int24', indexed: false },
    ],
  },
  'uniswap/v4': {
    name: 'Swap',
    type: 'event',
    anonymous: false,
    inputs: [
      { name: 'id', type: 'bytes32', indexed: true },
      { name: 'sender', type: 'address', indexed: true },
      { name: 'amount0', type: 'int128', indexed: false },
      { name: 'amount1', type: 'int128', indexed: false },
      { name: 'sqrtPriceX96', type: 'uint160', indexed: false },
      { name: 'liquidity', type: 'uint128', indexed: false },
      { name: 'tick', type: 'int24', indexed: false },
      { name: 'fee', type: 'uint24', indexed: false },
    ],
  },
  'pancake/v3': {
    name: 'Swap',
    type: 'event',
    anonymous: false,
    inputs: [
      { name: 'sender', type: 'address', indexed: true },
      { name: 'recipient', type: 'address', indexed: true },
      { name: 'amount0', type: 'int256', indexed: false },
      { name: 'amount1', type: 'int256', indexed: false },
      { name: 'sqrtPriceX96', type: 'uint160', indexed: false },
      { name: 'liquidity', type: 'uint128', indexed: false },
      { name: 'tick', type: 'int24', indexed: false },
      { name: 'protocolFeesToken0', type: 'uint128', indexed: false },
      { name: 'protocolFeesToken1', type: 'uint128', indexed: false },
    ],
  },
  'metric/omm': {
    name: 'Swap',
    type: 'event',
    anonymous: false,
    inputs: [
      { name: 'sender', type: 'address', indexed: true },
      { name: 'recipient', type: 'address', indexed: true },
      { name: 'details', type: 'uint256', indexed: false },
      { name: 'amountDeltas', type: 'uint256', indexed: false },
      { name: 'platformFees', type: 'uint256', indexed: false },
    ],
  },
};

export const ETHEREUM_SWAP_SELECTORS: Record<EthereumSwapVariant, Hex> = {
  'uniswap/v2': toEventSelector(ETHEREUM_SWAP_EVENTS['uniswap/v2']),
  'uniswap/v3': toEventSelector(ETHEREUM_SWAP_EVENTS['uniswap/v3']),
  'uniswap/v4': toEventSelector(ETHEREUM_SWAP_EVENTS['uniswap/v4']),
  'pancake/v3': toEventSelector(ETHEREUM_SWAP_EVENTS['pancake/v3']),
  'metric/omm': toEventSelector(ETHEREUM_SWAP_EVENTS['metric/omm']),
};

const signed128 = (bits: bigint): bigint => (bits >= SIGN_128 ? bits - MOD_128 : bits);

const swapKey = (blockNumber: bigint, txHash: string, eventIndex: number, eventOrdinal = 0): string =>
  `${blockNumber}:${txHash.toLowerCase()}:${eventIndex}:${eventOrdinal}`;

/** Decodes one raw Ethereum Swap log using the variant's independently declared ABI event inputs. */
export function decodeSwapLog(variant: EthereumSwapVariant, log: SwapProofLog): ChainSwap {
  const event = ETHEREUM_SWAP_EVENTS[variant];
  const decoded = decodeEventLog({
    abi: [event],
    data: log.data as Hex,
    topics: log.topics as [Hex, ...Hex[]],
    strict: true,
  });
  const args = decoded.args as Record<string, unknown>;
  const blockNumber = BigInt(log.blockNumber);
  const blockHash = log.blockHash.toLowerCase();
  const txHash = log.transactionHash.toLowerCase();
  const eventIndex = Number(BigInt(log.logIndex));
  const address = log.address.toLowerCase();

  if (variant === 'uniswap/v2') {
    const amount0 = (args.amount0In as bigint) - (args.amount0Out as bigint);
    const amount1 = (args.amount1In as bigint) - (args.amount1Out as bigint);
    return {
      variant,
      poolRef: address,
      blockNumber,
      blockHash,
      txHash,
      eventIndex,
      amount0,
      amount1,
      sqrtPrice: null,
      tick: null,
      liquidity: null,
      skippedByRule: false,
    };
  }

  if (variant === 'metric/omm') {
    const packed = args.amountDeltas as bigint;
    const amount0 = signed128(packed >> 128n);
    const amount1 = signed128(packed & MASK_128);
    // One-sided or zero-amount swaps carry no execution price in Metric omm and are skipped by rule.
    const skippedByRule = amount0 === 0n || amount1 === 0n || amount0 > 0n === amount1 > 0n;
    return {
      variant,
      poolRef: address,
      blockNumber,
      blockHash,
      txHash,
      eventIndex,
      amount0,
      amount1,
      sqrtPrice: null,
      tick: null,
      liquidity: null,
      skippedByRule,
    };
  }

  const rawAmount0 = args.amount0 as bigint;
  const rawAmount1 = args.amount1 as bigint;
  // Uniswap v4 PoolManager emits the swapper's balance delta; canonical storage uses the pool's perspective.
  const isV4 = variant === 'uniswap/v4';
  return {
    variant,
    poolRef: isV4 ? String(args.id).toLowerCase() : address,
    blockNumber,
    blockHash,
    txHash,
    eventIndex,
    amount0: isV4 ? -rawAmount0 : rawAmount0,
    amount1: isV4 ? -rawAmount1 : rawAmount1,
    sqrtPrice: args.sqrtPriceX96 as bigint,
    tick: Number(args.tick),
    liquidity: args.liquidity as bigint,
    skippedByRule: false,
  };
}

/** Compares decoded on-chain swaps against stored canonical rows for keys, duplicates, amounts, and tick state. */
export function compareSwaps(input: {
  chainSwaps: readonly ChainSwap[];
  storedSwaps: readonly StoredSwap[];
  allowEmpty?: boolean;
}): SwapProofReport {
  const chainMap = new Map<string, ChainSwap>();
  const chainDuplicates: string[] = [];
  let skippedByRule = 0;

  for (const swap of input.chainSwaps) {
    if (swap.skippedByRule) {
      skippedByRule++;
      continue;
    }
    const key = swapKey(swap.blockNumber, swap.txHash, swap.eventIndex);
    if (chainMap.has(key)) {
      chainDuplicates.push(key);
    } else {
      chainMap.set(key, swap);
    }
  }

  const storedMap = new Map<string, StoredSwap>();
  const dbDuplicates: string[] = [];
  for (const row of input.storedSwaps) {
    const key = swapKey(row.blockNumber, row.txHash, row.eventIndex, row.eventOrdinal);
    if (storedMap.has(key)) {
      dbDuplicates.push(key);
    } else {
      storedMap.set(key, row);
    }
  }

  const missing: string[] = [];
  const mismatches: SwapMismatch[] = [];
  let matched = 0;

  for (const [key, chainSwap] of chainMap) {
    const stored = storedMap.get(key);
    if (stored === undefined) {
      missing.push(`${key} (${chainSwap.variant} ${chainSwap.poolRef})`);
      continue;
    }
    matched++;
    if (stored.amount0 !== chainSwap.amount0) {
      mismatches.push({
        key,
        poolRef: chainSwap.poolRef,
        variant: chainSwap.variant,
        field: 'amount0',
        expected: chainSwap.amount0.toString(),
        actual: stored.amount0.toString(),
      });
    }
    if (stored.amount1 !== chainSwap.amount1) {
      mismatches.push({
        key,
        poolRef: chainSwap.poolRef,
        variant: chainSwap.variant,
        field: 'amount1',
        expected: chainSwap.amount1.toString(),
        actual: stored.amount1.toString(),
      });
    }
    if (TICK_VARIANTS.has(chainSwap.variant)) {
      if (stored.sqrtPrice !== chainSwap.sqrtPrice) {
        mismatches.push({
          key,
          poolRef: chainSwap.poolRef,
          variant: chainSwap.variant,
          field: 'sqrt_price',
          expected: String(chainSwap.sqrtPrice),
          actual: String(stored.sqrtPrice),
        });
      }
      if (stored.tick !== chainSwap.tick) {
        mismatches.push({
          key,
          poolRef: chainSwap.poolRef,
          variant: chainSwap.variant,
          field: 'tick',
          expected: String(chainSwap.tick),
          actual: String(stored.tick),
        });
      }
      if (stored.liquidity !== chainSwap.liquidity) {
        mismatches.push({
          key,
          poolRef: chainSwap.poolRef,
          variant: chainSwap.variant,
          field: 'liquidity',
          expected: String(chainSwap.liquidity),
          actual: String(stored.liquidity),
        });
      }
    }
  }

  const extra: string[] = [];
  for (const [key, stored] of storedMap) {
    if (!chainMap.has(key)) {
      extra.push(`${key} (${stored.variant} ${stored.poolRef})`);
    }
  }

  const nonemptyScope = chainMap.size > 0 || storedMap.size > 0;
  const hasDiff =
    missing.length > 0 ||
    extra.length > 0 ||
    dbDuplicates.length > 0 ||
    chainDuplicates.length > 0 ||
    mismatches.length > 0;
  const ok = (nonemptyScope || Boolean(input.allowEmpty)) && !hasDiff;
  const reason: SwapProofReport['reason'] = hasDiff
    ? 'diff'
    : !nonemptyScope && !input.allowEmpty
      ? 'empty_scope'
      : 'ok';

  return {
    ok,
    reason,
    nonemptyScope,
    chainSwaps: chainMap.size,
    storedSwaps: storedMap.size,
    matched,
    skippedByRule,
    missing: missing.slice(0, MAX_REPORT_SAMPLES),
    extra: extra.slice(0, MAX_REPORT_SAMPLES),
    dbDuplicates: dbDuplicates.slice(0, MAX_REPORT_SAMPLES),
    chainDuplicates: chainDuplicates.slice(0, MAX_REPORT_SAMPLES),
    mismatches: mismatches.slice(0, MAX_REPORT_SAMPLES),
  };
}

/** Reads logs across `[fromBlock, toBlock]` in ascending bounded spans under a hard timeout budget. */
export async function readOrderedLogRanges(input: {
  fromBlock: number;
  toBlock: number;
  span: number;
  timeoutMs: number;
  now?: () => number;
  fetchLogs: (fromBlock: number, toBlock: number) => Promise<readonly SwapProofLog[]>;
}): Promise<SwapProofLog[]> {
  if (!Number.isSafeInteger(input.fromBlock) || input.fromBlock < 0) {
    throw new RangeError('fromBlock must be a non-negative safe integer');
  }
  if (!Number.isSafeInteger(input.toBlock) || input.toBlock < input.fromBlock) {
    throw new RangeError('toBlock must be >= fromBlock');
  }
  if (!Number.isSafeInteger(input.span) || input.span < 1 || input.span > MAX_SPAN) {
    throw new RangeError(`span must be between 1 and ${MAX_SPAN}`);
  }
  if (!Number.isFinite(input.timeoutMs) || input.timeoutMs <= 0) {
    throw new RangeError('timeoutMs must be positive');
  }

  const now = input.now ?? Date.now;
  const deadline = now() + input.timeoutMs;
  const collected: SwapProofLog[] = [];

  for (let start = input.fromBlock; start <= input.toBlock; start += input.span) {
    const remaining = deadline - now();
    if (remaining <= 0) throw new ProofTimeoutError(input.timeoutMs);

    const end = Math.min(input.toBlock, start + input.span - 1);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const logs = await Promise.race([
      input.fetchLogs(start, end),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ProofTimeoutError(input.timeoutMs)), remaining);
      }),
    ]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });

    for (const log of logs) {
      const block = Number(BigInt(log.blockNumber));
      if (block < start || block > end) {
        throw new RangeError(`RPC returned log at block ${block} outside requested [${start}, ${end}]`);
      }
      collected.push(log);
    }
  }

  collected.sort((a, b) => {
    const blockDiff = Number(BigInt(a.blockNumber) - BigInt(b.blockNumber));
    if (blockDiff !== 0) return blockDiff;
    return Number(BigInt(a.logIndex) - BigInt(b.logIndex));
  });
  return collected;
}
