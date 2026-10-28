import { createChainId, type EvmChainId, type SolanaChainId } from '../chain/index.ts';

export type BlockReferenceInput =
  | { kind: 'block'; chain: `eip155:${string}`; number: bigint; hash: string }
  | { kind: 'slot'; chain: `solana:${string}`; number: bigint; hash?: never };
declare const blockBrand: unique symbol;
export type BlockReference = Readonly<{ [blockBrand]: true }> &
  (
    | Readonly<{ kind: 'block'; chain: EvmChainId; number: bigint; hash: string }>
    | Readonly<{ kind: 'slot'; chain: SolanaChainId; number: bigint; hash?: never }>
  );

export function createBlockReference(input: BlockReferenceInput): BlockReference {
  if (typeof input !== 'object' || input === null) throw new TypeError('Invalid block reference');
  const chain = createChainId(input.chain);
  if (typeof input.number !== 'bigint' || input.number < 0n) throw new TypeError('Invalid block or slot number');
  if (input.kind === 'slot' && chain.startsWith('solana:')) {
    if ('hash' in input) throw new TypeError('Slot reference cannot carry a hash');
    // Identifies a slot, not a fork or finality guarantee.
    return Object.freeze({ kind: input.kind, chain, number: input.number }) as BlockReference;
  }
  if (input.kind === 'block' && chain.startsWith('eip155:')) {
    if (typeof input.hash !== 'string' || input.hash.trim() !== input.hash || !/^0x[0-9a-fA-F]{64}$/.test(input.hash))
      throw new TypeError('Invalid EVM block hash');
    return Object.freeze({
      kind: input.kind,
      chain,
      number: input.number,
      hash: input.hash.toLowerCase(),
    }) as BlockReference;
  }
  throw new TypeError('Block reference kind does not match chain');
}

export function blockReferencesEqual(left: BlockReference, right: BlockReference): boolean {
  return (
    left.kind === right.kind && left.chain === right.chain && left.number === right.number && left.hash === right.hash
  );
}
