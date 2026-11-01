import type { Registry } from './registry.ts';
import type { RuntimeSettings } from './runtime/settings.ts';
import { drain } from './runtime/shutdown.ts';
import { type Clock, type Runner, supervise } from './runtime/supervisor.ts';

export type EngineOptions = Readonly<{
  registry: Registry;
  run: Runner;
  clock: Clock;
  settings: () => RuntimeSettings;
  onCrash: (event: { chain: string; error: unknown; restartInMs: number }) => void;
  onHalt: (event: { chain: string; error: unknown }) => void;
}>;

export type Engine = Readonly<{ stop(): Promise<{ drained: boolean }> }>;

/** Starts one supervised runner per chain of the registry; `stop` aborts them and drains. */
export function start(options: EngineOptions): Engine {
  const { registry, run, clock, settings, onCrash, onHalt } = options;
  const stopping = new AbortController();
  const running = registry.chains.map((chain) =>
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
    ),
  );
  return {
    stop: () => {
      stopping.abort();
      return drain(running, settings().drainTimeoutMs, clock);
    },
  };
}
