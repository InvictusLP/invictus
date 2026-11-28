import { meteora, raydium } from '@invictus/protocols';
import type { InstructionDecoder, ProgramEntry } from './decode.ts';

const view = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset, data.byteLength);

/** The instruction data is exactly `length` bytes, or the instruction is not what its leading byte says. */
function exact(data: Uint8Array, length: number): void {
  if (data.length !== length) throw new RangeError('wrong length');
}

const systemTransfer: InstructionDecoder = (accounts, data) => {
  // The system program's instruction index is a u32; `Transfer` is 2 followed by a u64 of lamports.
  exact(data, 12);
  const v = view(data);
  if (v.getUint32(0, true) !== 2) throw new RangeError('not a transfer');
  if (accounts.length !== 2) throw new RangeError('wrong accounts');
  return { from: accounts[0], to: accounts[1], lamports: v.getBigUint64(4, true) };
};

/** The system program: a transfer of SOL, its data `u32 2` then the lamports.  */
export const systemProgram: ProgramEntry = {
  address: '11111111111111111111111111111111',
  name: 'system',
  discriminator: 4,
  instructions: { '02000000': { name: 'transfer', decode: systemTransfer } },
};

const transferChecked: InstructionDecoder = (accounts, data) => {
  // `TransferChecked` is 12, a u64 amount and the mint's decimals; accounts: source, mint, destination, authority.
  exact(data, 10);
  if (accounts.length !== 4) throw new RangeError('wrong accounts (multisig is not supported)');
  return {
    source: accounts[0],
    mint: accounts[1],
    destination: accounts[2],
    authority: accounts[3],
    amount: view(data).getBigUint64(1, true),
    decimals: data[9],
  };
};

const syncNative: InstructionDecoder = (accounts, data) => {
  // `SyncNative` is 17; its one account is the wrapped-SOL token account whose balance it brings up to its lamports.
  exact(data, 1);
  if (accounts.length !== 1) throw new RangeError('wrong accounts');
  return { account: accounts[0] };
};

/**
 * The classic SPL Token program: a checked transfer, which names the mint and its decimals, and `SyncNative`
 * (layouts from `@solana-program/token` 0.9.0).
 */
export const tokenProgram: ProgramEntry = {
  address: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  name: 'token',
  discriminator: 1,
  instructions: {
    '0c': { name: 'transferChecked', decode: transferChecked },
    '11': { name: 'syncNative', decode: syncNative },
  },
};

const createIdempotent: InstructionDecoder = (accounts, data) => {
  // `CreateIdempotent` is 1; accounts: payer, the associated token account, its owner, the mint, the system program
  // and the token program. The program derives the address itself and fails on any other.
  exact(data, 1);
  if (accounts.length !== 6) throw new RangeError('wrong accounts');
  return { payer: accounts[0], account: accounts[1], owner: accounts[2], mint: accounts[3] };
};

/** The associated token account program: `CreateIdempotent` (layout from `@solana-program/token` 0.9.0). */
export const associatedTokenProgram: ProgramEntry = {
  address: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  name: 'associated-token',
  discriminator: 1,
  instructions: { '01': { name: 'createIdempotent', decode: createIdempotent } },
};

/** The compute budget program's two instructions: a unit limit (u32) and a price in micro-lamports (u64). */
export const computeBudgetProgram: ProgramEntry = {
  address: 'ComputeBudget111111111111111111111111111111',
  name: 'compute-budget',
  discriminator: 1,
  instructions: {
    '02': {
      name: 'setComputeUnitLimit',
      decode: (_a, data) => {
        exact(data, 5);
        return { units: view(data).getUint32(1, true) };
      },
    },
    '03': {
      name: 'setComputeUnitPrice',
      decode: (_a, data) => {
        exact(data, 9);
        return { microLamports: view(data).getBigUint64(1, true) };
      },
    },
  },
};

function raydiumAddress(variant: 'cpmm' | 'clmm'): string {
  const found = raydium.raydiumPrograms.find((p) => p.variant === variant);
  if (found === undefined) throw new Error(`the Raydium ${variant} program is not registered`);
  return found.address;
}

const cpmmSwapBaseInput: InstructionDecoder = (accounts, data) => {
  // `swap_base_input`: the Anchor discriminator, amount_in (u64) and minimum_amount_out (u64); 13 accounts.
  exact(data, 24);
  if (accounts.length !== 13) throw new RangeError('wrong accounts');
  const v = view(data);
  return {
    payer: accounts[0],
    pool: accounts[3],
    inputAccount: accounts[4],
    outputAccount: accounts[5],
    inputMint: accounts[10],
    outputMint: accounts[11],
    amountIn: v.getBigUint64(8, true),
    minimumAmountOut: v.getBigUint64(16, true),
  };
};

/**
 * Raydium CPMM: an exact-in swap. The discriminator and the account order were read from a mainnet instruction
 * (a swap of the protocol's own fixture, the payer a signer, the pool, mints and amounts equal to the fixture's).
 * `swap_base_output` is not listed: its layout has not been read from a real instruction.
 */
export const raydiumCpmmProgram: ProgramEntry = {
  address: raydiumAddress('cpmm'),
  name: 'raydium-cpmm',
  discriminator: 8,
  instructions: { '8fbe5adac41e33de': { name: 'swapBaseInput', decode: cpmmSwapBaseInput } },
};

const dlmmSwap2: InstructionDecoder = (accounts, data) => {
  // `swap2`: the discriminator, amount_in (u64), min_amount_out (u64) and an empty remaining-accounts-info (u32 0);
  // 16 named accounts, then the bin arrays the swap crosses (at least one). Slices for transfer hooks are refused.
  exact(data, 28);
  if (view(data).getUint32(24, true) !== 0) throw new RangeError('remaining accounts info');
  if (accounts.length < 17) throw new RangeError('wrong accounts');
  const v = view(data);
  return {
    pool: accounts[0],
    userInAccount: accounts[4],
    userOutAccount: accounts[5],
    mintX: accounts[6],
    mintY: accounts[7],
    user: accounts[10],
    amountIn: v.getBigUint64(8, true),
    minimumAmountOut: v.getBigUint64(16, true),
  };
};

const i32 = (v: DataView, at: number) => v.getInt32(at, true);

const dlmmAddByStrategy2: InstructionDecoder = (accounts, data) => {
  // `add_liquidity_by_strategy2`: amount_x, amount_y (u64), active_id, max_active_bin_slippage (i32), the strategy
  // (min and max bin i32, a type byte, 64 parameter bytes) and an empty remaining-accounts-info (u32 0); 14 named
  // accounts, then the bin arrays (at least one).
  exact(data, 109);
  const v = view(data);
  if (v.getUint32(105, true) !== 0) throw new RangeError('remaining accounts info');
  if (accounts.length < 15) throw new RangeError('wrong accounts');
  return {
    position: accounts[0],
    pool: accounts[1],
    userTokenX: accounts[3],
    userTokenY: accounts[4],
    mintX: accounts[7],
    mintY: accounts[8],
    sender: accounts[9],
    amountX: v.getBigUint64(8, true),
    amountY: v.getBigUint64(16, true),
    activeId: i32(v, 24),
    maxActiveBinSlippage: i32(v, 28),
    minBinId: i32(v, 32),
    maxBinId: i32(v, 36),
    strategyType: data[40],
  };
};

const dlmmRemoveByRange2: InstructionDecoder = (accounts, data) => {
  // `remove_liquidity_by_range2`: from_bin_id, to_bin_id (i32), bps_to_remove (u16) and an empty
  // remaining-accounts-info; 15 named accounts, then the bin arrays (at least one). The tokens go to the user's accounts.
  exact(data, 22);
  const v = view(data);
  if (v.getUint32(18, true) !== 0) throw new RangeError('remaining accounts info');
  const bps = v.getUint16(16, true);
  if (bps < 1 || bps > 10_000) throw new RangeError('bps');
  if (accounts.length < 16) throw new RangeError('wrong accounts');
  return {
    position: accounts[0],
    pool: accounts[1],
    userTokenX: accounts[3],
    userTokenY: accounts[4],
    mintX: accounts[7],
    mintY: accounts[8],
    sender: accounts[9],
    fromBinId: i32(v, 8),
    toBinId: i32(v, 12),
    bpsToRemove: bps,
  };
};

const dlmmInitializePosition2: InstructionDecoder = (accounts, data) => {
  // `initialize_position2`: lower_bin_id and width (i32 each); accounts: payer, the new position (it signs), the pool,
  // the owner (signs), the system program, then the event authority and the program.
  exact(data, 16);
  const v = view(data);
  if (accounts.length !== 7) throw new RangeError('wrong accounts');
  if (i32(v, 12) < 1) throw new RangeError('width');
  return {
    payer: accounts[0],
    position: accounts[1],
    pool: accounts[2],
    owner: accounts[3],
    lowerBinId: i32(v, 8),
    width: i32(v, 12),
  };
};

const dlmmClosePosition: InstructionDecoder = (accounts, data) => {
  // `close_position2` and `close_position_if_empty` take no arguments; accounts: the position, the sender (signs),
  // the receiver of its rent, then the event authority and the program.
  exact(data, 8);
  if (accounts.length !== 5) throw new RangeError('wrong accounts');
  return { position: accounts[0], sender: accounts[1], rentReceiver: accounts[2] };
};

/**
 * Meteora DLMM: an exact-in `swap2` (layout read from a mainnet instruction of the protocol's fixture), and the
 * liquidity instructions `add_liquidity_by_strategy2` and `remove_liquidity_by_range2` with `initialize_position2`,
 * `close_position2` and `close_position_if_empty`, whose discriminators and layouts
 * are read from the IDL pinned in `packages/protocols/src/meteora/idl/sources.json` (its sha256 was checked on fetch).
 */
export const meteoraDlmmProgram: ProgramEntry = {
  address: meteora.dlmmProgram.address,
  name: 'meteora-dlmm',
  discriminator: 8,
  instructions: {
    '414b3f4ceb5b5b88': { name: 'swap2', decode: dlmmSwap2 },
    '03dd95da6f8d76d5': { name: 'addLiquidityByStrategy2', decode: dlmmAddByStrategy2 },
    cc02c391359191cd: { name: 'removeLiquidityByRange2', decode: dlmmRemoveByRange2 },
    '8f13f291d50f6873': { name: 'initializePosition2', decode: dlmmInitializePosition2 },
    ae5a2373ba2893e2: { name: 'closePosition2', decode: dlmmClosePosition },
    '3b7cd4765b986e9d': { name: 'closePositionIfEmpty', decode: dlmmClosePosition },
  },
};

const dammSwap: InstructionDecoder = (accounts, data) => {
  // `swap`: the discriminator, amount_in (u64) and minimum_amount_out (u64); 14 accounts, the referral one optional
  // (the program's own address stands for none).
  exact(data, 24);
  if (accounts.length !== 14) throw new RangeError('wrong accounts');
  const v = view(data);
  return {
    pool: accounts[1],
    inputAccount: accounts[2],
    outputAccount: accounts[3],
    mintA: accounts[6],
    mintB: accounts[7],
    payer: accounts[8],
    referralAccount: accounts[11] === meteora.dammV2Program.address ? null : accounts[11],
    amountIn: v.getBigUint64(8, true),
    minimumAmountOut: v.getBigUint64(16, true),
  };
};

const u128At = (v: DataView, at: number): bigint => (v.getBigUint64(at + 8, true) << 64n) | v.getBigUint64(at, true);

/** `offset` is 1 where the instruction names the pool authority first (removal), else 0; the signer is 9 after it. */
const dammLiquidity =
  (offset: 0 | 1): InstructionDecoder =>
  (keys, data) => {
    // `add_liquidity` (14 accounts) and `remove_liquidity` (15) take the same parameters: liquidity_delta (u128), then
    // the token A and token B amount thresholds (u64 each), the most paid in or the least paid out.
    exact(data, 40);
    if (keys.length !== 14 + offset) throw new RangeError('wrong accounts');
    const v = view(data);
    return {
      pool: keys[offset],
      position: keys[offset + 1],
      tokenAAccount: keys[offset + 2],
      tokenBAccount: keys[offset + 3],
      tokenAMint: keys[offset + 6],
      tokenBMint: keys[offset + 7],
      owner: keys[offset + 9],
      liquidityDelta: u128At(v, 8),
      tokenAAmountThreshold: v.getBigUint64(24, true),
      tokenBAmountThreshold: v.getBigUint64(32, true),
    };
  };

/**
 * Meteora DAMM v2: an exact-in `swap` (layout read from a mainnet instruction of the protocol's fixture), and
 * `add_liquidity` and `remove_liquidity` (layout from the IDL bundled in `@meteora-ag/cp-amm-sdk` 1.5.1, program
 * version 0.2.5; the tarball's sha256 is f1762590d9883a7e569c56653eafb9dbe2bcd641f988826396d6b045da5abeb6).
 */
export const meteoraDammProgram: ProgramEntry = {
  address: meteora.dammV2Program.address,
  name: 'meteora-damm-v2',
  discriminator: 8,
  instructions: {
    f8c69e91e17587c8: { name: 'swap', decode: dammSwap },
    b59d59438fb63448: { name: 'addLiquidity', decode: dammLiquidity(0) },
    '5055d14818ceb16c': { name: 'removeLiquidity', decode: dammLiquidity(1) },
  },
};

const clmmSwapV2: InstructionDecoder = (accounts, data) => {
  // `swap_v2`: the discriminator, amount (u64), other_amount_threshold (u64), sqrt_price_limit_x64 (u128) and
  // is_base_input (bool); 13 named accounts, then the tick arrays crossed (at least one).
  exact(data, 41);
  if (data[40] !== 0 && data[40] !== 1) throw new RangeError('flag');
  if (accounts.length < 14) throw new RangeError('wrong accounts');
  const v = view(data);
  return {
    payer: accounts[0],
    pool: accounts[2],
    inputAccount: accounts[3],
    outputAccount: accounts[4],
    inputMint: accounts[11],
    outputMint: accounts[12],
    amount: v.getBigUint64(8, true),
    /** The least out for an exact-in swap, the most in for an exact-out one. */
    otherAmountThreshold: v.getBigUint64(16, true),
    sqrtPriceLimitX64: (v.getBigUint64(32, true) << 64n) | v.getBigUint64(24, true),
    isBaseInput: data[40] === 1,
  };
};

const clmmIncreaseV2: InstructionDecoder = (accounts, data) => {
  // `increase_liquidity_v2`: the discriminator, liquidity (u128), amount_0_max and amount_1_max (u64), and base_flag
  // (an optional bool: a tag byte, then the bool when the tag is 1); 15 named accounts, then the bitmap extension.
  if (data.length !== 41 && data.length !== 42) throw new RangeError('wrong length');
  const tag = data[40] as number;
  if (tag > 1 || data.length !== 41 + tag || (tag === 1 && (data[41] as number) > 1)) throw new RangeError('flag');
  if (accounts.length < 15) throw new RangeError('wrong accounts');
  const v = view(data);
  return {
    owner: accounts[0],
    pool: accounts[2],
    personalPosition: accounts[4],
    tokenAccount0: accounts[7],
    tokenAccount1: accounts[8],
    mint0: accounts[13],
    mint1: accounts[14],
    liquidity: u128At(v, 8),
    amount0Max: v.getBigUint64(24, true),
    amount1Max: v.getBigUint64(32, true),
  };
};

const clmmDecreaseV2: InstructionDecoder = (accounts, data) => {
  // `decrease_liquidity_v2`: the discriminator, liquidity (u128), amount_0_min and amount_1_min (u64); 16 named
  // accounts, then the bitmap extension.
  exact(data, 40);
  if (accounts.length < 16) throw new RangeError('wrong accounts');
  const v = view(data);
  return {
    owner: accounts[0],
    pool: accounts[3],
    personalPosition: accounts[2],
    recipientAccount0: accounts[9],
    recipientAccount1: accounts[10],
    mint0: accounts[14],
    mint1: accounts[15],
    liquidity: u128At(v, 8),
    amount0Min: v.getBigUint64(24, true),
    amount1Min: v.getBigUint64(32, true),
  };
};

/**
 * Raydium CLMM: `swap_v2` (layout read from a mainnet instruction of the protocol's fixture), and
 * `increase_liquidity_v2` and `decrease_liquidity_v2` (layout from the vendor IDL, `raydium-io/raydium-idl`
 * `raydium_clmm/raydium_clmm.json`, sha256 040a8c4866317fa028be8a81db54325ce6d9b92aeb10582d89992855bbbce5c1).
 */
export const raydiumClmmProgram: ProgramEntry = {
  address: raydiumAddress('clmm'),
  name: 'raydium-clmm',
  discriminator: 8,
  instructions: {
    '2b04ed0b1ac91e62': { name: 'swapV2', decode: clmmSwapV2 },
    '851d59df45eeb00a': { name: 'increaseLiquidityV2', decode: clmmIncreaseV2 },
    '3a7fbc3e4f52c460': { name: 'decreaseLiquidityV2', decode: clmmDecreaseV2 },
  },
};
