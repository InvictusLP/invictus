import { describe, expect, it } from 'vitest';
import { type ChainState, type ChainStateKind, initialState, isReady, next, type Signal } from './state.ts';

const MAX_SPAN = 200;

const signals: Record<string, Signal> = {
  loaded: { type: 'loaded' },
  'lag below max span': { type: 'lag', blocks: MAX_SPAN - 1 },
  'lag at max span': { type: 'lag', blocks: MAX_SPAN },
  'lag at twice max span': { type: 'lag', blocks: 2 * MAX_SPAN },
  'lag above twice max span': { type: 'lag', blocks: 2 * MAX_SPAN + 1 },
  feedFresh: { type: 'feedFresh' },
  feedStale: { type: 'feedStale' },
  haltDetected: { type: 'haltDetected' },
  forkTooDeep: { type: 'forkTooDeep' },
  crashLoop: { type: 'crashLoop' },
  headMoved: { type: 'headMoved' },
  leaseLost: { type: 'leaseLost' },
  shutdown: { type: 'shutdown' },
};

// The expected next kind per state and signal, for a state whose feed is fresh. A kind equal to the row's own state
// means the signal leaves it unchanged.
const table: Record<ChainStateKind, Record<keyof typeof signals, ChainStateKind>> = {
  booting: {
    loaded: 'catching-up',
    'lag below max span': 'booting',
    'lag at max span': 'booting',
    'lag at twice max span': 'booting',
    'lag above twice max span': 'booting',
    feedFresh: 'booting',
    feedStale: 'booting',
    haltDetected: 'halted',
    forkTooDeep: 'halted',
    crashLoop: 'halted',
    headMoved: 'booting',
    leaseLost: 'draining',
    shutdown: 'draining',
  },
  'catching-up': {
    loaded: 'catching-up',
    'lag below max span': 'live',
    'lag at max span': 'catching-up',
    'lag at twice max span': 'catching-up',
    'lag above twice max span': 'catching-up',
    feedFresh: 'catching-up',
    feedStale: 'catching-up',
    haltDetected: 'halted',
    forkTooDeep: 'halted',
    crashLoop: 'halted',
    headMoved: 'catching-up',
    leaseLost: 'draining',
    shutdown: 'draining',
  },
  live: {
    loaded: 'live',
    'lag below max span': 'live',
    'lag at max span': 'live',
    'lag at twice max span': 'live',
    'lag above twice max span': 'catching-up',
    feedFresh: 'live',
    feedStale: 'polled',
    haltDetected: 'halted',
    forkTooDeep: 'halted',
    crashLoop: 'halted',
    headMoved: 'live',
    leaseLost: 'draining',
    shutdown: 'draining',
  },
  polled: {
    loaded: 'polled',
    'lag below max span': 'polled',
    'lag at max span': 'polled',
    'lag at twice max span': 'polled',
    'lag above twice max span': 'catching-up',
    feedFresh: 'live',
    feedStale: 'polled',
    haltDetected: 'halted',
    forkTooDeep: 'halted',
    crashLoop: 'halted',
    headMoved: 'polled',
    leaseLost: 'draining',
    shutdown: 'draining',
  },
  halted: {
    loaded: 'halted',
    'lag below max span': 'halted',
    'lag at max span': 'halted',
    'lag at twice max span': 'halted',
    'lag above twice max span': 'halted',
    feedFresh: 'halted',
    feedStale: 'halted',
    haltDetected: 'halted',
    forkTooDeep: 'halted',
    crashLoop: 'halted',
    headMoved: 'catching-up',
    leaseLost: 'draining',
    shutdown: 'draining',
  },
  draining: {
    loaded: 'draining',
    'lag below max span': 'draining',
    'lag at max span': 'draining',
    'lag at twice max span': 'draining',
    'lag above twice max span': 'draining',
    feedFresh: 'draining',
    feedStale: 'draining',
    haltDetected: 'draining',
    forkTooDeep: 'draining',
    crashLoop: 'draining',
    headMoved: 'draining',
    leaseLost: 'draining',
    shutdown: 'draining',
  },
};

const rows = Object.entries(table).flatMap(([from, row]) =>
  Object.entries(row).map(([name, to]) => [from as ChainStateKind, name, to] as const),
);

describe('next: the transition table, row by row', () => {
  it.each(rows)('%s + %s → %s', (from, name, to) => {
    const state: ChainState = { kind: from, feed: 'fresh', ...(from === 'halted' ? { reason: 'head-stopped' } : {}) };
    expect(next(state, signals[name] as Signal, MAX_SPAN).kind).toBe(to);
  });
});

describe('next: what the kinds do not show', () => {
  it('names the reason a chain halted', () => {
    const halted = (type: 'haltDetected' | 'forkTooDeep' | 'crashLoop') =>
      next(initialState, { type }, MAX_SPAN).reason;
    expect([halted('haltDetected'), halted('forkTooDeep'), halted('crashLoop')]).toEqual([
      'head-stopped',
      'fork-too-deep',
      'crash-loop',
    ]);
  });

  it('goes polled, not live, when catching up ends while the feed is stale', () => {
    const caughtUp = next({ kind: 'catching-up', feed: 'stale' }, { type: 'lag', blocks: 0 }, MAX_SPAN);
    expect(caughtUp.kind).toBe('polled');
  });

  it('remembers a feed signal that arrives while booting or catching up', () => {
    const booting = next(initialState, { type: 'feedFresh' }, MAX_SPAN);
    const caughtUp = next(next(booting, { type: 'loaded' }, MAX_SPAN), { type: 'lag', blocks: 0 }, MAX_SPAN);
    expect(caughtUp.kind).toBe('live');
  });

  it('keeps the hysteresis band: no flapping between max span and twice max span', () => {
    let state: ChainState = { kind: 'catching-up', feed: 'fresh' };
    for (const blocks of [MAX_SPAN, MAX_SPAN + 50, 2 * MAX_SPAN])
      state = next(state, { type: 'lag', blocks }, MAX_SPAN);
    expect(state.kind).toBe('catching-up');
    state = next(state, { type: 'lag', blocks: 10 }, MAX_SPAN);
    for (const blocks of [MAX_SPAN, MAX_SPAN + 50, 2 * MAX_SPAN])
      state = next(state, { type: 'lag', blocks }, MAX_SPAN);
    expect(state.kind).toBe('live');
  });

  it('comes back from halted through catching-up, and leaves draining only by ending', () => {
    const halted = next(initialState, { type: 'haltDetected' }, MAX_SPAN);
    expect(next(halted, { type: 'headMoved' }, MAX_SPAN).kind).toBe('catching-up');
    expect(next({ kind: 'draining', feed: 'fresh' }, { type: 'headMoved' }, MAX_SPAN).kind).toBe('draining');
  });

  it('is ready only while live or polled', () => {
    const kinds = Object.keys(table) as ChainStateKind[];
    expect(kinds.filter((kind) => isReady({ kind, feed: 'fresh' }))).toEqual(['live', 'polled']);
  });
});
