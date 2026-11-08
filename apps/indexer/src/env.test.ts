import { EnvError } from '@invictus/config';
import { describe, expect, it } from 'vitest';
import { loadEnv } from './env.ts';

describe('loadEnv', () => {
  it('accepts the environment name alone and leaves the chain selection absent', () => {
    expect(loadEnv({ INVICTUS_ENV: 'local' }).INDEXER_CHAINS).toBeUndefined();
  });

  it('parses the dedicated audit URL and rejects invalid URLs', () => {
    expect(loadEnv({ INVICTUS_ENV: 'local', AUDIT_RPC_ETHEREUM: 'https://audit.example/key' })).toMatchObject({
      AUDIT_RPC_ETHEREUM: 'https://audit.example/key',
    });
    expect(() => loadEnv({ INVICTUS_ENV: 'local', AUDIT_RPC_ETHEREUM: 'file:///tmp/rpc' })).toThrow(EnvError);
  });

  it('parses the chain selection into ids', () => {
    expect(loadEnv({ INVICTUS_ENV: 'local', INDEXER_CHAINS: 'eip155:4663, eip155:8453' }).INDEXER_CHAINS).toEqual([
      'eip155:4663',
      'eip155:8453',
    ]);
  });

  it.each([
    {},
    { INVICTUS_ENV: 'dev' },
    { INVICTUS_ENV: 'local', INDEXER_CHAINS: 'base' },
    { INVICTUS_ENV: 'local', INDEXER_CHAINS: 'foo:abc' },
    { INVICTUS_ENV: 'local', INDEXER_CHAINS: 'eip155:abc' },
    { INVICTUS_ENV: 'local', INDEXER_CHAINS: 'eip155:4663,eip155:abc' },
  ])('fails closed on %j', (source) => {
    expect(() => loadEnv(source)).toThrow(EnvError);
  });
});
