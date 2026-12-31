import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, inject, test } from 'vitest';
import { openStack } from '../fakes/stack.ts';

test('Rust worker matches TypeScript and recovers interrupted jobs on the migrated test cluster', () => {
  // The generated Testcontainers URL goes through stdin only.
  execFileSync(process.execPath, [fileURLToPath(new URL('../../rust/tests/parity.mjs', import.meta.url))], {
    input: inject('databaseUrl'),
    stdio: ['pipe', 'inherit', 'inherit'],
    timeout: 840_000,
  });
}, 900_000);

test('Rust cache scripts reject stale events and lost refill markers', async () => {
  const { redis, prefix, close } = await openStack();
  try {
    const script = (name: string) =>
      readFileSync(new URL(`../../rust/src/intake/${name}.lua`, import.meta.url), 'utf8');
    const budgetKeys = [`${prefix}:budget:goplus:2025-02-01`, `${prefix}:budget:goplus:2025-02-02`] as const;
    const reserve = () => redis.eval(script('risk/spend'), 2, ...budgetKeys, '100', '27', '2');
    await redis.set(budgetKeys[0], '19', 'EX', 60);
    expect(await Promise.all([reserve(), reserve()]).then((values) => values.sort())).toEqual([0, 1]);
    expect(await redis.get(budgetKeys[1])).toBe('2');
    await redis.set(budgetKeys[0], 'invalid', 'EX', 60);
    expect(await reserve()).toBe(-1);
    expect(await redis.get(budgetKeys[1])).toBe('2');
    const marker = `${prefix}:warm:marker`;
    const key = `${prefix}:pool:123`;
    const swap = (expected: string, next: string, ttl: string) =>
      redis.eval(script('marker'), 1, marker, expected, next, ttl);
    const update = (revision: string, tick: string) =>
      redis.eval(script('newer'), 1, key, '', '{}', 'rev', revision, 'tick', tick);
    await redis.set(marker, 'refilling:abc:0', 'PX', 300000, 'NX');
    expect(await swap('refilling:abc:0', 'refilling:def:1', '300000')).toBe(1);
    expect(await swap('refilling:abc:0', 'ready', '0')).toBe(0);
    await redis.del(marker);
    expect(await swap('refilling:def:1', 'ready', '0')).toBe(0);
    expect(await redis.get(marker)).toBeNull();
    expect(await update('0009007199254740993', '19')).toBe(1);
    expect(await update('0009007199254740992', '18')).toBe(0);
    expect(await update('0009007199254740993', '99')).toBe(0);
    expect(await redis.hget(key, 'tick')).toBe('19');
  } finally {
    await close();
  }
});
