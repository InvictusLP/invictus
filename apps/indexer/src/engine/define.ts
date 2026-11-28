import type { ChainId } from '@invictus/core';
import type { Currency } from '@invictus/protocols';
import type { Abi, GetEventArgs, Hex } from 'viem';

/** The live fields of one pool as the batch changes them in memory; `null` is not known, never zero. */
export type PoolDraft = {
  sqrtPrice: bigint | null;
  tick: number | null;
  liquidity: bigint | null;
  /** What a constant-product pool holds, from its `Sync`. */
  reserve0: bigint | null;
  reserve1: bigint | null;
  /** A bin pool's active bin and its step in basis points, which the pool row holds; unknown is `null`, never zero. */
  activeBinId: number | null;
  binStep: number | null;
  feePpb: bigint | null;
  /** Protocol facts that are not columns (a v4 pool's hook), stored with the pool's state. */
  extra: Record<string, unknown>;
};

/** A pool nothing is known about yet: every figure is unknown, not zero. */
export const emptyDraft = (): PoolDraft => ({
  sqrtPrice: null,
  tick: null,
  liquidity: null,
  reserve0: null,
  reserve1: null,
  activeBinId: null,
  binStep: null,
  feePpb: null,
  extra: {},
});

/** What a creation event announces about a pool. */
export type PoolInfo = Readonly<{
  token0: Currency;
  token1: Currency;
  /** `null` is a fee set per swap by a hook. */
  feePpb: bigint | null;
  /** A tick pool's spacing; `null` for a constant-product or bin pool, which have none. */
  tickSpacing: number | null;
  /** A bin pool's step in basis points, which the pool's price and the distance between its bins follow. */
  binStep?: number;
  /** The hook contract of a pool that has one. */
  hook?: string;
  extra?: Readonly<Record<string, unknown>>;
}>;

/**
 * A swap as a handler reads it, from the pool's point of view: `amount0` and `amount1` are the pool's balance changes,
 * positive for the token it received. The engine adds where and when the swap happened.
 */
export type SwapFields = Readonly<
  {
    amount0: bigint;
    amount1: bigint;
    feePpb: bigint | null;
    sender: string;
  } & (
    | {
        sqrtPrice: bigint;
        tick: number;
        liquidity: bigint;
        reserve0?: never;
        reserve1?: never;
        activeBinId?: never;
        priceX128?: never;
        executionPriceX128?: never;
      }
    // A constant-product pool's swap carries the reserves it left, which are its price. A stable-curve pool's reserves
    // are not its price: its swap also carries its own execution price, which is.
    | {
        reserve0: bigint;
        reserve1: bigint;
        executionPriceX128?: bigint;
        sqrtPrice?: never;
        tick?: never;
        liquidity?: never;
        activeBinId?: never;
        priceX128?: never;
      }
    // A bin pool's swap carries the bin it left active and that bin's price (token1 per token0 in base units, 128.128).
    | {
        activeBinId: number;
        priceX128: bigint;
        sqrtPrice?: never;
        tick?: never;
        liquidity?: never;
        reserve0?: never;
        reserve1?: never;
        executionPriceX128?: never;
      }
    // An oracle pool leaves no price behind: the swap's own execution price (token1 per token0 in base units,
    // 128.128, floored) is all it carries, and the stored row's amounts give the same figure.
    | {
        executionPriceX128: bigint;
        activeBinId?: never;
        priceX128?: never;
        sqrtPrice?: never;
        tick?: never;
        liquidity?: never;
        reserve0?: never;
        reserve1?: never;
      }
  )
>;

/** Liquidity added (positive) or removed (negative) on the ticks `[tickLower, tickUpper)` of a tick-spacing pool. */
export type LiquidityFields = Readonly<{ tickLower: number; tickUpper: number; liquidityDelta: bigint }>;

/** What a handler may touch. Nothing on it returns a promise: the engine loaded every pool the batch needs. */
export interface Context {
  readonly chain: ChainId;
  readonly pools: {
    /** The draft of a pool the batch knows; a pool nobody loaded or registered is a defect and throws. */
    get(pool: string): PoolDraft;
    /** Registers a pool a creation event announced, with an empty draft. */
    add(pool: string, info: PoolInfo): PoolDraft;
  };
  readonly events: {
    reserves(fields: { reserve0: bigint; reserve1: bigint }): void;
    swap(fields: SwapFields): void;
    /** Counts a swap whose pool metadata is unavailable, without emitting a row. */
    skipSwap(): void;
    /** A change of the pool's liquidity; a zero delta is not a change and is dropped. */
    liquidity(fields: LiquidityFields): void;
  };
}

export type Follow = Readonly<{ kind: 'per-block' } | { kind: 'range'; coalesceMs: number; maxSpan: number }>;
export type Finality = Readonly<
  { kind: 'instant' } | { kind: 'depth'; forkBound: number } | { kind: 'tag' } | { kind: 'solana' }
>;
export type TimeSource = Readonly<{ kind: 'header-seconds' | 'header-milliseconds' | 'slot' }>;
export type IdentityScheme = Readonly<{ kind: 'log-index' | 'ordinal' | 'slot-order' }>;

/** How each chain module picks its strategies; the engine runs any combination. */
export const follow = {
  perBlock: (): Follow => ({ kind: 'per-block' }),
  range: (options: { coalesceMs: number; maxSpan: number }): Follow => ({ kind: 'range', ...options }),
};
export const finality = {
  instant: (): Finality => ({ kind: 'instant' }),
  depth: (options: { forkBound: number }): Finality => ({ kind: 'depth', ...options }),
  tag: (): Finality => ({ kind: 'tag' }),
  solana: (): Finality => ({ kind: 'solana' }),
};
export const time = {
  headerSeconds: (): TimeSource => ({ kind: 'header-seconds' }),
  headerMilliseconds: (): TimeSource => ({ kind: 'header-milliseconds' }),
  slot: (): TimeSource => ({ kind: 'slot' }),
};
export const identity = {
  logIndex: (): IdentityScheme => ({ kind: 'log-index' }),
  ordinal: (): IdentityScheme => ({ kind: 'ordinal' }),
  slotOrder: (): IdentityScheme => ({ kind: 'slot-order' }),
};

export type ChainModule = Readonly<{
  id: ChainId;
  follow: Follow;
  finality: Finality;
  time: TimeSource;
  identity: IdentityScheme;
  /** Blocks the auditor stays behind its own head. */
  audit: Readonly<{ lag: number }>;
}>;

export const defineChain = (module: ChainModule): ChainModule => module;

/** An address that is learned from an event of a factory source, then verified on chain before it counts. */
export type FactoryRef = Readonly<{ kind: 'factory'; source: string; event: string; parameter: string }>;

export const factory = (ref: Omit<FactoryRef, 'kind'>): FactoryRef => ({ kind: 'factory', ...ref });

/** Calls answered by the chain in one round; a member that reverts is `{ ok: false }` and never fails the others. */
export type ChainRead = (
  members: readonly Readonly<{ target: Hex; callData: Hex }>[],
) => Promise<readonly Readonly<{ ok: true; data: Hex } | { ok: false }>[]>;

export type Source = Readonly<{
  /** Filters factory-announced children before discovery and registration. */
  acceptCreated?: (args: readonly Readonly<Record<string, unknown>>[], read: ChainRead) => Promise<readonly boolean[]>;
  role: 'factory' | 'pool';
  abi: Abi;
  /** A pool source takes its address from a factory event. */
  address?: FactoryRef;
  /**
   * Which pool an event of this source is about, when it is not the emitter: a singleton manager names it in the
   * event. The pool is then keyed `<emitter>:<name>`.
   */
  poolOf?: (args: Readonly<Record<string, unknown>>) => string;
  /**
   * Decides which of these emitters are pools of the factories (lower-case addresses of the parent source on this
   * chain), answering in the order asked. It reads only through `read`, which throws when the chain cannot be asked.
   */
  verify?: (
    addresses: readonly string[],
    read: ChainRead,
    factories: readonly string[],
  ) => Promise<readonly ('ours' | 'foreign')[]>;
}>;
type Sources = Readonly<Record<string, Source>>;

type EventNameOf<A extends Abi> = Extract<A[number], { type: 'event' }>['name'];
type HandlerKey<S extends Sources> = {
  [K in keyof S & string]: `${K}:${EventNameOf<S[K]['abi']>}`;
}[keyof S & string];
type ArgsOf<S extends Sources, Key extends string> = Key extends `${infer K}:${infer E}`
  ? K extends keyof S & string
    ? S[K]['abi'] extends infer A extends Abi
      ? E extends EventNameOf<A>
        ? // An ABI read from JSON has no literal event names: its arguments are checked by the strict decoder instead.
          string extends EventNameOf<A>
          ? Readonly<Record<string, unknown>>
          : GetEventArgs<A, E, { EnableUnion: false; IndexedOnly: false; Required: true }>
        : never
      : never
    : never
  : never;

type EventInput<Args> = Readonly<{ args: Args; pool: string; timeMs: number }>;
export type Handler<Args = unknown> = (input: { event: EventInput<Args>; context: Context }) => void;

/** One deployed address of a variant. */
type VariantDeployment = Readonly<{ chain: ChainId; role: string; address: string }>;

export type VariantInput<S extends Sources> = Readonly<{
  name: string;
  family: 'tick' | 'singleton' | 'bin' | 'reserve' | 'oracle';
  sources: S;
  /** Where this variant exists; a pair is enabled only on a chain that has a deployment. */
  deployments: readonly VariantDeployment[];
  /** Keyed `<Source>:<Event>`, typed from each source's ABI. Handlers are synchronous and never read the chain. */
  handlers: { readonly [K in HandlerKey<S>]?: Handler<ArgsOf<S, K>> };
}>;

export type Variant = Readonly<{
  name: string;
  family: VariantInput<Sources>['family'];
  sources: Sources;
  deployments: readonly VariantDeployment[];
  handlers: Readonly<Record<string, Handler<never>>>;
}>;

export const defineVariant = <const S extends Sources>(variant: VariantInput<S>): Variant =>
  variant as unknown as Variant;

export type ProtocolModule = Readonly<{ name: string; variants: Readonly<Record<string, Variant>> }>;

export const defineProtocol = (module: ProtocolModule): ProtocolModule => module;

/** A (chain, protocol, variant) the indexer runs. */
type EnabledPair = Readonly<{ chain: ChainId; protocol: string; variant: string }>;

export type IndexerConfig = Readonly<{
  chains: readonly ChainModule[];
  protocols: readonly ProtocolModule[];
  enabled: readonly EnabledPair[];
}>;

export const defineConfig = (config: IndexerConfig): IndexerConfig => config;
