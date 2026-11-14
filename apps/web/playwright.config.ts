import { defineConfig } from '@playwright/test';

const PORT = 4173;

// The static export served as the edge serves it (`scripts/preview.mjs`), driven in a real browser. Run `pnpm build`
// first; `pnpm e2e` starts the preview itself.
export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '*.e2e.ts',
  fullyParallel: true,
  workers: 2,
  retries: 0,
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${PORT}` },
  webServer: {
    command: 'node scripts/preview.mjs',
    env: { PORT: String(PORT) },
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
