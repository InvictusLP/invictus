import type { ChainId } from '@invictus/core';
import type { ChainModule, Handler, IndexerConfig, Source, Variant } from './define.ts';

/** Every problem of a configuration, found at start so nothing runs half-valid. */
export class ConfigError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`Invalid indexer configuration:\n${problems.map((p) => `- ${p}`).join('\n')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

type RegistryPair = Readonly<{
  chain: ChainModule;
  protocol: string;
  variant: Variant;
  /** `<Source>:<Event>` to its handler. */
  handlers: ReadonlyMap<string, Handler<never>>;
}>;

export type Registry = Readonly<{
  chains: readonly ChainModule[];
  /** The chain × variant matrix: only enabled pairs, in config order. */
  pairs: readonly RegistryPair[];
  pairsOf(chain: ChainId): readonly RegistryPair[];
}>;

type Problems = string[];

const eventsOf = (source: Source): ReadonlyMap<string, readonly string[]> =>
  new Map(
    source.abi.flatMap((item) =>
      item.type === 'event' ? [[item.name, item.inputs.map((input) => input.name ?? '')] as const] : [],
    ),
  );

function checkVariant(label: string, variant: Variant, problems: Problems): void {
  const events = new Map(Object.entries(variant.sources).map(([name, source]) => [name, eventsOf(source)]));
  for (const [name, source] of Object.entries(variant.sources)) {
    const ref = source.address;
    if (source.role === 'pool' && ref === undefined) problems.push(`${label}: pool source ${name} has no factory()`);
    if (source.role === 'factory' && ref !== undefined)
      problems.push(`${label}: factory source ${name} has an address rule`);
    if (ref === undefined) continue;
    const parent = variant.sources[ref.source];
    if (parent?.role !== 'factory') problems.push(`${label}: ${name} names unknown factory source ${ref.source}`);
    const inputs = events.get(ref.source)?.get(ref.event);
    if (parent?.role === 'factory' && inputs === undefined)
      problems.push(`${label}: factory ${ref.source} has no event ${ref.event}`);
    else if (inputs !== undefined && !inputs.includes(ref.parameter))
      problems.push(`${label}: event ${ref.source}:${ref.event} has no parameter ${ref.parameter}`);
  }
  for (const key of Object.keys(variant.handlers)) {
    const [sourceName = '', eventName = ''] = key.split(':');
    if (!events.has(sourceName)) problems.push(`${label}: handler ${key} names unknown source ${sourceName}`);
    else if (!events.get(sourceName)?.has(eventName)) problems.push(`${label}: handler ${key} names unknown event`);
  }
}

/**
 * Builds the chain × variant matrix and the handler table, failing with every problem found: an unknown chain,
 * protocol, variant, factory or event, and a pair on a chain without a deployment.
 */
export function buildRegistry(config: IndexerConfig): Registry {
  const problems: Problems = [];
  const chains = new Map(config.chains.map((chain) => [chain.id, chain]));
  const protocols = new Map(config.protocols.map((protocol) => [protocol.name, protocol]));
  if (chains.size !== config.chains.length) problems.push('a chain is declared twice');
  if (protocols.size !== config.protocols.length) problems.push('a protocol is declared twice');

  for (const protocol of config.protocols)
    for (const [name, variant] of Object.entries(protocol.variants)) {
      if (variant.name !== name) problems.push(`${protocol.name}/${name}: variant is named ${variant.name}`);
      checkVariant(`${protocol.name}/${name}`, variant, problems);
    }

  const seen = new Set<string>();
  const pairs: RegistryPair[] = [];
  for (const { chain: chainId, protocol: protocolName, variant: variantName } of config.enabled) {
    const label = `${chainId} ${protocolName}/${variantName}`;
    if (seen.has(label)) problems.push(`${label}: enabled twice`);
    seen.add(label);
    const chain = chains.get(chainId);
    const protocol = protocols.get(protocolName);
    const variant = protocol?.variants[variantName];
    if (chain === undefined) problems.push(`${label}: unknown chain`);
    if (protocol === undefined) problems.push(`${label}: unknown protocol`);
    else if (variant === undefined) problems.push(`${label}: unknown variant`);
    if (chain === undefined || variant === undefined) continue;
    if (!variant.deployments.some((deployment) => deployment.chain === chainId))
      problems.push(`${label}: no deployment on this chain`);
    else pairs.push({ chain, protocol: protocolName, variant, handlers: new Map(Object.entries(variant.handlers)) });
  }

  if (problems.length > 0) throw new ConfigError(problems);
  return {
    chains: config.chains,
    pairs,
    pairsOf: (chain) => pairs.filter((pair) => pair.chain.id === chain),
  };
}

/** The registry restricted to `ids` (`INDEXER_CHAINS`); an id the config does not know fails at start. */
export function selectChains(registry: Registry, ids: readonly string[] | undefined): Registry {
  if (ids === undefined) return registry;
  const unknown = ids.filter((id) => !registry.chains.some((chain) => chain.id === id));
  if (unknown.length > 0) throw new ConfigError(unknown.map((id) => `INDEXER_CHAINS names unknown chain ${id}`));
  const chains = registry.chains.filter((chain) => ids.includes(chain.id));
  const pairs = registry.pairs.filter((pair) => ids.includes(pair.chain.id));
  return { chains, pairs, pairsOf: (chain) => pairs.filter((pair) => pair.chain.id === chain) };
}
