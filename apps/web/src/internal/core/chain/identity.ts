declare const chainBrand: unique symbol;
export type EvmChainId = `eip155:${string}` & { readonly [chainBrand]: true };
export type SolanaChainId = `solana:${string}` & { readonly [chainBrand]: true };
export type ChainId = EvmChainId | SolanaChainId;

export function createChainId(text: `eip155:${string}`): EvmChainId;
export function createChainId(text: `solana:${string}`): SolanaChainId;
export function createChainId(text: string): ChainId;
export function createChainId(text: string): ChainId {
  if (typeof text !== 'string' || text.trim() !== text || !/^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$/.test(text))
    throw new TypeError('Malformed CAIP-2 chain id');
  const [namespace, reference] = text.split(':');
  if (namespace === 'eip155' && /^(?:0|[1-9][0-9]*)$/.test(reference ?? '')) return text as EvmChainId;
  if (namespace === 'solana' && /^[1-9A-HJ-NP-Za-km-z]{32}$/.test(reference ?? '')) return text as SolanaChainId;
  throw new TypeError('Unsupported namespace or malformed chain reference');
}

declare const nativeBrand: unique symbol;
export type NativeAssetReference = Readonly<{ kind: 'native'; chain: ChainId; [nativeBrand]: true }>;

export function createNativeAssetReference(chain: ChainId): NativeAssetReference {
  return Object.freeze({ kind: 'native', chain: createChainId(chain) }) as NativeAssetReference;
}
