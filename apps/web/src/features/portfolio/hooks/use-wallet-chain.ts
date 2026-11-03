import { parseAsStringLiteral, useQueryState } from 'nuqs';
import { CHAINS } from '@/components/identity/registry';
import { type ChainId, useChainScope } from '@/features/shell/hooks/use-chain-scope';

/**
 * The one chain the Wallets view manages (one chain at a time, switched, never a family), kept in
 * the URL (`?network=`). Only a chain the top bar's selector covers can be chosen; when the one in the URL is left
 * out, or none is chosen, the view stands on the first chain it covers.
 */
export function useWalletChain() {
  const scope = useChainScope();
  const [stored, setStored] = useQueryState('network', parseAsStringLiteral(CHAINS.map((chain) => chain.id)));
  const allowed = CHAINS.filter((chain) => scope.ids.includes(chain.id));
  const chain = allowed.find((item) => item.id === stored) ?? allowed[0] ?? CHAINS[0];
  return { chain, allowed, setChain: (next: ChainId) => void setStored(next) };
}
