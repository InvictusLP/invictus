import { defineConfig } from '@playwright/test';

const PORT = 4173;
const localOrigin = `http://127.0.0.1:${PORT}`;
const previewOrigin = process.env.WEB_PREVIEW_ORIGIN || undefined;

// The static export served as the edge serves it (`scripts/preview.mjs`), driven in a real browser. Run `pnpm build`
// first; `pnpm e2e` starts the preview itself unless WEB_PREVIEW_ORIGIN points to a running preview.
export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '*.e2e.ts',
  fullyParallel: true,
  workers: 2,
  retries: 0,
  reporter: [['list']],
  use: { baseURL: previewOrigin ?? localOrigin, trace: 'retain-on-failure' },
  webServer: previewOrigin
    ? undefined
    : {
        command: 'node scripts/preview.mjs',
        env: { PORT: String(PORT) },
        url: `${localOrigin}/`,
        reuseExistingServer: false,
        timeout: 30_000,
      },
});
