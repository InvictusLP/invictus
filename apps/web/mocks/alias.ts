import { existsSync, statSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Plain Node does not read the tsconfig `@/*` alias that the sources use; this maps `@/x` to `src/x`.
const source = fileURLToPath(new URL('../src/', import.meta.url));
const suffixes = ['', '.ts', '.tsx', '/index.ts', '/index.tsx'];

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!specifier.startsWith('@/')) return nextResolve(specifier, context);
    const base = source + specifier.slice(2);
    const found = suffixes.map((suffix) => base + suffix).find((path) => existsSync(path) && statSync(path).isFile());
    return nextResolve(pathToFileURL(found ?? base).href, context);
  },
});
