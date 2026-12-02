import { loadSettings } from '@invictus/config';
import { compareRatios, parseRatio } from '@invictus/core';
import { settingsSchema } from '@invictus/schemas';
import { describe, expect, it, vi } from 'vitest';
import receipts from '../tests/fixtures/swap-receipts.json' with { type: 'json' };
import { defaultSettings, settingsSchemas } from './settings.ts';

const gate = defaultSettings['api.gate'];

describe('api settings', () => {
  it.each(Object.keys(settingsSchemas) as (keyof typeof settingsSchemas)[])(
    '%s: the default passes its schema',
    (key) => {
      expect(settingsSchemas[key].safeParse(defaultSettings[key]).success).toBe(true);
    },
  );

  describe('api.quote', () => {
    const schema = settingsSchemas['api.quote'];
    const slippage = defaultSettings['api.quote'].autoSlippagePercent;

    it('has an auto slippage for every token category, never lower for a riskier one', () => {
      expect(Object.keys(slippage)).toEqual(['pegged', 'high', 'mid', 'low', 'micro', 'fresh']);
      const values = Object.values(slippage).map((value) => parseRatio(value));
      for (const [index, value] of values.entries()) {
        const next = values[index + 1];
        if (next) expect(compareRatios(value, next)).toBeLessThanOrEqual(0);
      }
    });

    it.each(['invalid', '1\n', '1'.repeat(1025)])('rejects unparseable slippage without throwing', (mid) => {
      expect(schema.safeParse({ autoSlippagePercent: { ...slippage, mid } }).success).toBe(false);
    });

    it.each([
      ['0.01', true],
      ['50', true],
      ['0.009999999999999999', false],
      ['50.000000000000000001', false],
    ])('validates slippage %s against the inclusive bounds', (mid, accepted) => {
      expect(schema.safeParse({ autoSlippagePercent: { ...slippage, mid } }).success).toBe(accepted);
    });

    it('defaults each swap gas figure to the median gasUsed of its recorded single-swap receipts', () => {
      const median = (values: number[]) => {
        const sorted = [...values].sort((a, b) => a - b);
        return sorted[Math.floor(sorted.length / 2)] as number; // an odd count in every recording
      };
      for (const target of receipts.targets) {
        expect(target.receipts.length % 2, target.variant).toBe(1);
        const key = `${target.chain}/${target.protocol}/${target.variant}`;
        expect((defaultSettings['api.quote'].swapGasUnits as Record<string, number>)[key], key).toBe(
          median(target.receipts.map((r) => r.gasUsed)),
        );
      }
      expect(Object.keys(defaultSettings['api.quote'].swapGasUnits)).toHaveLength(receipts.targets.length);
    });

    it('preserves custom slippage from a stored row that predates swapGasUnits', async () => {
      const autoSlippagePercent = { pegged: '0.2', high: '0.6', mid: '1.5', low: '3', micro: '6', fresh: '7' };
      const onInvalid = vi.fn();
      const onError = vi.fn();
      const settings = await loadSettings({
        schemas: { 'api.quote': schema },
        defaults: { 'api.quote': defaultSettings['api.quote'] },
        read: async () => [{ key: 'api.quote', value: { autoSlippagePercent } }],
        onInvalid,
        onError,
        refreshMs: 3_600_000,
      });
      try {
        expect(settings.current()['api.quote']).toEqual({
          autoSlippagePercent,
          swapGasUnits: defaultSettings['api.quote'].swapGasUnits,
        });
        expect(onInvalid).not.toHaveBeenCalled();
        expect(onError).not.toHaveBeenCalled();
      } finally {
        settings.stop();
      }
    });

    it('preserves an explicitly empty swap gas record', () => {
      expect(schema.parse({ ...defaultSettings['api.quote'], swapGasUnits: {} }).swapGasUnits).toEqual({});
    });

    it('refuses a gas figure under a transfer’s or a key that is not chain/protocol/variant', () => {
      const base = defaultSettings['api.quote'];
      expect(schema.safeParse({ ...base, swapGasUnits: { 'base/uniswap/v3': 20_999 } }).success).toBe(false);
      expect(schema.safeParse({ ...base, swapGasUnits: { 'base/uniswap': 100_000 } }).success).toBe(false);
    });

    it.each([128, 129])('bounds swap gas keys at 128 characters (length %i)', (length) => {
      const key = `${'a'.repeat(length - 4)}/b/c`;
      expect(schema.safeParse({ ...defaultSettings['api.quote'], swapGasUnits: { [key]: 100_000 } }).success).toBe(
        length <= 128,
      );
    });

    it.each([256, 257])('bounds swap gas records at 256 entries (count %i)', (count) => {
      const swapGasUnits = Object.fromEntries(
        Array.from({ length: count }, (_, i) => [`chain-${i}/protocol/v3`, 100_000]),
      );
      expect(schema.safeParse({ ...defaultSettings['api.quote'], swapGasUnits }).success).toBe(count <= 256);
    });

    it.each([21_000, 30_000_000, 30_000_001, 21_000.5])('preserves the swap gas range for %s', (gas) => {
      expect(
        schema.safeParse({ ...defaultSettings['api.quote'], swapGasUnits: { 'base/uniswap/v3': gas } }).success,
      ).toBe(Number.isInteger(gas) && gas <= 30_000_000);
    });

    it('refuses a category left out and a figure outside the bounds of a user’s own setting', () => {
      const { fresh: _, ...missing } = slippage;
      expect(schema.safeParse({ ...defaultSettings['api.quote'], autoSlippagePercent: missing }).success).toBe(false);
      expect(
        schema.safeParse({ ...defaultSettings['api.quote'], autoSlippagePercent: { ...slippage, mid: '0' } }).success,
      ).toBe(false);
      expect(
        schema.safeParse({ ...defaultSettings['api.quote'], autoSlippagePercent: { ...slippage, mid: '51' } }).success,
      ).toBe(false);
      expect(
        schema.safeParse({ ...defaultSettings['api.quote'], autoSlippagePercent: { ...slippage, mid: '1.5' } }).success,
      ).toBe(true);
    });
  });

  describe('api.cache', () => {
    const schema = settingsSchemas['api.cache'];

    it('keeps a stored api.cache row that predates maxInFlight', () => {
      expect(schema.parse({ maxBytes: 1_000_000, compressMinBytes: 1024 })).toEqual({
        maxBytes: 1_000_000,
        compressMinBytes: 1024,
        maxInFlight: 1024,
      });
    });

    it.each([0, 1, 10_000, 10_001, 1.5])('bounds maxInFlight at 1..10000 (%s)', (maxInFlight) => {
      expect(schema.safeParse({ ...defaultSettings['api.cache'], maxInFlight }).success).toBe(
        Number.isInteger(maxInFlight) && maxInFlight >= 1 && maxInFlight <= 10_000,
      );
    });
  });

  describe('api.preferences', () => {
    const { defaults, bounds } = defaultSettings['api.preferences'];

    it('bounds only settings that exist, and every default lies inside its own bounds', () => {
      const fields = Object.keys(settingsSchema.shape);
      for (const [field, bound] of Object.entries(bounds)) {
        expect(fields).toContain(field);
        const value = String((defaults as Record<string, unknown>)[field]);
        if ('options' in bound) expect(bound.options).toContain(value);
        else if (value !== 'auto') {
          expect(compareRatios(parseRatio(value), parseRatio(bound.min))).toBeGreaterThanOrEqual(0);
          expect(compareRatios(parseRatio(value), parseRatio(bound.max))).toBeLessThanOrEqual(0);
        }
      }
    });

    it.each(['priority', 'exitAsset', 'displayCurrency'] as const)(
      'rejects numeric bounds for the string preference %s',
      (field) => {
        expect(
          settingsSchemas['api.preferences'].safeParse({
            defaults,
            bounds: { ...bounds, [field]: { min: '0', max: '10' } },
          }).success,
        ).toBe(false);
      },
    );

    it.each([
      ['2', '10', true],
      ['1.00', '1', true],
      ['-10', '-2', true],
      ['10', '2', false],
      ['-2', '-10', false],
      ['1.000000000000000001', '1', false],
      ['invalid', '10', false],
      ['0', 'invalid', false],
      ['0', '10\n', false],
    ])('validates numeric range %s to %s', (min, max, accepted) => {
      expect(
        settingsSchemas['api.preferences'].safeParse({
          defaults,
          bounds: { ...bounds, maxGasUsd: { min, max } },
        }).success,
      ).toBe(accepted);
    });

    it.each(['unknownPreference', 'constructor', 'toString', 'hasOwnProperty'])(
      'rejects bounds for the unrecognized preference %s without throwing',
      (field) => {
        for (const bound of [{ options: ['standard'] }, { min: '0', max: '10' }]) {
          expect(
            settingsSchemas['api.preferences'].safeParse({ defaults, bounds: { ...bounds, [field]: bound } }).success,
          ).toBe(false);
        }
      },
    );

    it('rejects an option the preference would refuse and a default outside its options', () => {
      const parse = (field: string, options: string[], value?: unknown) =>
        settingsSchemas['api.preferences'].safeParse({
          defaults: value === undefined ? defaults : { ...defaults, [field]: value },
          bounds: { ...bounds, [field]: { options } },
        }).success;
      const deadline = String(defaults.deadlineSeconds);
      expect(parse('deadlineSeconds', [deadline, '45'])).toBe(false);
      expect(parse('deadlineSeconds', ['30'], 60)).toBe(false);
      expect(parse('deadlineSeconds', [deadline])).toBe(true);
    });

    it.each(['foo', 'constructor'])('rejects options for the unknown setting %s without throwing', (field) => {
      const unknown = JSON.parse(`{"defaults":${JSON.stringify(defaults)},"bounds":{"${field}":{"options":["a"]}}}`);
      expect(settingsSchemas['api.preferences'].safeParse(unknown).success).toBe(false);
    });

    it('preserves decimal bounds for auto and nullable defaults', () => {
      expect(
        settingsSchemas['api.preferences'].safeParse({ defaults: { ...defaults, maxGasUsd: null }, bounds }).success,
      ).toBe(true);
    });

    it.each([{ priority: { min: '0', max: '10' } }, { maxGasUsd: { min: '10', max: '2' } }])(
      'reports invalid numeric bounds %j and falls back to the preference defaults',
      async (invalidBounds) => {
        const onInvalid = vi.fn();
        const settings = await loadSettings({
          schemas: { 'api.preferences': settingsSchemas['api.preferences'] },
          defaults: { 'api.preferences': defaultSettings['api.preferences'] },
          read: async () => [
            {
              key: 'api.preferences',
              value: {
                defaults: { ...defaults, priority: 'fast' },
                bounds: { ...bounds, ...invalidBounds },
              },
            },
          ],
          onInvalid,
          onError: vi.fn(),
          refreshMs: 3_600_000,
        });
        try {
          expect(settings.current()['api.preferences']).toEqual(defaultSettings['api.preferences']);
          expect(onInvalid).toHaveBeenCalledExactlyOnceWith('api.preferences');
        } finally {
          settings.stop();
        }
      },
    );

    it('lists as options only what the contract accepts', () => {
      for (const [field, bound] of Object.entries(bounds)) {
        if (!('options' in bound)) continue;
        const accepted = bound.options.filter(
          (option) =>
            settingsSchema.shape[field as keyof typeof settingsSchema.shape].safeParse(
              field === 'deadlineSeconds' ? Number(option) : option,
            ).success,
        );
        expect(accepted).toEqual(bound.options);
      }
    });
  });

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
        { key: 'api.quote', value: defaultSettings['api.quote'] },
        { key: 'api.log', value: defaultSettings['api.log'] },
        { key: 'api.cors', value: defaultSettings['api.cors'] },
        { key: 'api.csp', value: defaultSettings['api.csp'] },
        { key: 'api.network', value: defaultSettings['api.network'] },
        { key: 'api.market', value: defaultSettings['api.market'] },
        { key: 'api.live', value: defaultSettings['api.live'] },
        { key: 'api.attention', value: defaultSettings['api.attention'] },
        { key: 'api.account', value: defaultSettings['api.account'] },
        { key: 'api.alerts', value: defaultSettings['api.alerts'] },
        { key: 'api.telegram', value: defaultSettings['api.telegram'] },
        { key: 'api.idempotency', value: defaultSettings['api.idempotency'] },
        { key: 'api.preferences', value: defaultSettings['api.preferences'] },
        { key: 'api.portfolio', value: defaultSettings['api.portfolio'] },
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
