import { describe, expect, it } from 'vitest';
import { createSteadyClock } from './steady-clock';

function device() {
  const at = { clock: 1_000_000, elapsed: 0 };
  const read = createSteadyClock(
    () => at.clock,
    () => at.elapsed,
  );
  const pass = (ms: number) => {
    at.clock += ms;
    at.elapsed += ms;
  };
  return { at, read, pass };
}

describe('createSteadyClock', () => {
  it('is the clock of the device while nobody sets it', () => {
    const { at, read, pass } = device();
    pass(5_000);
    expect(read()).toBe(at.clock);
  });

  it('goes on from where it was when the clock is set back, more than once', () => {
    const { at, read, pass } = device();
    const start = read();
    for (const set of [10_800_000, 3_600_000]) {
      pass(1_000);
      at.clock -= set;
      expect(read()).toBeGreaterThanOrEqual(start);
    }
    pass(1_800_000);
    expect(read()).toBe(start + 1_802_000);
  });

  it('counts a sleep that only the clock saw, also after it was set back', () => {
    const { at, read } = device();
    const start = read();
    at.clock -= 10_800_000;
    read();
    at.clock += 3_600_000;
    expect(read()).toBe(start + 3_600_000);
  });

  it('errs towards the older age when a clock set back is put right, which reads the same as a sleep', () => {
    const { at, read, pass } = device();
    const start = read();
    pass(1_000);
    at.clock -= 3_600_000;
    read();
    pass(1_000);
    at.clock += 3_600_000;
    // 2 s passed, or 1 h and 2 s if the device slept: no reading of it tells which.
    expect(read()).toBe(start + 3_602_000);
  });

  it('does not add up small corrections', () => {
    const { at, read, pass } = device();
    for (let index = 0; index < 100; index += 1) {
      pass(1_000);
      at.clock += index % 2 ? 3 : -3;
      read();
    }
    expect(read()).toBe(at.clock);
  });
});
