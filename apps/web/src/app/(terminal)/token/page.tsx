import type { Metadata } from 'next';
import { NotBuilt } from '@/components/states/not-built';

export const metadata: Metadata = { title: 'Token' };

// One shell for every token, as for pools: the edge serves this page for any `/token/...` path.
export default function TokenPage() {
  return <NotBuilt screen="Token" />;
}
