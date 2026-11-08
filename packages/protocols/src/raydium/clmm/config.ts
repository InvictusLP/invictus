import type { AccountDecodeError } from '../../decode/account.ts';

/** `sha256("account:AmmConfig")[..8]` of the CLMM program (Anchor's account discriminator). */
const AMM_CONFIG = Uint8Array.of(0xda, 0xf4, 0x21, 0x68, 0xcb, 0xcb, 0x2b, 0x6f);
const AMM_CONFIG_SIZE = 117;

/** Fee rates are parts per 1,000,000 of the input. */
export type ClmmConfig = Readonly<{
  protocolFeeRate: number;
  tradeFeeRate: number;
  tickSpacing: number;
  fundFeeRate: number;
}>;

export type ClmmConfigResult =
  | Readonly<{ ok: true; config: ClmmConfig }>
  | Readonly<{ ok: false; error: AccountDecodeError }>;

/** Decodes an `AmmConfig` of `program`. */
export function decodeClmmConfig(
  account: Readonly<{ owner: string; data: Uint8Array }>,
  program: string,
): ClmmConfigResult {
  const { data } = account;
  const error = (reason: AccountDecodeError['reason'], message: string): ClmmConfigResult => ({
    ok: false,
    error: { reason, message },
  });
  if (account.owner !== program) return error('wrong-owner', 'account is not owned by the program');
  if (data.length < 8 || AMM_CONFIG.some((byte, i) => data[i] !== byte))
    return error('unknown-account', 'not an AmmConfig');
  if (data.length !== AMM_CONFIG_SIZE)
    return error('malformed-data', `AmmConfig is ${AMM_CONFIG_SIZE} bytes, got ${data.length}`);
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return {
    ok: true,
    config: {
      protocolFeeRate: v.getUint32(43, true),
      tradeFeeRate: v.getUint32(47, true),
      tickSpacing: v.getUint16(51, true),
      fundFeeRate: v.getUint32(53, true),
    },
  };
}
