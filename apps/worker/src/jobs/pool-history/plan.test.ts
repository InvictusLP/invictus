import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { planHistory } from './plan.ts';

const DAY = 86_400;
const D = (n: number) => n * DAY;
const base = {
  createdAt: undefined,
  now: D(100),
  replayDays: 7,
  providerDays: 30,
  held: { history: [], provider: [] },
};

describe('planHistory', () => {
  it('plans nothing until the indexer has coverage', () => {
    expect(planHistory({ ...base, ownStart: undefined })).toEqual({ replay: [], provider: [] });
  });

  it('replays the whole days before the day the indexer starts in, and leaves provider bars the older days', () => {
    expect(planHistory({ ...base, ownStart: D(90) + 3600 })).toEqual({
      replay: [{ from: D(83), to: D(90) }],
      provider: [{ from: D(70), to: D(83) }],
    });
  });

  it('stops at the pool creation, rounding up to a whole day, and leaves no provider range before it', () => {
    expect(planHistory({ ...base, ownStart: D(90), createdAt: D(87) + 5 })).toEqual({
      replay: [{ from: D(88), to: D(90) }],
      provider: [],
    });
  });

  it('plans only what a run left, in either source', () => {
    const plan = planHistory({
      ...base,
      ownStart: D(90),
      held: { history: [{ from: D(85), to: D(90) }], provider: [{ from: D(75), to: D(80) }] },
    });
    expect(plan).toEqual({
      replay: [{ from: D(83), to: D(85) }],
      provider: [
        { from: D(70), to: D(75) },
        { from: D(80), to: D(83) },
      ],
    });
  });

  it('replays a window a provider already filled, which the replay replaces', () => {
    const plan = planHistory({
      ...base,
      ownStart: D(90),
      held: { history: [], provider: [{ from: D(83), to: D(90) }] },
    });
    expect(plan.replay).toEqual([{ from: D(83), to: D(90) }]);
  });

  it('is empty when the indexer started less than a day after the pool was created', () => {
    expect(planHistory({ ...base, ownStart: D(90) + 10, createdAt: D(90) })).toEqual({ replay: [], provider: [] });
  });
});

describe('planHistory against a set of days', () => {
  const day = (n: number) => ({ from: D(n), to: D(n + 1) });
  const spans = fc
    .array(fc.integer({ min: 0, max: 40 }), { maxLength: 12 })
    .map((starts) => [...new Set(starts)].sort((a, b) => a - b))
    .map((starts) => starts.map(day));
  const covered = (ranges: readonly { from: number; to: number }[]) =>
    new Set(ranges.flatMap(({ from, to }) => Array.from({ length: (to - from) / DAY }, (_, i) => from / DAY + i)));
  const daysOf = (ranges: readonly { from: number; to: number }[]) => [...covered(ranges)].sort((a, b) => a - b);

  it('plans exactly the days of the windows that no coverage holds, replay ignoring provider bars', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 20, max: 60 }),
        fc.integer({ min: 1, max: 7 }),
        fc.integer({ min: 1, max: 20 }),
        fc.option(fc.integer({ min: 0, max: 30 }), { nil: undefined }),
        spans,
        spans,
        (ownDay, replayDays, providerDays, createdDay, history, provider) => {
          const now = D(70);
          const plan = planHistory({
            ownStart: D(ownDay) + 123,
            createdAt: createdDay === undefined ? undefined : D(createdDay) + (createdDay % 2 === 0 ? 0 : 5),
            now,
            replayDays,
            providerDays,
            held: { history, provider },
          });
          // The oracle: day by day.
          const earliest = createdDay === undefined ? 0 : createdDay % 2 === 0 ? createdDay : createdDay + 1;
          const replayWindow = (d: number) => d >= Math.max(ownDay - replayDays, earliest) && d < ownDay;
          const providerFrom = Math.max(Math.ceil((now - providerDays * DAY) / DAY), earliest);
          const providerWindow = (d: number) => d >= providerFrom && d < ownDay - replayDays;
          const inHistory = covered(history);
          const inProvider = covered(provider);
          const all = Array.from({ length: 100 }, (_, d) => d);
          expect(daysOf(plan.replay)).toEqual(all.filter((d) => replayWindow(d) && !inHistory.has(d)));
          expect(daysOf(plan.provider)).toEqual(
            all.filter((d) => providerWindow(d) && !inHistory.has(d) && !inProvider.has(d)),
          );
        },
      ),
    );
  });
});
