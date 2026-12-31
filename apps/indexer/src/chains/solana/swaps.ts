import { type SolanaTransaction, transactionLogsTruncated } from '@invictus/chains';
import { meteora, raydium } from '@invictus/protocols';

/** The pool kinds whose swaps this reads; each is one program. */
type SolanaVariant = 'dlmm' | 'damm' | 'cpmm' | 'clmm';

/** A pool as the registry holds it. `token0` is the mint of its first token, which only a CPMM swap needs. */
export type SolanaPool = Readonly<{
  key: string;
  variant: SolanaVariant;
  token0: string;
  /** The shares of the trade fee a constant-product pool sets aside, from its config: they are not reserves. */
  fees?: Readonly<{ protocolFeeRate: bigint; fundFeeRate: bigint }>;
}>;

/**
 * One swap of one pool, from the pool's point of view: `amount0` and `amount1` are the pool's balance changes in base
 * units, positive for the token it received. A figure the event does not carry is `null`, never zero.
 */
export type SolanaSwap = Readonly<{
  pool: string;
  signature: string;
  slot: number;
  /** The swap's place among this pool's swaps of the transaction; with the signature it is the swap's identity. */
  ordinal: number;
  amount0: bigint;
  amount1: bigint;
  /** The fee rate in parts per billion when the event states it. */
  feePpb: bigint | null;
  sender: string | null;
  /** Q64.64 for every Solana variant. */
  sqrtPrice: bigint | null;
  tick: number | null;
  liquidity: bigint | null;
  activeBinId: number | null;
  /** The reserves a constant-product swap left, per token; the price of a swap that names no square-root price. */
  reserve0: bigint | null;
  reserve1: bigint | null;
}>;

/** An event that is a swap of the pool but cannot be stored: it is reported, so nothing is dropped silently. */
export type RefusedSwap = Readonly<{ signature: string; ordinal: number; reason: string }>;

export type Extracted = Readonly<{ swaps: readonly SolanaSwap[]; refused: readonly RefusedSwap[] }>;

const program = (variant: SolanaVariant): string => {
  switch (variant) {
    case 'dlmm':
      return meteora.dlmmProgram.address;
    case 'damm':
      return meteora.dammV2Program.address;
    case 'cpmm':
    case 'clmm': {
      const found = raydium.raydiumPrograms.find((candidate) => candidate.variant === variant);
      if (found === undefined) throw new Error(`no ${variant} program is registered`);
      return found.address;
    }
  }
};

/** The 8 bytes Anchor puts before an event it emits through a self call. */
const EVENT_CPI = Uint8Array.of(0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d);
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** The data of the events the program emitted through self calls: the discriminator and the fields. */
function innerEvents(tx: SolanaTransaction, address: string): Uint8Array[] {
  if (tx.inner === null) throw new Error('transaction inner instructions are unavailable');
  return tx.inner.flatMap(({ program: caller, data }) =>
    caller === address && data.length > 8 && EVENT_CPI.every((byte, i) => data[i] === byte) ? [data.subarray(8)] : [],
  );
}

/** The data of the `Program data:` lines written while `address` was the innermost running program. */
function loggedEvents(tx: SolanaTransaction, address: string): Uint8Array[] {
  if (tx.logs === null) throw new Error('transaction logs are unavailable');
  const stack: string[] = [];
  const events: Uint8Array[] = [];
  for (const line of tx.logs) {
    const invoked = /^Program (\w+) invoke \[\d+\]$/.exec(line);
    if (invoked?.[1] !== undefined) stack.push(invoked[1]);
    else if (/^Program \w+ (success|failed)/.test(line)) stack.pop();
    else if (line.startsWith('Program data: ') && stack.at(-1) === address) {
      const text = line.slice('Program data: '.length);
      if (BASE64.test(text)) events.push(new Uint8Array(Buffer.from(text, 'base64')));
    }
  }
  return events;
}

type Mapped = Readonly<{ ok: true; fields: Omit<SolanaSwap, 'pool' | 'signature' | 'slot' | 'ordinal'> }>;
type Refusal = Readonly<{ ok: false; reason: string }>;
const none = {
  feePpb: null,
  sender: null,
  sqrtPrice: null,
  tick: null,
  liquidity: null,
  activeBinId: null,
  reserve0: null,
  reserve1: null,
} as const;

/** Reads the events of one variant, each as a swap of `pool` or `undefined` when it is another pool's or event. */
function read(pool: SolanaPool, tx: SolanaTransaction): readonly (Mapped | Refusal)[] {
  if ((pool.variant === 'cpmm' || pool.variant === 'clmm') && transactionLogsTruncated(tx.logs)) {
    return [{ ok: false, reason: 'transaction logs are truncated' }];
  }
  const address = program(pool.variant);
  const events =
    pool.variant === 'dlmm' || pool.variant === 'damm' ? innerEvents(tx, address) : loggedEvents(tx, address);
  const out: (Mapped | Refusal)[] = [];
  for (const data of events) {
    switch (pool.variant) {
      case 'dlmm': {
        const decoded = meteora.decodeDlmmSwap(data);
        if (!decoded.ok) {
          if (decoded.error.reason === 'malformed-data') out.push({ ok: false, reason: decoded.error.message });
          break;
        }
        const e = decoded.event;
        if (e.pool !== pool.key) break;
        out.push({
          ok: true,
          fields: {
            ...none,
            amount0: e.swapForY ? e.amountIn : -e.amountOut,
            amount1: e.swapForY ? -e.amountOut : e.amountIn,
            feePpb: e.feeRate,
            sender: e.trader,
            activeBinId: e.endBinId,
          },
        });
        break;
      }
      case 'damm': {
        const decoded = meteora.decodeDammSwap(data);
        if (!decoded.ok) {
          if (decoded.error.reason === 'malformed-data') out.push({ ok: false, reason: decoded.error.message });
          break;
        }
        const e = decoded.event;
        if (e.pool !== pool.key) break;
        // A token transfer fee shows as the amounts with and without it differing.
        if (
          e.includedTransferFeeAmountIn !== e.includedFeeInputAmount ||
          e.includedTransferFeeAmountOut !== e.excludedTransferFeeAmountOut
        ) {
          out.push({ ok: false, reason: 'a token transfer fee is not modelled' });
          break;
        }
        // The output vault pays the trader and, when the swap names one, the referral account.
        const paid = e.outputAmount + e.referralFee;
        out.push({
          ok: true,
          fields: {
            ...none,
            amount0: e.aToB ? e.includedFeeInputAmount : -paid,
            amount1: e.aToB ? -paid : e.includedFeeInputAmount,
            sqrtPrice: e.nextSqrtPrice,
          },
        });
        break;
      }
      case 'cpmm': {
        const decoded = raydium.decodeCpmmSwap(data);
        if (!decoded.ok) {
          if (decoded.error.reason === 'malformed-data') out.push({ ok: false, reason: decoded.error.message });
          break;
        }
        const e = decoded.event;
        if (e.pool !== pool.key) break;
        if (e.inputTransferFee !== 0n || e.outputTransferFee !== 0n) {
          out.push({ ok: false, reason: 'a token transfer fee is not modelled' });
          break;
        }
        const zeroForOne = e.inputMint === pool.token0;
        if (!zeroForOne && e.outputMint !== pool.token0) {
          out.push({ ok: false, reason: 'neither mint of the swap is the pool’s first token' });
          break;
        }
        const left = pool.fees && raydium.reservesAfterSwap(e, pool.fees);
        if (left === undefined) {
          out.push({ ok: false, reason: 'the reserves the swap left cannot be derived' });
          break;
        }
        out.push({
          ok: true,
          fields: {
            ...none,
            amount0: zeroForOne ? e.inputAmount : -e.outputAmount,
            amount1: zeroForOne ? -e.outputAmount : e.inputAmount,
            reserve0: zeroForOne ? left.input : left.output,
            reserve1: zeroForOne ? left.output : left.input,
          },
        });
        break;
      }
      case 'clmm': {
        const decoded = raydium.decodeClmmSwap(data);
        if (!decoded.ok) {
          if (decoded.error.reason === 'malformed-data') out.push({ ok: false, reason: decoded.error.message });
          break;
        }
        const e = decoded.event;
        if (e.pool !== pool.key) break;
        if (e.transferFee0 !== 0n || e.transferFee1 !== 0n) {
          out.push({ ok: false, reason: 'a token transfer fee is not modelled' });
          break;
        }
        out.push({
          ok: true,
          fields: {
            ...none,
            amount0: e.zeroForOne ? e.amount0 : -e.amount0,
            amount1: e.zeroForOne ? -e.amount1 : e.amount1,
            sender: e.sender,
            sqrtPrice: e.sqrtPriceX64,
            tick: e.tick,
            liquidity: e.liquidity,
          },
        });
        break;
      }
    }
  }
  return out;
}

/**
 * The swaps of `pool` in one transaction, in the order the program emitted them. A failed transaction has none. The
 * same transaction always gives the same rows, wherever and whenever it is read, which is what makes a replay of the
 * same slots equal the live run.
 */
export function extractSwaps(pool: SolanaPool, signature: string, tx: SolanaTransaction): Extracted {
  if (tx.failed) return { swaps: [], refused: [] };
  const swaps: SolanaSwap[] = [];
  const refused: RefusedSwap[] = [];
  read(pool, tx).forEach((result, ordinal) => {
    if (result.ok) swaps.push({ pool: pool.key, signature, slot: tx.slot, ordinal, ...result.fields });
    else refused.push({ signature, ordinal, reason: result.reason });
  });
  return { swaps, refused };
}
