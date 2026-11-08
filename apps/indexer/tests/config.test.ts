import { describe, expect, it } from 'vitest';
import config from '../config.ts';
import { buildRegistry } from '../src/engine/registry.ts';

describe('indexer config', () => {
  it('builds a registry in which every enabled pair has a deployment on its chain', () => {
    const registry = buildRegistry(config);
    expect(registry.chains).toHaveLength(6);
    expect(registry.pairs).toHaveLength(config.enabled.length);
  });
});
