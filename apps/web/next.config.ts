import type { NextConfig } from 'next';
import { SHELLS } from './scripts/shells.mjs';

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
        rewrites: async () => SHELLS.map(({ prefix, shell }) => ({ source: `${prefix}:path+`, destination: shell })),
      }
    : {}),
  experimental: {
    optimizePackageImports: ['lucide-react', 'radix-ui'],
  },
};
export default config;
