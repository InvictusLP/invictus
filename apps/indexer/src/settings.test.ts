import { describe, expect, it } from 'vitest';
import { engineSettingsSchema, loadIndexerSettings, settingDefaults, settingSchemas } from './settings.ts';

describe('indexer settings', () => {
  it('has a default that passes the schema of every key', () => {
    for (const [name, schema] of Object.entries(settingSchemas))
      expect(schema.safeParse(settingDefaults[name as keyof typeof settingDefaults]).success, name).toBe(true);
  });

  it.each([
    { ringSize: 8 },
    { publishConcurrency: 0 },
    { swapStreamLength: 49 },
    { swapStreamTtlSeconds: 0 },
    { verifyQueue: -1 },
    { unknown: 1 },
  ])('rejects %j', (patch) => {
    expect(engineSettingsSchema.safeParse({ ...settingDefaults['indexer.engine'], ...patch }).success).toBe(false);
  });

  it('uses the default of a key whose row is missing or invalid, and the stored value of a valid one', async () => {
    const invalid: string[] = [];
    const settings = await loadIndexerSettings({
      read: async () => [
        {
          key: 'indexer.audit',
          value: { queueCapacity: 5, span: 10, receiptConcurrency: 2, headerConcurrency: 2, retryMs: 5000 },
        },
        { key: 'indexer.follow', value: { margin: -1 } },
      ],
      onInvalid: (key) => invalid.push(key),
      onError: () => undefined,
      refreshMs: 60_000,
    });
    settings.stop();
    expect(settings.current()['indexer.audit'].queueCapacity).toBe(5);
    expect(settings.current()['indexer.follow']).toEqual(settingDefaults['indexer.follow']);
    expect(invalid.sort()).toEqual(['indexer.engine', 'indexer.follow', 'indexer.runtime', 'indexer.solana']);
  });
});
