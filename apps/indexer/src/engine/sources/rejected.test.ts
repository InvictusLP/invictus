import { describe, expect, it } from 'vitest';
import { createRejected } from './rejected.ts';

describe('rejected', () => {
  it('remembers an address until its time is up, and a hit does not extend it', () => {
    const rejected = createRejected({ cap: 10, ttlMs: 100 });
    rejected.add('a', 0);
    expect(rejected.has('a', 99)).toBe(true);
    expect(rejected.has('a', 99)).toBe(true);
    expect(rejected.has('a', 100)).toBe(false);
    expect(rejected.size()).toBe(0);
  });

  it('evicts the oldest entry at the cap', () => {
    const rejected = createRejected({ cap: 2, ttlMs: 1000 });
    rejected.add('a', 0);
    rejected.add('b', 1);
    rejected.add('c', 2);
    expect(rejected.has('a', 3)).toBe(false);
    expect(rejected.has('b', 3)).toBe(true);
    expect(rejected.has('c', 3)).toBe(true);
    expect(rejected.size()).toBe(2);
  });

  it('adds an address again at the back with a fresh time', () => {
    const rejected = createRejected({ cap: 2, ttlMs: 100 });
    rejected.add('a', 0);
    rejected.add('b', 10);
    rejected.add('a', 20);
    rejected.add('c', 30);
    expect(rejected.has('b', 31)).toBe(false);
    expect(rejected.has('a', 31)).toBe(true);
  });

  it('matches a naive map under a random run', () => {
    let seed = 12345;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed;
    };
    const cap = 5;
    const ttlMs = 50;
    const rejected = createRejected({ cap, ttlMs });
    const naive: { address: string; at: number }[] = [];
    let now = 0;
    for (let step = 0; step < 2000; step++) {
      now += random() % 7;
      const address = `x${random() % 12}`;
      for (let i = naive.length - 1; i >= 0; i--)
        if ((naive[i] as { at: number }).at + ttlMs <= now) naive.splice(i, 1);
      if (random() % 2 === 0) {
        const at = naive.findIndex((entry) => entry.address === address);
        if (at >= 0) naive.splice(at, 1);
        while (naive.length >= cap) naive.shift();
        naive.push({ address, at: now });
        rejected.add(address, now);
      } else {
        expect(rejected.has(address, now)).toBe(naive.some((entry) => entry.address === address));
      }
    }
  });

  it('refuses a cap or time that is not positive', () => {
    expect(() => createRejected({ cap: 0, ttlMs: 1 })).toThrow(RangeError);
    expect(() => createRejected({ cap: 1, ttlMs: 0 })).toThrow(RangeError);
  });
});
