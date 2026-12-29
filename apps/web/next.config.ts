import type { NextConfig } from 'next';
import { PHASE_PRODUCTION_BUILD } from 'next/constants';
import { SHELLS } from './scripts/shells.mjs';

/** The local API the dev server forwards `/v1` to (`API_DEV_ORIGIN`), only when the mock is off. */
const devApi =
  process.env.NEXT_PUBLIC_MOCK_MODE === 'false' ? process.env.API_DEV_ORIGIN?.trim().replace(/\/$/, '') : undefined;

const config: NextConfig = {
  output: 'export',
  trailingSlash: true,
  reactStrictMode: true,
  poweredByHeader: false,
  typedRoutes: true,
  images: { unoptimized: true },
  // The dev server stands in for the edge: every pool and token path is answered by its one shell. An export has no
  // rewrites; the edge serves by `out/_shells.json` instead.
  ...(process.env.NODE_ENV === 'development'
    ? {
        rewrites: async () => [
          ...SHELLS.map(({ prefix, shell }) => ({ source: `${prefix}:path+`, destination: shell })),
          // With the mock off, the dev server stands in for the edge here too: `/v1` goes to the local API, so the
          // browser stays on one origin and the session cookie is the page's own.
          ...(devApi ? [{ source: '/v1/:path*', destination: `${devApi}/v1/:path*` }] : []),
        ],
      }
    : {}),
  experimental: {
    optimizePackageImports: ['lucide-react'],
  },
};
export default function nextConfig(phase: string): NextConfig {
  // `next typegen` (check-types) loads the config in the build phase but exports nothing.
  const exporting = phase === PHASE_PRODUCTION_BUILD && !process.argv.includes('typegen');
  if (exporting && process.env.NEXT_PUBLIC_MOCK_MODE !== 'false') {
    throw new Error('Production web exports require NEXT_PUBLIC_MOCK_MODE=false.');
  }
  return config;
}
