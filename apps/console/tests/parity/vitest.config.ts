import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['tests/parity/*.test.ts'], hookTimeout: 120000, testTimeout: 30000 } });
