import { AsyncLocalStorage } from 'node:async_hooks';

/** What the current unit of work is, beside its trace: written on every log line inside it. */
export type WorkContext = {
  /** The `operationId` of a request. */
  readonly op?: string;
  /** The kind of a job. */
  readonly job?: string;
  /** A chain's CAIP-2 id. */
  readonly chain?: string;
  readonly callerKind?: string;
};

const storage = new AsyncLocalStorage<WorkContext>();

/** Runs `fn` with `context` merged over the current one, for everything it awaits. */
export const runWithContext = <T>(context: WorkContext, fn: () => T): T =>
  storage.run({ ...storage.getStore(), ...context }, fn);

export const currentContext = (): WorkContext | undefined => storage.getStore();
