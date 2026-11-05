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
