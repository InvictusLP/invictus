import type { Metadata } from 'next';
import { Workstation } from '@/features/pool';
import { routeChain } from '@/lib/chain-routes.ts';

export const metadata: Metadata = { title: 'Pool' };

// The segments after the route name are the parts of the identity: the chain first, then what makes the item unique
// on that chain. The workstation validates them and answers "not found" for anything else.
export default async function PoolPage({ params }: PageProps<'/pool/[...identity]'>) {
  const { identity } = await params;
  return <Workstation parts={identity} />;
}

export async function generateStaticParams() {
  const { generatePools } = await import('../../../../../mocks/browser/build-market.ts');
  return generatePools().map((pool) => ({
    identity: [
      routeChain(pool.identity.chain),
      pool.identity.protocol,
      pool.identity.variant,
      pool.identity.deployment,
      pool.identity.poolKey.value,
    ],
  }));
}
