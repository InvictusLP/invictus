'use client';

import { parseAsArrayOf, parseAsStringLiteral } from 'nuqs';
import { CHAINS } from '@/components/identity/registry';
import { useRememberedQuery } from '@/hooks';

export type ChainId = (typeof CHAINS)[number]['id'];
/** The two families of chain a wallet belongs to: the EVM chains, and Solana (the SVM). */
export type ChainFamily = 'evm' | 'svm';

const chainParser = parseAsArrayOf(parseAsStringLiteral(CHAINS.map((chain) => chain.id)));
const ALL: ChainId[] = [];

/**
 * The chains the top bar's selector chose, and the way to choose: in the URL (`?chain=`), so a link carries it, and
 * kept, so a page reached without it, such as a workstation, still has it. None chosen is every chain.
 */
export const useChainChoice = () => useRememberedQuery('chain', chainParser, ALL);

/** The chains a choice covers: every chain for no choice, as the selector shows "All chains". */
export const scopeOf = (chosen: readonly ChainId[]) => {
  const ids = chosen.length === 0 ? CHAINS.map((chain) => chain.id) : chosen;
  const caips: ReadonlySet<string> = new Set(
    CHAINS.filter((chain) => ids.includes(chain.id)).map((chain) => chain.caip2),
  );
  return {
    /** No choice: every chain. */
    all: chosen.length === 0,
    ids,
    /** The CAIP-2 ids of the chains, as a pool identity names its chain. */
    caips,
    /** Which families the chains belong to: a wallet of a family outside the choice has nothing to show. */
    families: { evm: ids.some((id) => id !== 'solana'), svm: ids.includes('solana') },
    /** The choice as the API takes it, or nothing for every chain. */
    param: chosen.length === 0 ? undefined : chosen.join(','),
  };
};

/**
 * The chains the top bar's selector chose, for every page that follows it (owner, 2026-10-15: Positions and Portfolio
 * as Discover does).
 */
export function useChainScope() {
  const [chosen] = useChainChoice();
  return scopeOf(chosen);
}
