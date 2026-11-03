export type ChainStateKind = 'booting' | 'catching-up' | 'live' | 'polled' | 'halted' | 'draining';
type HaltReason = 'head-stopped' | 'fork-too-deep' | 'crash-loop';
type Feed = 'fresh' | 'stale';

/** `feed` is remembered in every state so that leaving `catching-up` knows whether to go `live` or `polled`. */
export type ChainState = Readonly<{ kind: ChainStateKind; feed: Feed; reason?: HaltReason }>;

export type Signal =
  | { type: 'loaded' }
  | { type: 'lag'; blocks: number }
  | { type: 'feedFresh' }
  | { type: 'feedStale' }
  | { type: 'haltDetected' }
  | { type: 'forkTooDeep' }
  | { type: 'crashLoop' }
  | { type: 'headMoved' }
  | { type: 'leaseLost' }
  | { type: 'shutdown' };

export const initialState: ChainState = { kind: 'booting', feed: 'stale' };

const HALT_REASONS = { haltDetected: 'head-stopped', forkTooDeep: 'fork-too-deep', crashLoop: 'crash-loop' } as const;

/** Whether the chain's data is served as current: `live` and `polled` only. */
export const isReady = (state: ChainState): boolean => state.kind === 'live' || state.kind === 'polled';

const running = (feed: Feed): ChainStateKind => (feed === 'fresh' ? 'live' : 'polled');

/**
 * The pure reducer of a chain's state. `maxSpan` is the widest range one read covers: catching up is entered above
 * 2 × `maxSpan` of lag and left below `maxSpan`, so lag near the edge does not flap. A signal a state has no row for
 * leaves it unchanged. There is no paused state.
 */
export function next(state: ChainState, signal: Signal, maxSpan: number): ChainState {
  if (state.kind === 'draining') return state;
  if (signal.type === 'leaseLost' || signal.type === 'shutdown') return { kind: 'draining', feed: state.feed };
  switch (signal.type) {
    case 'haltDetected':
    case 'forkTooDeep':
    case 'crashLoop':
      return { kind: 'halted', feed: state.feed, reason: HALT_REASONS[signal.type] };
    case 'feedFresh':
    case 'feedStale': {
      const feed = signal.type === 'feedFresh' ? 'fresh' : 'stale';
      return state.kind === 'live' || state.kind === 'polled' ? { kind: running(feed), feed } : { ...state, feed };
    }
    case 'loaded':
      return state.kind === 'booting' ? { kind: 'catching-up', feed: state.feed } : state;
    case 'headMoved':
      return state.kind === 'halted' ? { kind: 'catching-up', feed: state.feed } : state;
    case 'lag':
      if (state.kind === 'catching-up' && signal.blocks < maxSpan)
        return { kind: running(state.feed), feed: state.feed };
      if ((state.kind === 'live' || state.kind === 'polled') && signal.blocks > 2 * maxSpan)
        return { kind: 'catching-up', feed: state.feed };
      return state;
  }
}
