import { type OutboxEvent, outboxEvent } from '@invictus/contracts/internal';
import { claimOutbox, type DB, listDispatched, markDispatched, type OutboxRow } from '@invictus/db';
import type { Kysely } from 'kysely';
import { describeFailure, type Handlers, type QueuedJob, type Queues } from '../queues.ts';

type OutboxSettings = () => Readonly<{ batch: number; poll_ms: number; rebuild_window_s: number }>;

/** The job each event starts. A new event type adds its case; the compiler lists the ones left out. */
const jobOf = (event: OutboxEvent): QueuedJob => {
  switch (event.type) {
    case 'pool.discovered':
    case 'token.discovered':
      return { kind: 'enrich', payload: { event } };
    case 'wallet.added':
      return { kind: 'wallet-backfill', payload: { wallet: event.wallet } };
  }
};

/**
 * Starts `work` unless `signal` is aborted and settles with it, or rejects as soon as `signal` aborts, so a wait on a
 * dead queue cannot hold a transaction open and no work starts after the abort.
 */
const until = <T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    work()
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort));
  });

export function createOutbox(db: Kysely<DB>, queues: Queues, settings: OutboxSettings) {
  /**
   * Turns the rows into their jobs, added together. A row that is not an event of a version this worker knows is parked
   * in the dispatcher's dead-letter queue under its row id and goes no further: it would fail the same way on every
   * retry, and the rows behind it must not wait.
   */
  async function route(rows: readonly OutboxRow[]): Promise<void> {
    const jobs: QueuedJob[] = [];
    for (const row of rows) {
      const event = outboxEvent.safeParse(row.payload);
      if (event.success) jobs.push(jobOf(event.data));
      else await queues.park('outbox-dispatch', `outbox.${row.id}`, describeFailure(event.error), row.payload);
    }
    await queues.enqueueMany(jobs);
  }

  /**
   * One batch, oldest first, in one transaction: every job is confirmed by the queue before any row is marked, so a
   * failure leaves the whole batch undispatched and the retry derives the same job ids. Rows another dispatcher holds
   * are skipped. An abort of `signal` rolls the transaction back and frees the rows. Returns how many rows it took.
   */
  const dispatchBatch = (signal: AbortSignal): Promise<number> =>
    db.transaction().execute(async (trx) => {
      const rows = await claimOutbox(trx, settings().batch);
      await until(() => route(rows), signal);
      await markDispatched(
        trx,
        rows.map((row) => row.id),
      );
      return rows.length;
    });

  return {
    /** The `outbox-dispatch` job: batches until one is not full or the job is told to stop. */
    handler: (async (_payload, { signal }) => {
      let full: boolean;
      do full = (await dispatchBatch(signal)) === settings().batch;
      while (full && !signal.aborted);
    }) satisfies Handlers['outbox-dispatch'],

    /** Keeps the dispatch job coming; also what puts it back after the queue was rebuilt. */
    schedule: () => queues.schedule('outbox-dispatch', {}, settings().poll_ms),

    /**
     * After a lost queue: feeds the queue again the rows dispatched within the window, oldest first. A job that
     * finished before the loss runs once more; every job writes the same rows twice, and its derived id keeps a
     * survivor from being doubled.
     */
    async rebuild(): Promise<void> {
      let after = '0';
      for (;;) {
        const { batch, rebuild_window_s } = settings();
        const rows = await listDispatched(db, rebuild_window_s, after, batch);
        await route(rows);
        const last = rows.at(-1);
        if (!last || rows.length < batch) return;
        after = last.id;
      }
    },
  };
}
