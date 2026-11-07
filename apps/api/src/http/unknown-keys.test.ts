import { operations } from '@invictus/contracts';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { unknownKeys } from './unknown-keys.ts';

const schema = z.object({
  a: z.string(),
  nested: z.object({ b: z.number(), list: z.array(z.object({ c: z.boolean() })) }).optional(),
  either: z.union([
    z.object({ kind: z.literal('x'), x: z.number() }),
    z.object({ kind: z.literal('y'), y: z.number() }),
  ]),
  map: z.record(z.string(), z.object({ d: z.number() })),
});
const good = { a: 's', nested: { b: 1, list: [{ c: true }] }, either: { kind: 'y', y: 2 }, map: { k: { d: 3 } } };

describe('unknownKeys', () => {
  it('finds nothing in a value the schema names entirely', () => {
    expect(unknownKeys(schema, good)).toEqual([]);
  });

  it('finds a key added at any depth, through arrays, unions and records', () => {
    const cases: [unknown, string][] = [
      [{ ...good, z: 1 }, 'z'],
      [{ ...good, nested: { ...good.nested, z: 1 } }, 'nested.z'],
      [{ ...good, nested: { b: 1, list: [{ c: true, z: 1 }] } }, 'nested.list[0].z'],
      [{ ...good, either: { kind: 'y', y: 2, x: 9 } }, 'either.x'],
      [{ ...good, map: { k: { d: 3, z: 1 } } }, 'map.k.z'],
    ];
    for (const [value, path] of cases) expect(unknownKeys(schema, value)).toEqual([path]);
  });

  it('finds the extra key wherever it is put, for any key name the schema lacks', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 12 }),
        fc.constantFrom('', 'nested', 'nested.list.0', 'map.k'),
        (key, where) => {
          // A key the schema declares at that place is no unknown key there.
          const declared: Record<string, string[]> = {
            '': ['a', 'nested', 'either', 'map'],
            nested: ['b', 'list'],
            'nested.list.0': ['c'],
            'map.k': ['d'],
          };
          fc.pre(!declared[where]?.includes(key) && key !== '__proto__');
          const value = structuredClone(good) as Record<string, unknown>;
          let holder: Record<string, unknown> = value;
          for (const step of where === '' ? [] : where.split('.')) holder = holder[step] as Record<string, unknown>;
          holder[key] = 1;
          expect(unknownKeys(schema, value)).toHaveLength(1);
        },
      ),
    );
  });

  it('reads the bodies of the contract: a nested unknown key of updateSettings is found', () => {
    const body = operations.find((operation) => operation.operationId === 'updateSettings')?.request.body as z.ZodType;
    expect(
      unknownKeys(body, {
        changes: { alerts: { outOfRange: true, nearEdge: true, feesReady: true, transactions: true, extra: 1 } },
      }),
    ).toEqual(['changes.alerts.extra']);
  });
});

describe('unknownKeys and inherited names', () => {
  it('treats `constructor` and `toString` as unknown, not as keys of the schema', () => {
    expect(unknownKeys(z.object({ a: z.string() }), { a: 's', constructor: 1, toString: 2 })).toEqual([
      'constructor',
      'toString',
    ]);
  });
});
