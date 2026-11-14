import type { ChainId } from '@invictus/core';
import type { RuntimeSettings } from './runtime/settings.ts';
import { drain } from './runtime/shutdown.ts';
import { type Clock, type Runner, supervise } from './runtime/supervisor.ts';

export type EngineOptions = Readonly<{
  /** The chains to run: those of the registry and any other chain (Solana) the composition root runs. */
  chains: readonly Readonly<{ id: ChainId }>[];
  run: Runner;
  clock: Clock;
  settings: () => RuntimeSettings;
  onCrash: (event: { chain: string; error: unknown; restartInMs: number }) => void;
  onHalt: (event: { chain: string; error: unknown }) => void;
}>;

/** A chain whose supervisor itself threw (a callback or the settings failed); the chain is no longer running. */
export type EngineFailure = Readonly<{ chain: string; error: unknown }>;

export type Engine = Readonly<{ stop(): Promise<{ drained: boolean; failures: readonly EngineFailure[] }> }>;

/**
 * Starts one supervised runner per chain of the registry; `stop` aborts them, drains, and returns every supervisor
 * that failed, so no rejection goes unhandled while the engine runs.
 */
export function start(options: EngineOptions): Engine {
  const { chains, run, clock, settings, onCrash, onHalt } = options;
  const stopping = new AbortController();
  const failures: EngineFailure[] = [];
  const running = chains.map((chain) =>
    supervise(
      {
        chain: chain.id,
        run,
        clock,
        settings,
        onCrash: (event) => onCrash({ chain: chain.id, ...event }),
        onHalt: (event) => onHalt({ chain: chain.id, ...event }),
      },
      stopping.signal,
    ).catch((error: unknown) => {
      failures.push({ chain: chain.id, error });
    }),
  );
  return {
    stop: async () => {
      stopping.abort();
      const { drained } = await drain(running, settings().drainTimeoutMs, clock);
      return { drained, failures: [...failures] };
    },
  };
}
