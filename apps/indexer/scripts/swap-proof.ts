import { type AbiEvent, decodeEventLog, type Hex, parseAbiItem, toEventSelector } from 'viem';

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
  emitter: string;
  poolRef: string;
  blockNumber: bigint;
  blockHash: string;
  txHash: string;
  txIndex: number;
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
  poolManager: string | null;
  variant: EthereumSwapVariant;
  blockNumber: bigint;
  blockHash: string;
  txHash: string;
  txIndex: number;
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
  field:
    | 'block_hash'
    | 'variant'
    | 'pool_ref'
    | 'pool_manager'
    | 'event_ordinal'
    | 'amount0'
    | 'amount1'
    | 'sqrt_price'
    | 'tick'
    | 'liquidity';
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
const MAX_SAMPLES = 50;
const MASK_128 = (1n << 128n) - 1n;
const SIGN_128 = 1n << 127n;
const MOD_128 = 1n << 128n;
const TICK_VARIANTS = new Set<EthereumSwapVariant>(['uniswap/v3', 'uniswap/v4', 'pancake/v3']);

/** Independently declared Swap event ABI inputs from public contract sources, keyed by `<protocol>/<variant>`. */
export const ETHEREUM_SWAP_EVENTS: Record<EthereumSwapVariant, AbiEvent> = {
  'uniswap/v2': parseAbiItem(
    'event Swap(address indexed sender, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out, address indexed to)',
  ),
  'uniswap/v3': parseAbiItem(
    'event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)',
  ),
  'uniswap/v4': parseAbiItem(
    'event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)',
  ),
  'pancake/v3': parseAbiItem(
    'event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint128 protocolFeesToken0, uint128 protocolFeesToken1)',
  ),
  'metric/omm': parseAbiItem(
    'event Swap(address indexed sender, address indexed recipient, uint256 details, uint256 amountDeltas, uint256 platformFees)',
  ),
};

export const ETHEREUM_SWAP_SELECTORS: Record<EthereumSwapVariant, Hex> = {
  'uniswap/v2': toEventSelector(ETHEREUM_SWAP_EVENTS['uniswap/v2']),
  'uniswap/v3': toEventSelector(ETHEREUM_SWAP_EVENTS['uniswap/v3']),
  'uniswap/v4': toEventSelector(ETHEREUM_SWAP_EVENTS['uniswap/v4']),
  'pancake/v3': toEventSelector(ETHEREUM_SWAP_EVENTS['pancake/v3']),
  'metric/omm': toEventSelector(ETHEREUM_SWAP_EVENTS['metric/omm']),
};

const signed128 = (bits: bigint): bigint => (bits >= SIGN_128 ? bits - MOD_128 : bits);
const swapKey = (blockNumber: bigint, txHash: string, txIndex: number, eventIndex: number): string =>
  `${blockNumber}:${txHash.toLowerCase()}:${txIndex}:${eventIndex}`;

/** Decodes one raw Ethereum Swap log using the variant's independently declared ABI event inputs. */
export function decodeSwapLog(variant: EthereumSwapVariant, log: SwapProofLog): ChainSwap {
  const { args } = decodeEventLog({
    abi: [ETHEREUM_SWAP_EVENTS[variant]],
    data: log.data as Hex,
    topics: log.topics as [Hex, ...Hex[]],
    strict: true,
  }) as { args: Record<string, unknown> };
  const emitter = log.address.toLowerCase();
  const base = {
    variant,
    emitter,
    poolRef: emitter,
    blockNumber: BigInt(log.blockNumber),
    blockHash: log.blockHash.toLowerCase(),
    txHash: log.transactionHash.toLowerCase(),
    txIndex: Number(BigInt(log.transactionIndex)),
    eventIndex: Number(BigInt(log.logIndex)),
  };

  if (variant === 'uniswap/v2') {
    return {
      ...base,
      amount0: (args.amount0In as bigint) - (args.amount0Out as bigint),
      amount1: (args.amount1In as bigint) - (args.amount1Out as bigint),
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
    return { ...base, amount0, amount1, sqrtPrice: null, tick: null, liquidity: null, skippedByRule };
  }

  const raw0 = args.amount0 as bigint;
  const raw1 = args.amount1 as bigint;
  // Uniswap v4 PoolManager emits the swapper's balance delta; canonical storage uses the pool's perspective.
  const isV4 = variant === 'uniswap/v4';
  return {
    ...base,
    poolRef: isV4 ? String(args.id).toLowerCase() : base.poolRef,
    amount0: isV4 ? -raw0 : raw0,
    amount1: isV4 ? -raw1 : raw1,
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
    const key = swapKey(swap.blockNumber, swap.txHash, swap.txIndex, swap.eventIndex);
    if (chainMap.has(key)) chainDuplicates.push(key);
    else chainMap.set(key, swap);
  }

  const storedMap = new Map<string, StoredSwap>();
  const dbDuplicates: string[] = [];
  for (const row of input.storedSwaps) {
    const key = swapKey(row.blockNumber, row.txHash, row.txIndex, row.eventIndex);
    if (storedMap.has(key)) dbDuplicates.push(key);
    else storedMap.set(key, row);
  }

  const missing: string[] = [];
  const mismatches: SwapMismatch[] = [];
  let matched = 0;
  const pushMismatch = (s: ChainSwap, key: string, field: SwapMismatch['field'], exp: unknown, act: unknown) => {
    if (String(exp) !== String(act)) {
      mismatches.push({
        key,
        poolRef: s.poolRef,
        variant: s.variant,
        field,
        expected: String(exp),
        actual: String(act),
      });
    }
  };

  for (const [key, chainSwap] of chainMap) {
    const stored = storedMap.get(key);
    if (stored === undefined) {
      missing.push(`${key} (${chainSwap.variant} ${chainSwap.poolRef})`);
      continue;
    }
    matched++;
    if (stored.eventOrdinal !== chainSwap.eventIndex + 1 && stored.eventOrdinal !== 0) {
      pushMismatch(chainSwap, key, 'event_ordinal', `${chainSwap.eventIndex + 1} | 0`, stored.eventOrdinal);
    }
    pushMismatch(chainSwap, key, 'block_hash', chainSwap.blockHash, stored.blockHash.toLowerCase());
    pushMismatch(chainSwap, key, 'variant', chainSwap.variant, stored.variant);
    pushMismatch(chainSwap, key, 'pool_ref', chainSwap.poolRef, stored.poolRef.toLowerCase());
    if (chainSwap.variant === 'uniswap/v4' || stored.variant === 'uniswap/v4') {
      const expectedManager = chainSwap.variant === 'uniswap/v4' ? chainSwap.emitter : 'null';
      pushMismatch(chainSwap, key, 'pool_manager', expectedManager, stored.poolManager?.toLowerCase() ?? 'null');
    } else if (stored.poolManager !== null) {
      pushMismatch(chainSwap, key, 'pool_manager', 'null', stored.poolManager.toLowerCase());
    }
    pushMismatch(chainSwap, key, 'amount0', chainSwap.amount0, stored.amount0);
    pushMismatch(chainSwap, key, 'amount1', chainSwap.amount1, stored.amount1);
    if (TICK_VARIANTS.has(chainSwap.variant)) {
      pushMismatch(chainSwap, key, 'sqrt_price', chainSwap.sqrtPrice, stored.sqrtPrice);
      pushMismatch(chainSwap, key, 'tick', chainSwap.tick, stored.tick);
      pushMismatch(chainSwap, key, 'liquidity', chainSwap.liquidity, stored.liquidity);
    }
  }

  const extra = [...storedMap]
    .filter(([key]) => !chainMap.has(key))
    .map(([key, s]) => `${key} (${s.variant} ${s.poolRef})`);

  const nonemptyScope = chainMap.size > 0 || storedMap.size > 0;
  const hasDiff = missing.length + extra.length + dbDuplicates.length + chainDuplicates.length + mismatches.length > 0;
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
    missing: missing.slice(0, MAX_SAMPLES),
    extra: extra.slice(0, MAX_SAMPLES),
    dbDuplicates: dbDuplicates.slice(0, MAX_SAMPLES),
    chainDuplicates: chainDuplicates.slice(0, MAX_SAMPLES),
    mismatches: mismatches.slice(0, MAX_SAMPLES),
  };
}

/** Races `work()` against the remaining `deadlineMs` budget and throws `ProofTimeoutError` on expiry. */
export async function withDeadline<T>(
  deadlineMs: number,
  timeoutMs: number,
  work: () => Promise<T>,
  now: () => number = Date.now,
): Promise<T> {
  const remaining = deadlineMs - now();
  if (remaining <= 0) throw new ProofTimeoutError(timeoutMs);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ProofTimeoutError(timeoutMs)), remaining);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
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
  if (!Number.isSafeInteger(input.fromBlock) || input.fromBlock < 0) throw new RangeError('invalid fromBlock');
  if (!Number.isSafeInteger(input.toBlock) || input.toBlock < input.fromBlock)
    throw new RangeError('toBlock < fromBlock');
  if (!Number.isSafeInteger(input.span) || input.span < 1 || input.span > MAX_SPAN)
    throw new RangeError('invalid span');
  if (!Number.isFinite(input.timeoutMs) || input.timeoutMs <= 0) throw new RangeError('timeoutMs must be positive');

  const now = input.now ?? Date.now;
  const deadline = now() + input.timeoutMs;
  const collected: SwapProofLog[] = [];

  for (let start = input.fromBlock; start <= input.toBlock; start += input.span) {
    const end = Math.min(input.toBlock, start + input.span - 1);
    const logs = await withDeadline(deadline, input.timeoutMs, () => input.fetchLogs(start, end), now);
    for (const log of logs) {
      const block = Number(BigInt(log.blockNumber));
      if (block < start || block > end) throw new RangeError(`log block ${block} outside [${start}, ${end}]`);
      collected.push(log);
    }
  }

  return collected.sort((a, b) => {
    const d = Number(BigInt(a.blockNumber) - BigInt(b.blockNumber));
    return d !== 0 ? d : Number(BigInt(a.logIndex) - BigInt(b.logIndex));
  });
}
