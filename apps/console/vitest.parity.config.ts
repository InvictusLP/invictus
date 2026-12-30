import { defineConfig } from 'vitest/config';

// Apart from `vitest.config.ts`: it needs the Rust example server, which `pnpm test:parity` builds first.
export default defineConfig({
  test: { include: ['tests/parity/**/*.test.ts'], hookTimeout: 120_000, testTimeout: 30_000 },
});
