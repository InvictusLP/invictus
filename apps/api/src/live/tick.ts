import type { PoolLiveState } from '@invictus/contracts';
import { applyPatch, mergePatch, opensBucket, type Patch } from './patch.ts';

/** One subscription of a socket to a topic. `seq` is what the client sees as the revision: 0 at a snapshot, then +1. */
export type Watcher = {
  readonly send: (text: string) => void;
  seq: number;
  visible: boolean;
};

/** A topic as the process holds it: the latest state, what is not yet sent, and who watches. */
export type Stream = {
  readonly topic: string;
  state: PoolLiveState;
  asOf: number;
  /** The source revision of `state`; the sequence of a watcher is its own. */
  revision: number;
  pendingVisible: Patch | undefined;
  pendingHidden: Patch | undefined;
  readonly watchers: Set<Watcher>;
  /** Waiting for the next tick: their snapshot is taken after the pending patches are sent to the others. */
  readonly joining: Set<Watcher>;
};

export const createStream = (topic: string, state: PoolLiveState, asOf: number, revision: number): Stream => ({
  topic,
  state,
  asOf,
  revision,
  pendingVisible: undefined,
  pendingHidden: undefined,
  watchers: new Set(),
  joining: new Set(),
});

/** `dirty` holds the streams with something to send, so a tick costs by them and not by every topic. */
export type Dirty = Set<Stream>;

export type Ingested = 'applied' | 'duplicate' | 'gap';

/**
 * Takes the delta of source revision `revision`. An old or repeated revision is dropped; one that skips ahead is a gap
 * the caller repairs with a snapshot; the next one is merged into what is pending. A candle of a new bucket sends what
 * is pending first, so the closing values of a bucket reach every client.
 */
export function ingest(stream: Stream, dirty: Dirty, revision: number, patch: Patch): Ingested {
  if (revision <= stream.revision) return 'duplicate';
  if (revision > stream.revision + 1) return 'gap';
  if (opensBucket(stream.pendingHidden, patch)) flush(stream, true);
  stream.state = applyPatch(stream.state, patch);
  stream.asOf = patch.asOf;
  stream.revision = revision;
  stream.pendingVisible = stream.pendingVisible ? mergePatch(stream.pendingVisible, patch) : patch;
  stream.pendingHidden = stream.pendingHidden ? mergePatch(stream.pendingHidden, patch) : patch;
  dirty.add(stream);
  return 'applied';
}

/** The frame of a patch for one watcher: the shared body with the watcher's next sequence spliced in. */
const frame = (body: string, seq: number) => `{"type":"delta","revision":${seq},${body}`;

function sendPatch(stream: Stream, patch: Patch | undefined, visible: boolean) {
  if (!patch) return;
  // The body is serialized once however many watch; `slice(1)` drops its `{`.
  const body = JSON.stringify({ topic: stream.topic, ...patch }).slice(1);
  for (const watcher of stream.watchers) if (watcher.visible === visible) watcher.send(frame(body, ++watcher.seq));
}

/** Sends what is pending to the visible watchers and, with `hidden`, to the hidden ones. */
function flush(stream: Stream, hidden: boolean): void {
  sendPatch(stream, stream.pendingVisible, true);
  stream.pendingVisible = undefined;
  if (hidden) {
    sendPatch(stream, stream.pendingHidden, false);
    stream.pendingHidden = undefined;
  }
}

/** The snapshot message of the stream's state, as text, for a watcher whose sequence is 0. */
const snapshotText = (stream: Stream) =>
  JSON.stringify({ type: 'snapshot', topic: stream.topic, revision: 0, state: stream.state, asOf: stream.asOf });

/** Sends the snapshot to `watchers` and starts them at sequence 0. */
function snapshotTo(stream: Stream, watchers: Iterable<Watcher>): void {
  const text = snapshotText(stream);
  for (const watcher of watchers) {
    watcher.seq = 0;
    watcher.send(text);
    stream.watchers.add(watcher);
  }
}

/**
 * Starts a watcher: a stream with nothing pending snapshots it now; otherwise it waits for the next tick, so a pending
 * patch that `state` already holds is never applied to it a second time.
 */
export function join(stream: Stream, dirty: Dirty, watcher: Watcher): void {
  stream.watchers.delete(watcher);
  if (!stream.pendingVisible && !stream.pendingHidden) {
    snapshotTo(stream, [watcher]);
    return;
  }
  stream.joining.add(watcher);
  dirty.add(stream);
}

/** Replaces the stream's state with a fresher read and gives every watcher a snapshot of it: the repair of a gap. */
export function resnapshot(stream: Stream, state: PoolLiveState, asOf: number, revision: number): void {
  stream.state = state;
  stream.asOf = asOf;
  stream.revision = revision;
  stream.pendingVisible = undefined;
  stream.pendingHidden = undefined;
  const everyone = [...stream.watchers, ...stream.joining];
  stream.joining.clear();
  snapshotTo(stream, everyone);
}

/**
 * One tick: each dirty stream sends its visible patch, its hidden one every `hiddenEvery`th tick, and then snapshots
 * whoever joined. A joining watcher forces the hidden patch out too, since its snapshot already holds it. A stream with
 * nothing left leaves `dirty`.
 */
export function tick(dirty: Dirty, count: number, hiddenEvery: number): void {
  for (const stream of dirty) {
    const hidden = count % hiddenEvery === 0 || stream.joining.size > 0;
    flush(stream, hidden);
    if (stream.joining.size > 0) {
      const joiners = [...stream.joining];
      stream.joining.clear();
      snapshotTo(stream, joiners);
    }
    if (!stream.pendingHidden) dirty.delete(stream);
  }
}
