import { accountText, nonzeroAddress } from '../chain/address.ts';
import { createChainId, type EvmChainId, type SolanaChainId } from '../chain/identity.ts';

export type TokenIdentityInput =
  | { kind: 'address'; chain: `eip155:${string}`; value: string }
  | { kind: 'mint'; chain: `solana:${string}`; value: string };
declare const tokenBrand: unique symbol;
export type TokenIdentity = Readonly<{ [tokenBrand]: true }> &
  (
    | Readonly<{ kind: 'address'; chain: EvmChainId; value: string }>
    | Readonly<{ kind: 'mint'; chain: SolanaChainId; value: string }>
  );

export function createTokenIdentity(input: TokenIdentityInput): TokenIdentity {
  if (typeof input !== 'object' || input === null) throw new TypeError('Invalid token identity');
  const chain = createChainId(input.chain);
  if (input.kind === 'address' && chain.startsWith('eip155:'))
    return Object.freeze({ kind: input.kind, chain, value: nonzeroAddress(input.value) }) as TokenIdentity;
  if (input.kind === 'mint' && chain.startsWith('solana:'))
    return Object.freeze({ kind: input.kind, chain, value: accountText(input.value) }) as TokenIdentity;
  throw new TypeError('Token kind does not match chain');
}

export function tokenIdentitiesEqual(left: TokenIdentity, right: TokenIdentity): boolean {
  return left.kind === right.kind && left.chain === right.chain && left.value === right.value;
}
