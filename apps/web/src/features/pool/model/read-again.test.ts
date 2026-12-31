import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createReadAgain } from './read-again';

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
});
afterEach(() => {
  vi.useRealTimers();
});

const reader = (answer: () => boolean, takes = 0) => {
  const at: number[] = [];
  const again = createReadAgain(async () => {
    at.push(Date.now() / 1000);
    if (takes) await new Promise((done) => setTimeout(done, takes));
    return answer();
  });
  const askFor = async (seconds: number) => {
    for (let second = 0; second < seconds; second += 1) {
      again.ask();
      await vi.advanceTimersByTimeAsync(1000);
    }
  };
  return { at, again, askFor };
};

describe('reading again after a gap', () => {
  it('waits longer after each failure, up to a minute, however often it is asked', async () => {
    const { at, askFor } = reader(() => false);
    await askFor(300);
    expect(at).toEqual([0, 5, 15, 35, 75, 135, 195, 255]);
  });

  it('keeps a request made too early, once, and stops when nobody asks', async () => {
    const { at, again } = reader(() => false);
    again.ask();
    await vi.advanceTimersByTimeAsync(1000);
    again.ask();
    again.ask();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(at).toEqual([0, 5]);
  });

  it('starts over after a success', async () => {
    let up = false;
    const { at, askFor } = reader(() => up);
    await askFor(10);
    up = true;
    await askFor(10);
    up = false;
    const before = at.length;
    await askFor(6);
    expect(at.slice(before).map((time) => time - (at[before] ?? 0))).toEqual([0, 5]);
  });

  it('never runs two requested reads at once, and reads after one that a gap overtook', async () => {
    const { at, again } = reader(() => true, 3000);
    again.ask();
    await vi.advanceTimersByTimeAsync(1000);
    again.ask();
    again.ask();
    expect(at).toEqual([0]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(at).toEqual([0, 3]);
  });

  it('reads at once when the page comes back, whatever failed before, and never after it stops', async () => {
    const { at, again, askFor } = reader(() => false);
    await askFor(17);
    again.now();
    expect(at.at(-1)).toBe(17);
    await vi.advanceTimersByTimeAsync(0);
    again.ask();
    again.stop();
    const reads = at.length;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(at).toHaveLength(reads);
  });
});
