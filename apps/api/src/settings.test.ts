import { loadSettings } from '@invictus/config';
import { describe, expect, it, vi } from 'vitest';
import { defaultSettings, settingsSchemas } from './settings.ts';

const gate = defaultSettings['api.gate'];

describe('api settings', () => {
  it.each(Object.keys(settingsSchemas) as (keyof typeof settingsSchemas)[])(
    '%s: the default passes its schema',
    (key) => {
      expect(settingsSchemas[key].safeParse(defaultSettings[key]).success).toBe(true);
    },
  );

  it('defaults a missing CORS setting to 600 seconds', async () => {
    const settings = await loadSettings({
      schemas: settingsSchemas,
      defaults: defaultSettings,
      read: async () => [],
      onInvalid: vi.fn(),
      onError: vi.fn(),
      refreshMs: 3_600_000,
    });
    try {
      expect(settings.current()['api.cors'].maxAgeSeconds).toBe(600);
    } finally {
      settings.stop();
    }
  });

  it('refuses a drain bound that the whole-stop bound does not exceed', () => {
    const runtime = defaultSettings['api.runtime'];
    const parse = (drainTimeoutMs: number) =>
      settingsSchemas['api.runtime'].safeParse({ ...runtime, drainTimeoutMs, stopTimeoutMs: 30_000 }).success;
    expect(parse(29_999)).toBe(true);
    expect(parse(30_000)).toBe(false);
  });

  it('accepts costs equal to the smaller burst', () => {
    expect(
      settingsSchemas['api.gate'].safeParse({
        ...gate,
        public: { ...gate.public, burst: 5 },
        private: { ...gate.private, burst: 6 },
        readCost: 5,
        writeCost: 5,
        costs: { first: 5, second: 4 },
      }).success,
    ).toBe(true);
  });

  it.each(['public', 'private'] as const)('rejects each cost exceeding the %s burst', (bucket) => {
    const limits = { ...gate, [bucket]: { ...gate[bucket], burst: 10 } };
    for (const cost of [{ readCost: 11 }, { writeCost: 11 }, { costs: { first: 1, second: 11 } }]) {
      expect(settingsSchemas['api.gate'].safeParse({ ...limits, ...cost }).success).toBe(false);
    }
  });

  it('rejects a slow-socket soft bound above the hard one', () => {
    const live = defaultSettings['api.live'];
    const slow = { ...live.slow, softBytes: live.slow.hardBytes + 1 };
    expect(settingsSchemas['api.live'].safeParse({ ...live, slow }).success).toBe(false);
  });

  it('rejects a maximum life past what a timer holds', () => {
    const live = defaultSettings['api.live'];
    expect(settingsSchemas['api.live'].safeParse({ ...live, maxLifeMs: 2_147_483_647 }).success).toBe(true);
    expect(settingsSchemas['api.live'].safeParse({ ...live, maxLifeMs: 2_147_483_648 }).success).toBe(false);
  });

  it('keeps the process cap at or above one socket and the default above the per-caller cap', () => {
    const live = defaultSettings['api.live'];
    expect(settingsSchemas['api.live'].safeParse({ ...live, maxSockets: 0 }).success).toBe(false);
    expect(live.maxSockets).toBeGreaterThanOrEqual(live.maxSocketsPerCaller);
  });

  it('reports and defaults an invalid gate setting on refresh', async () => {
    let value = { ...gate, readCost: 3 };
    const onInvalid = vi.fn();
    const settings = await loadSettings({
      schemas: settingsSchemas,
      defaults: defaultSettings,
      read: async () => [
        { key: 'api.runtime', value: defaultSettings['api.runtime'] },
        { key: 'api.shed', value: defaultSettings['api.shed'] },
        { key: 'api.cache', value: defaultSettings['api.cache'] },
        { key: 'api.log', value: defaultSettings['api.log'] },
        { key: 'api.cors', value: defaultSettings['api.cors'] },
        { key: 'api.csp', value: defaultSettings['api.csp'] },
        { key: 'api.network', value: defaultSettings['api.network'] },
        { key: 'api.market', value: defaultSettings['api.market'] },
        { key: 'api.live', value: defaultSettings['api.live'] },
        { key: 'api.attention', value: defaultSettings['api.attention'] },
        { key: 'api.account', value: defaultSettings['api.account'] },
        { key: 'api.gate', value },
      ],
      onInvalid,
      onError: vi.fn(),
      refreshMs: 3_600_000,
    });
    try {
      expect(settings.current()['api.gate'].readCost).toBe(3);
      value = { ...gate, readCost: gate.public.burst + 1 };
      await settings.refresh();
      expect(settings.current()['api.gate']).toEqual(gate);
      expect(onInvalid).toHaveBeenCalledExactlyOnceWith('api.gate');
    } finally {
      settings.stop();
    }
  });

  it('keeps a stored api.market row that predates the rates and security bounds', () => {
    const {
      ratesStaleAfterSeconds: _rates,
      securityStaleAfterSeconds: _security,
      ...stored
    } = defaultSettings['api.market'];
    expect(settingsSchemas['api.market'].parse({ ...stored, staleAfterSeconds: 60 })).toEqual({
      ...defaultSettings['api.market'],
      staleAfterSeconds: 60,
    });
  });
});
