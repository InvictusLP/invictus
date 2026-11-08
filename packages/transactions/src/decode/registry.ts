import type { Call, Hex } from './call.ts';

/** A function that does one thing: its calldata decodes to arguments, or the decoder throws. */
export type LeafEntry = Readonly<{ kind: 'leaf'; name: string; decode: (data: Hex) => unknown }>;
/** A function that only calls others (`multicall`): its calldata unwraps to the calls it makes, or the unwrapper throws. */
export type WrapperEntry = Readonly<{
  kind: 'wrapper';
  name: string;
  /** Check child count and charge every materialized byte before allocating children, including aliases. */
  unwrap: (
    data: Hex,
    call: Call,
    budget: { checkCalls: (count: number) => void; chargeBytes: (bytes: number) => void },
  ) => readonly Call[];
}>;
export type SelectorEntry = LeafEntry | WrapperEntry;

/** A contract INVICTUS may call on a chain, and the functions it may call on it. Anything not listed is refused. */
export type ContractEntry = Readonly<{
  chain: string;
  address: Hex;
  name: string;
  /** By the four-byte selector in lower case, `0x` and eight hex digits. */
  selectors: Readonly<Record<Hex, SelectorEntry>>;
}>;

export type Registry = Readonly<{
  contract: (chain: string, address: Hex) => ContractEntry | undefined;
}>;

const keyOf = (chain: string, address: string) => `${chain}:${address.toLowerCase()}`;

/** A registry of the given contracts. Two entries for one (chain, address) are a mistake, not an override. */
export function createRegistry(entries: readonly ContractEntry[]): Registry {
  const byKey = new Map<string, ContractEntry>();
  for (const entry of entries) {
    const key = keyOf(entry.chain, entry.address);
    if (byKey.has(key)) throw new Error(`contract registered twice: ${key}`);
    byKey.set(key, entry);
  }
  return { contract: (chain, address) => byKey.get(keyOf(chain, address)) };
}
