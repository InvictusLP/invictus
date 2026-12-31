// pnpm --filter @invictus/transactions exec vitest run --config rust/tests/fixtures/generate.mjs
// Instrument public functions in memory. Preserve callback answers and requests for replay.
import { readFileSync, writeFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

const path = 'rust/tests/fixtures/vectors.jsonl';
writeFileSync(path, '');
export default defineConfig({
  test: { include: ['src/**/*.test.ts'], fileParallelism: false },
  plugins: [
    {
      name: 'capture',
      enforce: 'pre',
      transform(source, id) {
        if (!id.includes('/transactions/src/') || !id.endsWith('.ts')) return;
        if (id.endsWith('.test.ts'))
          return source.replace(
            "import fc from 'fast-check';",
            "import fc from 'fast-check'; fc.configureGlobal({seed:155,numRuns:4});",
          );
        const names = Array.from(source.matchAll(/export (?:async )?(?:function|const) (\w+)/g), (m) => m[1]).filter(
          (n) =>
            /^(decodeCalls|positionIntent|swapIntent|swapBounds|boundsFrom|checkBounds|checkGrants|verify\w+|ethSimulatePort|feeOf|chargeRate|decodeSolanaTransaction|liquidityIntent|reviewSolana\w+|build\w+|compose\w+|associatedTokenAddress|tokenAccountOf|createSolanaSimulationPort|createRegistry|createSolanaRegistry|wireDigest)$/.test(
              n,
            ),
        );
        if (!names.length) return;
        let code = source;
        for (const name of names) {
          code = code.replace(new RegExp(`export ((?:async )?(?:function|const) ${name}\\b)`), '$1');
          const key = name === 'swapIntent' && id.includes('/solana/') ? 'solanaSwap' : name;
          code +=
            '\nconst captured' +
            name +
            '=record("' +
            key +
            '",' +
            name +
            ');export {captured' +
            name +
            ' as ' +
            name +
            '};';
        }
        const capture = new URL('./capture.mjs', import.meta.url).href;
        return `import {record} from ${JSON.stringify(capture)};\n${code}`;
      },
      closeBundle() {
        const rows = readFileSync(path, 'utf8').trim().split('\n');
        // Intern long addresses and repeated wire bytes once across all cases.
        const strings = new Map();
        const vectors = [...new Set(rows)].sort().map((row) =>
          JSON.stringify(JSON.parse(row), (_, value) => {
            if (typeof value !== 'string' || value.length < 32) return value;
            if (!strings.has(value)) strings.set(value, strings.size);
            return `$${strings.get(value)}`;
          }),
        );
        writeFileSync(path, [JSON.stringify([...strings.keys()]), ...vectors, ''].join('\n'));
      },
    },
  ],
});
