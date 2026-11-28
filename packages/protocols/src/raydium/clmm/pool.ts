import type { AccountDecodeError } from '../../decode/account.ts';
import { base58 } from '../../decode/base58.ts';

/** `sha256("account:PoolState")[..8]` of the CLMM program (Anchor's account discriminator). */
const POOL_STATE = Uint8Array.of(0xf7, 0xed, 0xe3, 0xf5, 0xd7, 0xc3, 0xde, 0x46);
const POOL_STATE_SIZE = 1544;
const REWARDS = 3;
const REWARD_SIZE = 169;
const REWARDS_AT = 397;
const REWARD_MINT_AT = 57;
const DYNAMIC_FEE_AT = 1096;
const DYNAMIC_FEE_SIZE = 80;

export type ClmmPool = Readonly<{
  ammConfig: string;
  tokenMint0: string;
  tokenMint1: string;
  tokenVault0: string;
  tokenVault1: string;
  mintDecimals0: number;
  mintDecimals1: number;
  tickSpacing: number;
  liquidity: bigint;
  /** The current price's square root, Q64.64: token 1 per token 0 in base units is its square. */
  sqrtPriceX64: bigint;
  tickCurrent: number;
  protocolFeesToken0: bigint;
  protocolFeesToken1: bigint;
  fundFeesToken0: bigint;
  fundFeesToken1: bigint;
  /** Bit 0 open position, 1 decrease liquidity, 2 collect fee, 3 collect reward, 4 swap: a set bit disables it. */
  status: number;
  /** 0 fees on both tokens, 1 only on token 0, 2 only on token 1. */
  feeOn: number;
  openTime: bigint;
  /** 1,024 bits, one per tick array around the default range: bit `i` is the array at start index `(i - 512) * 60 * tickSpacing`. */
  tickArrayBitmap: readonly bigint[];
  /** True when any of the pool's three reward slots has a mint. */
  hasRewards: boolean;
  /** True when the pool's dynamic fee state (80 bytes) is set: its swap fee is not the config's rate alone. */
  hasDynamicFee: boolean;
}>;

export type ClmmPoolResult =
  | Readonly<{ ok: true; pool: ClmmPool }>
  | Readonly<{ ok: false; error: AccountDecodeError }>;

const fail = (reason: AccountDecodeError['reason'], message: string): ClmmPoolResult => ({
  ok: false,
  error: { reason, message },
});

/** Decodes a CLMM `PoolState` of `program` (a packed layout: no padding between fields); nothing is read in part. */
export function decodeClmmPool(
  account: Readonly<{ owner: string; data: Uint8Array }>,
  program: string,
): ClmmPoolResult {
  if (account.owner !== program) return fail('wrong-owner', 'account is not owned by the program');
  const { data } = account;
  if (data.length < 8 || POOL_STATE.some((byte, i) => data[i] !== byte))
    return fail('unknown-account', 'not a PoolState');
  if (data.length !== POOL_STATE_SIZE)
    return fail('malformed-data', `PoolState is ${POOL_STATE_SIZE} bytes, got ${data.length}`);
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const key = (at: number) => base58(data.subarray(at, at + 32));
  const u64 = (at: number) => v.getBigUint64(at, true);
  const u128 = (at: number) => u64(at) | (u64(at + 8) << 64n);
  const tickSpacing = v.getUint16(235, true);
  if (tickSpacing === 0) return fail('malformed-data', 'tick spacing must be positive');
  const feeOn = v.getUint8(390);
  if (feeOn > 2) return fail('malformed-data', 'fee mode out of range');
  const hasRewards = Array.from({ length: REWARDS }, (_, i) => REWARDS_AT + i * REWARD_SIZE + REWARD_MINT_AT).some(
    (at) => data.subarray(at, at + 32).some((byte) => byte !== 0),
  );
  return {
    ok: true,
    pool: {
      ammConfig: key(9),
      tokenMint0: key(73),
      tokenMint1: key(105),
      tokenVault0: key(137),
      tokenVault1: key(169),
      mintDecimals0: v.getUint8(233),
      mintDecimals1: v.getUint8(234),
      tickSpacing,
      liquidity: u128(237),
      sqrtPriceX64: u128(253),
      tickCurrent: v.getInt32(269, true),
      protocolFeesToken0: u64(309),
      protocolFeesToken1: u64(317),
      fundFeesToken0: u64(1064),
      fundFeesToken1: u64(1072),
      status: v.getUint8(389),
      feeOn,
      openTime: u64(1080),
      tickArrayBitmap: Array.from({ length: 16 }, (_, i) => u64(904 + i * 8)),
      hasRewards,
      hasDynamicFee: data.subarray(DYNAMIC_FEE_AT, DYNAMIC_FEE_AT + DYNAMIC_FEE_SIZE).some((byte) => byte !== 0),
    },
  };
}
