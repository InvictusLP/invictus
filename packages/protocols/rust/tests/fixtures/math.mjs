// Run with node tests/fixtures/math.mjs from the crate.
import { writeFileSync } from 'node:fs';
import * as p from '../../../src/index.ts';

const rows = [];
function vector(name, args, run) {
  let result;
  try {
    result = run() ?? 'undefined';
  } catch (e) {
    result = e.message;
  }
  rows.push([name, ...args, result].join('|'));
}
for (const t of [-887273, -887272, -443637, -443636, -1, 0, 1, 443636, 443637, 887272, 887273]) {
  vector('tick', [t], () => p.tickToSqrtPrice(t));
  vector('ray', [t], () => p.raydium.sqrtPriceAtTick(t));
}
for (const id of [-1048576, -524288, -443636, -20, 0, 1, 23, 443636, 524288, 1048576]) {
  for (const step of [1, 65535]) {
    vector('bin', [id, step], () => p.binPriceX128(id + 8388608, step));
    vector('dlmm', [id, step], () => p.meteora.binPrice(id, step));
  }
}
for (const a of [0n, 1n, 1234567n, 1n << 256n]) {
  for (const [name, fn] of Object.entries({ amountIn: p.amountIn, amountOut: p.amountOut }))
    vector(name, [a], () => fn(a, 100000000n, 300000000n, 3000000n));
  for (const stable of [true, false]) {
    const pool = {
      stable,
      reserveIn: 100000000n,
      reserveOut: 300000000n,
      decimalsIn: 6,
      decimalsOut: 6,
      tokenInIsToken0: true,
    };
    vector('solidly', [a, stable], () => p.solidlyAmountOut(a, { ...pool, feeBps: 3n }));
    vector('ramses', [a, stable], () => p.ramsesAmountOut(a, { ...pool, feePpm: 300n }));
  }
}
const sqrtPrice = 1n << 96n;
for (const a of [1n, 123456n, -123456n, 1n << 256n]) {
  for (const down of [false, true]) {
    vector('next', [a, down], () =>
      a > 0n
        ? p.nextSqrtPriceFromInput(sqrtPrice, 12345n, a, down)
        : p.nextSqrtPriceFromOutput(sqrtPrice, 12345n, -a, down),
    );
    vector('quote', [a, down], () => {
      const q = p.quoteSwap(
        { sqrtPrice, tick: 0, liquidity: 10000000n },
        [-60, 60].map((tick) => ({ tick, liquidityNet: 2000n })),
        3000,
        down,
        a,
        p.tickToSqrtPrice(down ? -120 : 120),
      );
      return [q.amountIn, q.amountOut, q.sqrtPrice, q.tick, q.liquidity];
    });
  }
}
writeFileSync(new URL('math.txt', import.meta.url), rows.join('\n') + '\n');
