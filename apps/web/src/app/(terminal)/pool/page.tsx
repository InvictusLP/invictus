import type { Metadata } from 'next';
import { PoolScreen } from '@/features/pool';

export const metadata: Metadata = { title: 'Pool' };

// One shell for every pool (owner, 2026-10-28): the edge serves this page for any `/pool/...` path, and the screen
// reads the pool's identity from the address once it runs in the browser. No pool is listed at build.
export default function PoolPage() {
  return <PoolScreen />;
}
