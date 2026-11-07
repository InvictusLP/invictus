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
  }>;
  volatilityAccumulator: number;
}>;

export type AccountDecodeError = Readonly<{
  reason: 'wrong-owner' | 'unknown-account' | 'malformed-data';
  message: string;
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
    },
  };
}
