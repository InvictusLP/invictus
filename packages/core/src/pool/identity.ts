import { createChainId, type EvmChainId, type SolanaChainId } from '../chain/identity.ts';

type Labels = { protocol: string; variant: string; deployment: string };
type AddressKey = { kind: 'address'; value: string };
type IdKey = { kind: 'id'; value: string };
type AccountKey = { kind: 'account'; value: string };
export type PoolIdentityInput = Labels &
  ({ chain: `eip155:${string}`; poolKey: AddressKey | IdKey } | { chain: `solana:${string}`; poolKey: AccountKey });
declare const poolBrand: unique symbol;
export type PoolIdentity = Readonly<Labels & { [poolBrand]: true }> &
  (
    | Readonly<{ chain: EvmChainId; poolKey: Readonly<AddressKey | IdKey> }>
    | Readonly<{ chain: SolanaChainId; poolKey: Readonly<AccountKey> }>
  );

export function createPoolIdentity(input: PoolIdentityInput): PoolIdentity {
  if (typeof input !== 'object' || input === null) throw new TypeError('Invalid pool identity');
  const chain = createChainId(input.chain);
  for (const label of [input.protocol, input.variant, input.deployment]) {
    if (
      typeof label !== 'string' ||
      label.length > 128 ||
      label.trim() !== label ||
      !/^[a-z0-9][a-z0-9._-]*$/.test(label)
    )
      throw new TypeError('Invalid registry label');
  }
  const key = input.poolKey;
  if (typeof key !== 'object' || key === null || typeof key.value !== 'string' || key.value.trim() !== key.value)
    throw new TypeError('Invalid pool key');
  let value = key.value;
  if (chain.startsWith('eip155:')) {
    if (key.kind === 'address') {
      if (!/^0x[0-9a-fA-F]{40}$/.test(value) || /^0x0{40}$/.test(value)) throw new TypeError('Invalid pool address');
    } else if (key.kind === 'id') {
      if (!/^0x[0-9a-fA-F]{64}$/.test(value)) throw new TypeError('Invalid pool id');
    } else throw new TypeError('EVM pool requires an address or id');
    value = value.toLowerCase();
  } else if (key.kind !== 'account' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) {
    throw new TypeError('Invalid Solana pool account');
  }
  // Lexical identity only: factory/program proof and full account decoding belong onchain.
  return Object.freeze({
    chain,
    protocol: input.protocol,
    variant: input.variant,
    deployment: input.deployment,
    poolKey: Object.freeze({ kind: key.kind, value }),
  }) as PoolIdentity;
}

export function poolIdentitiesEqual(left: PoolIdentity, right: PoolIdentity): boolean {
  return (
    left.chain === right.chain &&
    left.protocol === right.protocol &&
    left.variant === right.variant &&
    left.deployment === right.deployment &&
    left.poolKey.kind === right.poolKey.kind &&
    left.poolKey.value === right.poolKey.value
  );
}
