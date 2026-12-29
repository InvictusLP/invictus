// Run with node tests/fixtures/quotes.mjs from the crate. The swaps the programs executed, then what is around them.
import { writeFileSync } from 'node:fs';
import { meteora as m, raydium as r } from '../../../src/index.ts';
import { meteoraDammSwaps, raydiumClmmSwaps, raydiumCpmm, raydiumCpmmSwaps } from '../../../tests/index.ts';

const rows = [];
const U64 = (1n << 64n) - 1n;
/** Around a real amount, the smallest ones and the largest, and one past it. */
const amounts = (real) => [real, 0n, 1n, 2n, 999n, real / 3n, real * 1000n, 10n ** 15n, U64, U64 + 1n];
const flag = (value) => (value ? 1 : 0);
const add = (args, result, fields) =>
  rows.push([...args, result.ok ? fields.map((field) => result.quote[field]).join(',') : result.reason].join('|'));
const must = (result) => {
  if (!result.ok) throw new Error(result.error.message);
  return result;
};

const cpmmProgram = r.raydiumPrograms[0].address;
const cpmmPool = must(r.decodeCpmmPool(raydiumCpmm.pool, cpmmProgram)).value;
const cpmmConfig = must(r.decodeCpmmConfig(raydiumCpmm.config, cpmmProgram)).value;
for (const swap of raydiumCpmmSwaps.filter(({ baseInput }) => baseInput)) {
  const down = swap.inputMint === cpmmPool.token0Mint;
  const vaults = [BigInt(swap.inputVaultBefore), BigInt(swap.outputVaultBefore)];
  const [vault0, vault1] = down ? vaults : vaults.reverse();
  for (const [creatorFeeOn, creatorFeeRate] of [
    [0, cpmmConfig.creatorFeeRate],
    [0, 3000n],
    [1, 3000n],
    [2, 3000n],
  ])
    for (const zeroForOne of [down, !down])
      for (const amountIn of amounts(BigInt(swap.inputAmount))) {
        const held = {
          protocolFees0: 0n,
          protocolFees1: 0n,
          fundFees0: 0n,
          fundFees1: 0n,
          creatorFees0: 0n,
          creatorFees1: 0n,
        };
        add(
          ['cpmm', vault0, vault1, cpmmConfig.tradeFeeRate, creatorFeeRate, creatorFeeOn, flag(zeroForOne), amountIn],
          r.quoteBaseInput({
            pool: { ...cpmmPool, ...held, creatorFeeOn, enableCreatorFee: true },
            config: { ...cpmmConfig, creatorFeeRate },
            vault0,
            vault1,
            amountIn,
            zeroForOne,
            now: cpmmPool.openTime,
          }),
          ['amountOut', 'tradeFee', 'creatorFee'],
        );
      }
}

for (const swap of meteoraDammSwaps.swaps) {
  const { pool } = must(m.decodeDammPool(swap.pool, m.dammV2Program.address));
  for (const collectFeeMode of [0, 1])
    for (const aToB of [swap.aToB, !swap.aToB])
      for (const amountIn of amounts(swap.amountIn))
        add(
          [
            'damm',
            pool.liquidity,
            pool.sqrtPrice,
            pool.sqrtMinPrice,
            pool.sqrtMaxPrice,
            collectFeeMode,
            pool.feeVersion,
            pool.fee.cliffFeeNumerator,
            flag(aToB),
            amountIn,
          ],
          m.quoteDammExactIn({ pool: { ...pool, collectFeeMode }, amountIn, aToB, currentPoint: pool.activationPoint }),
          ['amountOut', 'fee', 'sqrtPrice'],
        );
}

const clmmProgram = raydiumClmmSwaps.program;
const { config } = must(r.decodeClmmConfig(raydiumClmmSwaps.config, clmmProgram));
for (const swap of raydiumClmmSwaps.swaps) {
  const { pool } = must(r.decodeClmmPool(swap.pool, clmmProgram));
  const spacing = pool.tickSpacing;
  // The recorded arrays are the whole distribution here, so the bitmap marks those and no other.
  const tickArrays = new Map();
  const tickArrayBitmap = Array.from({ length: 16 }, () => 0n);
  for (const account of swap.tickArrays) {
    const { tickArray } = must(r.decodeTickArray(account, clmmProgram, spacing));
    tickArrays.set(tickArray.startTickIndex, tickArray);
    const bit = tickArray.startTickIndex / (r.TICKS_PER_ARRAY * spacing) + 512;
    tickArrayBitmap[bit >> 6] |= 1n << BigInt(bit & 63);
  }
  const ticks = [...tickArrays.values()].flatMap((array) => array.ticks).sort((a, b) => a.tick - b.tick);
  if (ticks.some((tick) => tick.hasLimitOrders)) throw new Error('a recorded tick rests an order');
  const nets = ticks.map((tick) => `${tick.tick}:${tick.liquidityNet}`).join(',');
  for (const zeroForOne of [swap.zeroForOne, !swap.zeroForOne])
    for (const amountIn of amounts(swap.amountIn))
      add(
        [
          'clmm',
          pool.liquidity,
          pool.sqrtPriceX64,
          pool.tickCurrent,
          spacing,
          config.tradeFeeRate,
          nets,
          flag(zeroForOne),
          amountIn,
        ],
        r.quoteExactInput({
          pool: { ...pool, tickArrayBitmap },
          config,
          tickArrays,
          amountIn,
          zeroForOne,
          now: pool.openTime + 1n,
        }),
        ['amountIn', 'amountOut', 'fee', 'sqrtPriceX64', 'tickCurrent', 'liquidity'],
      );
}
writeFileSync(new URL('quotes.txt', import.meta.url), `${rows.join('\n')}\n`);
