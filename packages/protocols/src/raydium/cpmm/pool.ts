import type { AccountDecodeError } from '../../decode/account.ts';
import { base58 } from '../../decode/base58.ts';

/** `sha256("account:PoolState")[..8]` and `sha256("account:AmmConfig")[..8]`: Anchor's account discriminators. */
const POOL_STATE = Uint8Array.of(0xf7, 0xed, 0xe3, 0xf5, 0xd7, 0xc3, 0xde, 0x46);
const AMM_CONFIG = Uint8Array.of(0xda, 0xf4, 0x21, 0x68, 0xcb, 0xcb, 0x2b, 0x6f);
const POOL_STATE_SIZE = 637;
const AMM_CONFIG_SIZE = 236;

export type Decoded<T> = Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; error: AccountDecodeError }>;

export type CpmmPool = Readonly<{
  ammConfig: string;
  token0Vault: string;
  token1Vault: string;
  token0Mint: string;
  token1Mint: string;
  token0Program: string;
  token1Program: string;
  /** The pool's oracle account, which a swap names. */
  observationKey: string;
  /** Bit 0 deposit, 1 withdraw, 2 swap: a set bit disables that action. */
  status: number;
  lpSupply: bigint;
  /** Fees held in the vaults that are not the pool's reserves, per token. */
  protocolFees0: bigint;
  protocolFees1: bigint;
  fundFees0: bigint;
  fundFees1: bigint;
  creatorFees0: bigint;
  creatorFees1: bigint;
  openTime: bigint;
  /** 0 both tokens, 1 only token 0, 2 only token 1: the token the creator fee is taken in. */
  creatorFeeOn: number;
  enableCreatorFee: boolean;
}>;

export type CpmmConfig = Readonly<{
  disableCreatePool: boolean;
  /** Fee rates in parts per 1,000,000. */
  tradeFeeRate: bigint;
  protocolFeeRate: bigint;
  fundFeeRate: bigint;
  creatorFeeRate: bigint;
}>;

const fail = (reason: AccountDecodeError['reason'], message: string): Decoded<never> => ({
  ok: false,
  error: { reason, message },
});

function check(
  account: Readonly<{ owner: string; data: Uint8Array }>,
  program: string,
  discriminator: Uint8Array,
  size: number,
  name: string,
): AccountDecodeError | undefined {
  if (account.owner !== program) return { reason: 'wrong-owner', message: 'account is not owned by the program' };
  const { data } = account;
  if (data.length < 8 || discriminator.some((byte, i) => data[i] !== byte))
    return { reason: 'unknown-account', message: `not a ${name}` };
  if (data.length !== size)
    return { reason: 'malformed-data', message: `${name} is ${size} bytes, got ${data.length}` };
  return undefined;
}

const view = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset, data.byteLength);

/** Decodes a `PoolState` of `program` (a packed layout: no padding between fields). */
export function decodeCpmmPool(
  account: Readonly<{ owner: string; data: Uint8Array }>,
  program: string,
): Decoded<CpmmPool> {
  const error = check(account, program, POOL_STATE, POOL_STATE_SIZE, 'PoolState');
  if (error) return { ok: false, error };
  const { data } = account;
  const v = view(data);
  const key = (at: number) => base58(data.subarray(at, at + 32));
  const u64 = (at: number) => v.getBigUint64(at, true);
  const creatorFeeOn = v.getUint8(389);
  const enable = v.getUint8(390);
  if (creatorFeeOn > 2 || enable > 1) return fail('malformed-data', 'creator fee flags out of range');
  return {
    ok: true,
    value: {
      ammConfig: key(8),
      token0Vault: key(72),
      token1Vault: key(104),
      token0Mint: key(168),
      token1Mint: key(200),
      token0Program: key(232),
      token1Program: key(264),
      observationKey: key(296),
      status: v.getUint8(329),
      lpSupply: u64(333),
      protocolFees0: u64(341),
      protocolFees1: u64(349),
      fundFees0: u64(357),
      fundFees1: u64(365),
      openTime: u64(373),
      creatorFeeOn,
      enableCreatorFee: enable === 1,
      creatorFees0: u64(397),
      creatorFees1: u64(405),
    },
  };
}

/** Decodes an `AmmConfig` of `program`. */
export function decodeCpmmConfig(
  account: Readonly<{ owner: string; data: Uint8Array }>,
  program: string,
): Decoded<CpmmConfig> {
  const error = check(account, program, AMM_CONFIG, AMM_CONFIG_SIZE, 'AmmConfig');
  if (error) return { ok: false, error };
  const v = view(account.data);
  const disable = v.getUint8(9);
  if (disable > 1) return fail('malformed-data', 'disable flag out of range');
  return {
    ok: true,
    value: {
      disableCreatePool: disable === 1,
      tradeFeeRate: v.getBigUint64(12, true),
      protocolFeeRate: v.getBigUint64(20, true),
      fundFeeRate: v.getBigUint64(28, true),
      creatorFeeRate: v.getBigUint64(108, true),
    },
  };
}

/** The token amount of a classic SPL token account (165 bytes); a Token-2022 account has extensions and is refused. */
export function tokenAccountAmount(
  account: Readonly<{ owner: string; data: Uint8Array }>,
  program: string,
): bigint | undefined {
  const { data } = account;
  if (account.owner !== program || data.length !== 165 || data[108] !== 1) return undefined;
  return view(data).getBigUint64(64, true);
}
