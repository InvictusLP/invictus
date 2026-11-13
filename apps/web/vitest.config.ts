import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { exclude: ['tests/e2e/**', 'node_modules/**'] },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  // tsconfig keeps JSX for Next.js to compile; the tests compile it themselves.
  oxc: { jsx: { runtime: 'automatic' } },
});
