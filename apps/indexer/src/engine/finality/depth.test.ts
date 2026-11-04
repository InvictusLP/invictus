import { describe, expect, it } from 'vitest';
import { createDepthFinality } from './depth.ts';

const make = (safe: () => Promise<number>) =>
  createDepthFinality({ forkBound: 4000, recheckMs: 30_000, readSafe: safe });

describe('depth finality', () => {
  it('is final forkBound blocks below the head and never below zero', () => {
    const finality = make(async () => 0);
    expect(finality.finalAt(10_000)).toBe(6000);
    expect(finality.finalAt(4000)).toBe(0);
    expect(finality.finalAt(3999)).toBeNull();
    expect(finality.finalAt(10)).toBeNull();
  });

  it('keeps its own height when the provider safe tag goes back 5,906 blocks', async () => {
    const answers = [90_000, 84_094];
    const finality = make(async () => answers.shift() as number);
    const first = await finality.recheck(100_000, 0);
    const second = await finality.recheck(100_100, 30_000);
    expect(first).toEqual({ safe: 90_000, ours: 96_000, movedBack: false });
    expect(second).toEqual({ safe: 84_094, ours: 96_100, movedBack: true });
    expect(finality.finalAt(100_100)).toBe(96_100);
  });

  it('looks at most once per interval', async () => {
    let reads = 0;
    const finality = make(async () => ++reads);
    await finality.recheck(100, 0);
    expect(await finality.recheck(101, 29_999)).toBeNull();
    expect(await finality.recheck(102, 30_000)).not.toBeNull();
    expect(reads).toBe(2);
  });

  it('shares one read between calls made while it is under way', async () => {
    let reads = 0;
    let release: (n: number) => void = () => {};
    const finality = make(
      () =>
        new Promise<number>((resolve) => {
          reads++;
          release = resolve;
        }),
    );
    const first = finality.recheck(100, 0);
    const second = finality.recheck(101, 1);
    release(7);
    expect(await first).toMatchObject({ safe: 7, movedBack: false });
    expect(await second).toBeNull();
    expect(reads).toBe(1);
  });

  it('propagates a shared read failure to both callers', async () => {
    let reads = 0;
    let rejectRead: (error: Error) => void = () => {};
    const finality = make(
      () =>
        new Promise<number>((_resolve, reject) => {
          reads++;
          rejectRead = reject;
        }),
    );
    const first = finality.recheck(100, 0);
    const second = finality.recheck(101, 1);
    const error = new Error('down');
    const checks = Promise.all([expect(first).rejects.toBe(error), expect(second).rejects.toBe(error)]);
    rejectRead(error);
    await checks;
    expect(reads).toBe(1);
  });

  it('asks again after a failed read', async () => {
    let fail = true;
    const finality = make(async () => {
      if (fail) throw new Error('down');
      return 5;
    });
    await expect(finality.recheck(100, 0)).rejects.toThrow('down');
    fail = false;
    expect(await finality.recheck(100, 1)).toMatchObject({ safe: 5 });
  });

  it('refuses a bound or interval that is not positive', () => {
    expect(() => createDepthFinality({ forkBound: 0, recheckMs: 1, readSafe: async () => 0 })).toThrow(RangeError);
    expect(() => createDepthFinality({ forkBound: 1, recheckMs: 0, readSafe: async () => 0 })).toThrow(RangeError);
  });
});
