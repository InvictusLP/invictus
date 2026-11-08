import { solanaChain } from '@invictus/chains';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  env: { INDEXER_CHAINS: [] as string[], INVICTUS_ENV: 'local' },
  info: vi.fn(),
  logger: vi.fn(),
  start: vi.fn(async () => ({ stop: vi.fn() })),
}));
vi.mock('./env.ts', () => ({ loadEnv: () => mocks.env }));
vi.mock('@invictus/observability', () => ({ createLogger: mocks.logger }));
vi.mock('./indexer.ts', () => ({ startIndexer: mocks.start }));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.logger.mockReturnValue({ info: mocks.info });
});

describe('startup reporting', () => {
  it.each([
    ['Solana only', [solanaChain.id]],
    ['mixed chains', ['eip155:1', solanaChain.id]],
    ['EVM only', ['eip155:1']],
    ['duplicate Solana selection', [solanaChain.id, solanaChain.id]],
  ])('reports %s once per selected chain', async (_name, ids) => {
    mocks.env.INDEXER_CHAINS = ids;
    const beforeTerm = process.listeners('SIGTERM');
    const beforeInt = process.listeners('SIGINT');
    try {
      await import('./main.ts');
      const unique = [...new Set(ids)];
      expect(mocks.logger).toHaveBeenCalledWith(expect.objectContaining({ role: unique.join(',') }));
      expect(mocks.info).toHaveBeenCalledWith(expect.objectContaining({ chains: unique.length }), 'indexer starting');
      expect(mocks.start).toHaveBeenCalledTimes(1);
    } finally {
      for (const listener of process.listeners('SIGTERM'))
        if (!beforeTerm.includes(listener)) process.removeListener('SIGTERM', listener);
      for (const listener of process.listeners('SIGINT'))
        if (!beforeInt.includes(listener)) process.removeListener('SIGINT', listener);
    }
  });
});
