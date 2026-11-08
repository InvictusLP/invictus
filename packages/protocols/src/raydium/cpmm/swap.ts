import type { CpmmConfig, CpmmPool } from './pool.ts';

const DENOMINATOR = 1_000_000n;
const U64 = (1n << 64n) - 1n;
/** The classic token program: the only one whose transfers carry no fee this package would have to model. */
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

export type CpmmFailure = 'inactive' | 'unsupported' | 'zero-output' | 'insufficient-vault' | 'overflow';

/** What a swap of `amountIn` does, all in base units; `creatorFee` is taken from the input or the output. */
export type CpmmQuote = Readonly<{
  amountIn: bigint;
  amountOut: bigint;
  tradeFee: bigint;
  creatorFee: bigint;
  protocolFee: bigint;
  fundFee: bigint;
}>;
export type CpmmQuoteResult = Readonly<{ ok: true; quote: CpmmQuote }> | Readonly<{ ok: false; reason: CpmmFailure }>;

const ceil = (amount: bigint, rate: bigint) => (amount * rate + DENOMINATOR - 1n) / DENOMINATOR;
const floor = (amount: bigint, rate: bigint) => (amount * rate) / DENOMINATOR;

/**
 * `swap_base_input` of the program's curve calculator, for a swap of token 0 for token 1 (`zeroForOne`) or the
 * reverse. `vault0` and `vault1` are the vault token balances; the fees the pool holds in them are not reserves. Pools
 * whose mints use another token program than the classic one carry transfer fees and are `unsupported`.
 */
export function quoteBaseInput(input: {
  pool: CpmmPool;
  config: CpmmConfig;
  vault0: bigint | undefined;
  vault1: bigint | undefined;
  amountIn: bigint;
  zeroForOne: boolean;
  now: bigint;
}): CpmmQuoteResult {
  const { pool, config, amountIn, zeroForOne } = input;
  if ((pool.status & 4) !== 0 || input.now < pool.openTime) return { ok: false, reason: 'inactive' };
  if (pool.token0Program !== TOKEN_PROGRAM || pool.token1Program !== TOKEN_PROGRAM)
    return { ok: false, reason: 'unsupported' };
  if (amountIn <= 0n || amountIn > U64) return { ok: false, reason: 'overflow' };

  if (input.vault0 === undefined || input.vault1 === undefined) return { ok: false, reason: 'insufficient-vault' };

  const reserve0 = input.vault0 - pool.protocolFees0 - pool.fundFees0 - pool.creatorFees0;
  const reserve1 = input.vault1 - pool.protocolFees1 - pool.fundFees1 - pool.creatorFees1;
  if (reserve0 < 0n || reserve1 < 0n) return { ok: false, reason: 'insufficient-vault' };
  const [reserveIn, reserveOut] = zeroForOne ? [reserve0, reserve1] : [reserve1, reserve0];

  const creatorRate = pool.enableCreatorFee ? config.creatorFeeRate : 0n;
  const creatorOnInput = pool.creatorFeeOn === 0 || (pool.creatorFeeOn === 1 ? zeroForOne : !zeroForOne);

  let tradeFee: bigint;
  let creatorFee = 0n;
  let inLessFees: bigint;
  if (creatorOnInput) {
    const totalFee = ceil(amountIn, config.tradeFeeRate + creatorRate);
    const rates = config.tradeFeeRate + creatorRate;
    creatorFee = rates === 0n ? 0n : (totalFee * creatorRate) / rates;
    tradeFee = totalFee - creatorFee;
    inLessFees = amountIn - totalFee;
  } else {
    tradeFee = ceil(amountIn, config.tradeFeeRate);
    inLessFees = amountIn - tradeFee;
  }
  if (inLessFees < 0n) return { ok: false, reason: 'overflow' };

  const swapped = reserveIn + inLessFees === 0n ? 0n : (reserveOut * inLessFees) / (reserveIn + inLessFees);
  let amountOut = swapped;
  if (!creatorOnInput) {
    creatorFee = ceil(swapped, creatorRate);
    amountOut = swapped - creatorFee;
  }
  if (amountOut <= 0n) return { ok: false, reason: 'zero-output' };
  if (amountOut > U64) return { ok: false, reason: 'overflow' };
  return {
    ok: true,
    quote: {
      amountIn,
      amountOut,
      tradeFee,
      creatorFee,
      protocolFee: floor(tradeFee, config.protocolFeeRate),
      fundFee: floor(tradeFee, config.fundFeeRate),
    },
  };
}
