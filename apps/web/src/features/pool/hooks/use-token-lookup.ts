import { tokenLookupSchema } from '@invictus/contracts';
import { useQuery } from '@tanstack/react-query';
import { ApiError, get, queryKeys } from '@/api';

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Whether a text is an address of a token on the chain's family: what the picker looks up when the list has none. */
export const isTokenAddress = (chain: string, text: string) =>
  (chain.startsWith('solana:') ? SOLANA_ADDRESS : EVM_ADDRESS).test(text);

/**
 * One token by its address (`GET /v1/tokens/{chain}/{address}`): whether it is on the verified list, its security
 * and price, all read by the API. Asked only for a text that is an address; a 404 is no token there.
 */
export function useTokenLookup(chain: string, address: string) {
  const enabled = isTokenAddress(chain, address);
  return useQuery({
    queryKey: queryKeys.token(chain, address),
    queryFn: ({ signal }) =>
      get(`/v1/tokens/${encodeURIComponent(chain)}/${encodeURIComponent(address)}`, tokenLookupSchema, { signal }),
    enabled,
    staleTime: 60_000,
    retry: (failures, error) => failures < 1 && error instanceof ApiError && error.kind === 'network',
  });
}
