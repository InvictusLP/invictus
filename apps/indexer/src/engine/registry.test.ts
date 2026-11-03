import { createChainId } from '@invictus/core';
import { describe, expect, it } from 'vitest';
import {
  defineChain,
  defineConfig,
  defineProtocol,
  defineVariant,
  factory,
  finality,
  follow,
  type IndexerConfig,
  identity,
  time,
} from './define.ts';
import { buildRegistry, ConfigError, selectChains } from './registry.ts';

const abi = {
  factory: [
    {
      type: 'event',
      name: 'PoolCreated',
      inputs: [
        { name: 'token0', type: 'address', indexed: true },
        { name: 'pool', type: 'address', indexed: false },
      ],
    },
  ],
  pool: [
    {
      type: 'event',
      name: 'Swap',
      inputs: [{ name: 'amount0', type: 'int256', indexed: false }],
    },
  ],
} as const;

const base = createChainId('eip155:8453');
const robinhood = createChainId('eip155:4663');
const chain = (id: typeof base) =>
  defineChain({
    id,
    follow: follow.perBlock(),
    finality: finality.tag(),
    time: time.headerSeconds(),
    identity: identity.logIndex(),
    audit: { lag: 1 },
  });

const variant = (overrides: { handler?: string; at?: (typeof base)[] } = {}) =>
  defineVariant({
    name: 'v3',
    family: 'tick',
    sources: {
      Factory: { role: 'factory', abi: abi.factory },
      Pool: {
        role: 'pool',
        abi: abi.pool,
        address: factory({ source: 'Factory', event: 'PoolCreated', parameter: 'pool' }),
      },
    },
    deployments: (overrides.at ?? [robinhood]).map((c) => ({ chain: c, role: 'factory', address: '0x1' })),
    handlers: { 'Pool:Swap': () => {} },
  });

const config = (patch: Partial<IndexerConfig> = {}): IndexerConfig =>
  defineConfig({
    chains: [chain(base), chain(robinhood)],
    protocols: [defineProtocol({ name: 'uniswap', variants: { v3: variant() } })],
    enabled: [{ chain: robinhood, protocol: 'uniswap', variant: 'v3' }],
    ...patch,
  });

const problemsOf = (value: IndexerConfig): readonly string[] => {
  try {
    buildRegistry(value);
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
  return [];
};

describe('buildRegistry', () => {
  it('builds the matrix and the handler table from a valid configuration', () => {
    const registry = buildRegistry(config());
    expect(registry.pairs.map((pair) => `${pair.chain.id} ${pair.protocol}/${pair.variant.name}`)).toEqual([
      'eip155:4663 uniswap/v3',
    ]);
    expect([...(registry.pairs[0]?.handlers.keys() ?? [])]).toEqual(['Pool:Swap']);
    expect(registry.pairsOf(base)).toEqual([]);
    expect(registry.pairsOf(robinhood)).toHaveLength(1);
  });

  it.each([
    [
      'an unknown chain',
      { enabled: [{ chain: createChainId('eip155:1'), protocol: 'uniswap', variant: 'v3' }] },
      'unknown chain',
    ],
    ['an unknown protocol', { enabled: [{ chain: robinhood, protocol: 'sushi', variant: 'v3' }] }, 'unknown protocol'],
    ['an unknown variant', { enabled: [{ chain: robinhood, protocol: 'uniswap', variant: 'v9' }] }, 'unknown variant'],
    [
      'a pair without a deployment',
      { enabled: [{ chain: base, protocol: 'uniswap', variant: 'v3' }] },
      'no deployment',
    ],
    [
      'a pair enabled twice',
      {
        enabled: [
          { chain: robinhood, protocol: 'uniswap', variant: 'v3' },
          { chain: robinhood, protocol: 'uniswap', variant: 'v3' },
        ],
      },
      'enabled twice',
    ],
  ])('fails on %s', (_name, patch, expected) => {
    expect(problemsOf(config(patch)).join('\n')).toContain(expected);
  });

  it('reports every problem at once', () => {
    const problems = problemsOf(
      config({
        enabled: [
          { chain: base, protocol: 'uniswap', variant: 'v3' },
          { chain: robinhood, protocol: 'sushi', variant: 'v3' },
        ],
      }),
    );
    expect(problems).toHaveLength(2);
  });

  const withSources = (sources: Parameters<typeof defineVariant>[0]['sources'], handlers = {}) =>
    config({
      protocols: [
        defineProtocol({
          name: 'uniswap',
          variants: {
            v3: defineVariant({
              name: 'v3',
              family: 'tick',
              sources,
              deployments: [{ chain: robinhood, role: 'factory', address: '0x1' }],
              handlers,
            }),
          },
        }),
      ],
    });
  const factorySource = { role: 'factory', abi: abi.factory } as const;
  const poolWith = (ref: ReturnType<typeof factory>) => ({ role: 'pool', abi: abi.pool, address: ref }) as const;

  it('fails on a factory child that names an unknown parent source', () => {
    const sources = {
      Factory: factorySource,
      Pool: poolWith(factory({ source: 'Missing', event: 'PoolCreated', parameter: 'pool' })),
    };
    expect(problemsOf(withSources(sources)).join('\n')).toContain('unknown factory source Missing');
  });

  it('fails on a factory event or parameter the ABI lacks', () => {
    const noEvent = {
      Factory: factorySource,
      Pool: poolWith(factory({ source: 'Factory', event: 'Nope', parameter: 'pool' })),
    };
    const noParameter = {
      Factory: factorySource,
      Pool: poolWith(factory({ source: 'Factory', event: 'PoolCreated', parameter: 'nope' })),
    };
    expect(problemsOf(withSources(noEvent)).join('\n')).toContain('no event Nope');
    expect(problemsOf(withSources(noParameter)).join('\n')).toContain('no parameter nope');
  });

  it('fails on a pool source without a factory rule', () => {
    const sources = { Factory: factorySource, Pool: { role: 'pool', abi: abi.pool } } as const;
    expect(problemsOf(withSources(sources)).join('\n')).toContain('has no factory()');
  });

  it('fails on a handler that names an unknown source or event', () => {
    const sources = {
      Factory: factorySource,
      Pool: poolWith(factory({ source: 'Factory', event: 'PoolCreated', parameter: 'pool' })),
    };
    const problems = problemsOf(withSources(sources, { 'Ghost:Swap': () => {}, 'Pool:Burn': () => {} })).join('\n');
    expect(problems).toContain('unknown source Ghost');
    expect(problems).toContain('Pool:Burn names unknown event');
  });
});

describe('selectChains', () => {
  const registry = buildRegistry(config());

  it('keeps everything without a selection', () => {
    expect(selectChains(registry, undefined)).toBe(registry);
  });

  it('restricts chains and pairs to the selection', () => {
    expect(selectChains(registry, [base]).pairs).toEqual([]);
    expect(selectChains(registry, [robinhood]).chains.map((c) => c.id)).toEqual([robinhood]);
  });

  it('fails on a chain the configuration does not know', () => {
    expect(() => selectChains(registry, ['eip155:1'])).toThrow(ConfigError);
  });
});
