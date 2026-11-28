import type { AccountDecodeError } from '../../decode/account.ts';
import { base58 } from '../../decode/base58.ts';

/** The first 8 bytes of a `LbPair` account (Anchor: sha256("account:LbPair")[..8]), from the program's IDL. */
const LB_PAIR = Uint8Array.of(33, 11, 49, 98, 181, 101, 177, 13);
const LB_PAIR_SIZE = 904;

export type LbPair = Readonly<{
  activeId: number;
  binStep: number;
  /** 0 is enabled. */
  status: number;
  tokenXMint: string;
  tokenYMint: string;
  reserveX: string;
  reserveY: string;
  oracle: string;
  /** 0 permissionless, 1 permission, 2 customizable permissionless, 3 permissionless v2. */
  pairType: number;
  /** 0 slot, 1 timestamp: what `activationPoint` is counted in. */
  activationType: number;
  activationPoint: bigint;
  /** True when any of the pool's reward slots has a mint. */
  hasRewards: boolean;
  /** 0 is the classic token program; anything else carries transfer fees this package does not model. */
  tokenXProgramFlag: number;
  tokenYProgramFlag: number;
  volatilityReference: number;
  indexReference: number;
  lastUpdateTimestamp: bigint;
  /** Protocol fees held in the pool, in base units. */
  protocolFeeX: bigint;
  protocolFeeY: bigint;
  parameters: Readonly<{
    baseFactor: number;
    filterPeriod: number;
    decayPeriod: number;
    reductionFactor: number;
    variableFeeControl: number;
    maxVolatilityAccumulator: number;
    minBinId: number;
    maxBinId: number;
    protocolShare: number;
    baseFeePowerFactor: number;
    /** 0 undetermined, 1 liquidity mining, 2 limit order. */
    functionType: number;
    /** 0 fee on the input token, 1 only on token Y. */
    collectFeeMode: number;
  }>;
  volatilityAccumulator: number;
  /** 1,024 bits, one per bin array around the default range: bit `i` is the array of index `i - 512`. */
  binArrayBitmap: readonly bigint[];
}>;

export type LbPairResult = Readonly<{ ok: true; pair: LbPair }> | Readonly<{ ok: false; error: AccountDecodeError }>;

const fail = (reason: AccountDecodeError['reason'], message: string): LbPairResult => ({
  ok: false,
  error: { reason, message },
});

/**
 * Decodes a `LbPair` account of `program`. The owner, the discriminator and the exact length are all checked; an
 * account that fails any of them is refused, never read in part.
 */
export function decodeLbPair(account: Readonly<{ owner: string; data: Uint8Array }>, program: string): LbPairResult {
  if (account.owner !== program) return fail('wrong-owner', 'account is not owned by the program');
  const { data } = account;
  if (data.length < 8 || LB_PAIR.some((byte, i) => data[i] !== byte)) return fail('unknown-account', 'not a LbPair');
  if (data.length !== LB_PAIR_SIZE)
    return fail('malformed-data', `LbPair is ${LB_PAIR_SIZE} bytes, got ${data.length}`);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const key = (at: number) => base58(data.subarray(at, at + 32));
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const i32 = (at: number) => view.getInt32(at, true);
  return {
    ok: true,
    pair: {
      parameters: {
        baseFactor: u16(8),
        filterPeriod: u16(10),
        decayPeriod: u16(12),
        reductionFactor: u16(14),
        variableFeeControl: u32(16),
        maxVolatilityAccumulator: u32(20),
        minBinId: i32(24),
        maxBinId: i32(28),
        protocolShare: u16(32),
        baseFeePowerFactor: view.getUint8(34),
        functionType: view.getUint8(35),
        collectFeeMode: view.getUint8(36),
      },
      volatilityAccumulator: u32(40),
      activeId: i32(76),
      binStep: u16(80),
      status: view.getUint8(82),
      tokenXMint: key(88),
      tokenYMint: key(120),
      reserveX: key(152),
      reserveY: key(184),
      protocolFeeX: view.getBigUint64(216, true),
      protocolFeeY: view.getBigUint64(224, true),
      oracle: key(552),
      pairType: view.getUint8(75),
      activationType: view.getUint8(86),
      activationPoint: view.getBigUint64(816, true),
      hasRewards: [0, 1].some((slot) =>
        data.subarray(264 + slot * 144, 264 + slot * 144 + 32).some((byte) => byte !== 0),
      ),
      tokenXProgramFlag: view.getUint8(880),
      tokenYProgramFlag: view.getUint8(881),
      binArrayBitmap: Array.from({ length: 16 }, (_, i) => view.getBigUint64(584 + i * 8, true)),
      volatilityReference: u32(44),
      indexReference: i32(48),
      lastUpdateTimestamp: view.getBigInt64(56, true),
    },
  };
}
