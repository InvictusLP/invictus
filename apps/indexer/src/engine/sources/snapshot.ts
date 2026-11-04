/** What an emitting address is: the enabled pair it belongs to and the name of its source in that variant. */
export type SourceEntry = Readonly<{ pair: string; source: string }>;

/** The addresses that are ours, by lower-case address. Memory is O(P) for P followed addresses. */
export type Snapshot = Readonly<{
  get(address: string): SourceEntry | undefined;
  /** Adds an address; an address that is already ours keeps its first entry. Returns whether it was new. */
  add(address: string, entry: SourceEntry): boolean;
  size(): number;
}>;

export function createSnapshot(seed: Iterable<readonly [address: string, entry: SourceEntry]> = []): Snapshot {
  const entries = new Map<string, SourceEntry>();
  const add = (address: string, entry: SourceEntry): boolean => {
    if (entries.has(address)) return false;
    entries.set(address, entry);
    return true;
  };
  for (const [address, entry] of seed) add(address, entry);
  return { get: (address) => entries.get(address), add, size: () => entries.size };
}
