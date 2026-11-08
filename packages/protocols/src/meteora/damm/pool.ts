import type { AccountDecodeError } from '../../decode/account.ts';
import { base58 } from '../../decode/base58.ts';

/** `sha256("account:Pool")[..8]` of the program (Anchor's account discriminator). */
const POOL = Uint8Array.of(0xf1, 0x9a, 0x6d, 0x04, 0x11, 0xb1, 0x6d, 0xbc);
const POOL_SIZE = 1112;

export type DammPool = Readonly<{
  tokenAMint: string;
  tokenBMint: string;
  tokenAVault: string;
  tokenBVault: string;
  /** Liquidity of the pool's price range, Q64.64 square-root prices below. */
  liquidity: bigint;
  /** Liquidity locked for good, counted in `liquidity`. */
  permanentLockLiquidity: bigint;
  sqrtMinPrice: bigint;
  sqrtMaxPrice: bigint;
  sqrtPrice: bigint;
  /** The slot or timestamp (by `activationType`) from which the pool trades. */
  activationPoint: bigint;
  /** 0 slot, 1 timestamp. */
  activationType: number;
  /** 0 enabled, 1 disabled. */
  poolStatus: number;
  /** 0 the classic token program; anything else carries rules this package does not model. */
  tokenAFlag: number;
  tokenBFlag: number;
  /** 0 fee on the output token, 1 only token B, 2 compounding (constant product, no price range). */
  collectFeeMode: number;
  poolType: number;
  /** 0 caps the trade fee at 50%, 1 at 99%. */
  feeVersion: number;
  /** Token amounts the pool tracks itself; `layoutVersion` 0 pools do not track them. */
  tokenAAmount: bigint;
  tokenBAmount: bigint;
  layoutVersion: number;
  /** Fees held in the vaults for the protocol, in base units. */
  protocolAFee: bigint;
  protocolBFee: bigint;
  fee: Readonly<{
    cliffFeeNumerator: bigint;
    /** 0 time scheduler linear, 1 time scheduler exponential, other modes are not scheduled by time. */
    baseFeeMode: number;
    numberOfPeriod: number;
    periodFrequency: bigint;
    reductionFactor: bigint;
    /** Percent of the trade fee that goes to the protocol. */
    protocolFeePercent: number;
    referralFeePercent: number;
    compoundingFeeBps: number;
    /** True when the pool adds a volatility fee to its base fee. */
    dynamicFee: boolean;
  }>;
}>;

export type DammPoolResult =
  | Readonly<{ ok: true; pool: DammPool }>
  | Readonly<{ ok: false; error: AccountDecodeError }>;

const fail = (reason: AccountDecodeError['reason'], message: string): DammPoolResult => ({
  ok: false,
  error: { reason, message },
});

/**
 * Decodes a `Pool` account of `program`. The owner, the discriminator and the exact length are all checked; an account
 * that fails any of them is refused, never read in part.
 */
export function decodeDammPool(
  account: Readonly<{ owner: string; data: Uint8Array }>,
  program: string,
): DammPoolResult {
  if (account.owner !== program) return fail('wrong-owner', 'account is not owned by the program');
  const { data } = account;
  if (data.length < 8 || POOL.some((byte, i) => data[i] !== byte)) return fail('unknown-account', 'not a Pool');
  if (data.length !== POOL_SIZE) return fail('malformed-data', `Pool is ${POOL_SIZE} bytes, got ${data.length}`);
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const key = (at: number) => base58(data.subarray(at, at + 32));
  const u64 = (at: number) => v.getBigUint64(at, true);
  const u128 = (at: number) => u64(at) | (u64(at + 8) << 64n);
  return {
    ok: true,
    pool: {
      tokenAMint: key(168),
      tokenBMint: key(200),
      tokenAVault: key(232),
      tokenBVault: key(264),
      liquidity: u128(360),
      permanentLockLiquidity: u128(552),
      sqrtMinPrice: u128(424),
      sqrtMaxPrice: u128(440),
      sqrtPrice: u128(456),
      activationPoint: u64(472),
      activationType: data[480] as number,
      poolStatus: data[481] as number,
      tokenAFlag: data[482] as number,
      tokenBFlag: data[483] as number,
      collectFeeMode: data[484] as number,
      poolType: data[485] as number,
      feeVersion: data[486] as number,
      tokenAAmount: u64(680),
      tokenBAmount: u64(688),
      layoutVersion: data[696] as number,
      protocolAFee: u64(392),
      protocolBFee: u64(400),
      fee: {
        cliffFeeNumerator: u64(8),
        baseFeeMode: data[16] as number,
        numberOfPeriod: v.getUint16(22, true),
        periodFrequency: u64(24),
        reductionFactor: u64(32),
        protocolFeePercent: data[48] as number,
        referralFeePercent: data[50] as number,
        compoundingFeeBps: v.getUint16(54, true),
        dynamicFee: data[56] !== 0,
      },
    },
  };
}
