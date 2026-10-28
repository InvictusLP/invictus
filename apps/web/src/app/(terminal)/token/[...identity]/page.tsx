import type { Metadata } from 'next';
import { NotBuilt } from '@/components/states/not-built';
import { routeChain } from '@/lib/chain-routes.ts';

export const metadata: Metadata = { title: 'Token' };

// The segments after the route name are the parts of the identity: the chain first, then what makes the item unique
// on that chain. The page that is built here validates them and answers "not found" for anything else.
export default async function TokenPage({ params }: PageProps<'/token/[...identity]'>) {
  await params;
  return <NotBuilt screen="Token" />;
}

export async function generateStaticParams() {
  const { generatePools } = await import('../../../../../mocks/browser/build-market.ts');
  const tokens = new Map<string, string[]>();
  for (const pool of generatePools())
    for (const token of [pool.base, pool.quote])
      if (token.address)
        tokens.set(`${pool.identity.chain}/${token.address}`, [routeChain(pool.identity.chain), token.address]);
  return [...tokens.values()].map((identity) => ({ identity }));
}
