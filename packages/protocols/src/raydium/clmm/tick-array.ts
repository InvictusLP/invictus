import type { AccountDecodeError } from '../../decode/account.ts';
import { base58 } from '../../decode/base58.ts';

/** `sha256("account:TickArrayState")[..8]` of the CLMM program (Anchor's account discriminator). */
const TICK_ARRAY_STATE = Uint8Array.of(0xc0, 0x9b, 0x55, 0xcd, 0x31, 0xf9, 0x81, 0x2a);
const TICK_ARRAY_SIZE = 10_240;
/** Ticks per array: an array starts at a multiple of `TICKS_PER_ARRAY * tickSpacing`. */
export const TICKS_PER_ARRAY = 60;
const TICKS_AT = 44;
const TICK_SIZE = 168;
const LIQUIDITY_GROSS_AT = 20;
const ORDERS_AT = 124;
const PART_FILLED_AT = 132;

/** A tick some position or limit order references; empty ticks of the array are left out. */
export type InitializedTick = Readonly<{
  tick: number;
  /** Liquidity added when the tick is crossed left to right, subtracted right to left. */
  liquidityNet: bigint;
  liquidityGross: bigint;
  /** True when limit orders rest on the tick: crossing it fills them, which this package does not model. */
  hasLimitOrders: boolean;
}>;

export type TickArray = Readonly<{
  pool: string;
  startTickIndex: number;
  /** In ascending tick order. */
  ticks: readonly InitializedTick[];
}>;

export type TickArrayResult =
  | Readonly<{ ok: true; tickArray: TickArray }>
  | Readonly<{ ok: false; error: AccountDecodeError }>;

const fail = (reason: AccountDecodeError['reason'], message: string): TickArrayResult => ({
  ok: false,
  error: { reason, message },
});

/** The start index of the array that holds `tick` (floor division, as the program computes it). */
export function tickArrayStart(tick: number, tickSpacing: number): number {
  const span = TICKS_PER_ARRAY * tickSpacing;
  return Math.floor(tick / span) * span;
}

/** Decodes a `TickArrayState` of `program` (a packed layout: no padding between fields); nothing is read in part. */
export function decodeTickArray(
  account: Readonly<{ owner: string; data: Uint8Array }>,
  program: string,
  tickSpacing: number,
): TickArrayResult {
  if (account.owner !== program) return fail('wrong-owner', 'account is not owned by the program');
  const { data } = account;
  if (data.length < 8 || TICK_ARRAY_STATE.some((byte, i) => data[i] !== byte))
    return fail('unknown-account', 'not a TickArrayState');
  if (data.length !== TICK_ARRAY_SIZE)
    return fail('malformed-data', `TickArrayState is ${TICK_ARRAY_SIZE} bytes, got ${data.length}`);
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const startTickIndex = v.getInt32(40, true);
  if (tickArrayStart(startTickIndex, tickSpacing) !== startTickIndex)
    return fail('malformed-data', 'start index is not on the tick spacing');
  const u64 = (at: number) => v.getBigUint64(at, true);
  const u128 = (at: number) => u64(at) | (u64(at + 8) << 64n);
  const ticks: InitializedTick[] = [];
  for (let i = 0; i < TICKS_PER_ARRAY; i++) {
    const at = TICKS_AT + i * TICK_SIZE;
    const liquidityGross = u128(at + LIQUIDITY_GROSS_AT);
    const hasLimitOrders = u64(at + ORDERS_AT) > 0n || u64(at + PART_FILLED_AT) > 0n;
    if (liquidityGross === 0n && !hasLimitOrders) continue;
    const tick = startTickIndex + i * tickSpacing;
    if (v.getInt32(at, true) !== tick) return fail('malformed-data', 'tick does not match its slot');
    const net = u128(at + 4);
    ticks.push({ tick, liquidityNet: BigInt.asIntN(128, net), liquidityGross, hasLimitOrders });
  }
  return { ok: true, tickArray: { pool: base58(data.subarray(8, 40)), startTickIndex, ticks } };
}
