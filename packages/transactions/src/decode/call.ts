export type Hex = `0x${string}`;

/** A call a transaction makes: its target, its calldata and the native value it sends. */
export type Call = Readonly<{ to: Hex; data: Hex; value: bigint }>;

/** A call that does one thing a registered contract's entry names: the end of the decoding of a call tree. */
export type Leaf = Readonly<{
  chain: string;
  /** The target in lower case. */
  to: Hex;
  selector: Hex;
  /** The entry's name for the function, for example `mint`. */
  name: string;
  /** What the entry's decoder made of the calldata. */
  args: unknown;
  value: bigint;
  /** Where the call sits in the tree: the index at each level, from the outermost call down. */
  path: readonly number[];
}>;

export type RefusalReason =
  | 'unknown-target'
  | 'unknown-selector'
  | 'undecodable'
  | 'wrapper-value'
  | 'too-deep'
  | 'too-many-calls'
  | 'too-many-bytes';

/** Why a call tree was refused and where; nothing of the calldata is kept, so a refusal can be logged. */
export type Refusal = Readonly<{ reason: RefusalReason; path: readonly number[] }>;

export type Decoded = { ok: true; leaves: readonly Leaf[] } | { ok: false; refusal: Refusal };
