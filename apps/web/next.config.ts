import type { NextConfig } from 'next';

const config: NextConfig = {
  output: 'export',
  trailingSlash: true,
  reactStrictMode: true,
  poweredByHeader: false,
  typedRoutes: true,
  images: { unoptimized: true },
  experimental: {
    optimizePackageImports: ['lucide-react', 'radix-ui'],
  },
};
export default config;
