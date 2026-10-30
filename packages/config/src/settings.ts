import type { z } from 'zod';

type Schemas = Readonly<Record<string, z.ZodType>>;

export type SettingsRow = { readonly key: string; readonly value: unknown };

export type SettingsOptions<S extends Schemas> = {
  /** One schema per `system.settings` key. */
  readonly schemas: S;
  /** The value used while a row is missing or invalid; it must pass its own schema. */
  readonly defaults: { readonly [K in keyof S]: z.infer<S[K]> };
  /** Reads the `system.settings` rows; the caller owns the database. */
  readonly read: () => Promise<readonly SettingsRow[]>;
  /** Called with the key of every setting whose row is missing or failed its schema. */
  readonly onInvalid: (key: string) => void;
  /** Called when a refresh could not read the rows; the last good values stay. */
  readonly onError: (error: unknown) => void;
  readonly refreshMs: number;
};

export type Settings<S extends Schemas> = {
  /** The current values, frozen; a new object after each refresh that read the rows. */
  readonly current: () => { readonly [K in keyof S]: z.infer<S[K]> };
  readonly refresh: () => Promise<void>;
  /** Stops the refresh timer; call it on shutdown. */
  readonly stop: () => void;
};

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

/**
 * Loads settings once, then again every `refreshMs`. A row that is missing or fails its schema gives the default for
 * that key and reports it; rows for unknown keys are ignored (ADR-0206).
 */
export async function loadSettings<const S extends Schemas>(options: SettingsOptions<S>): Promise<Settings<S>> {
  const { schemas, defaults, read, onInvalid, onError, refreshMs } = options;
  let values = deepFreeze({ ...defaults });

  const load = async (): Promise<void> => {
    const rows = new Map((await read()).map((row) => [row.key, row.value]));
    const next: Record<string, unknown> = {};
    for (const [key, schema] of Object.entries(schemas)) {
      const parsed = rows.has(key) ? await schema.safeParseAsync(rows.get(key)) : undefined;
      if (parsed?.success) next[key] = parsed.data;
      else {
        onInvalid(key);
        next[key] = (defaults as Record<string, unknown>)[key];
      }
    }
    values = deepFreeze(next as typeof values);
  };

  // One read at a time: a refresh asked for while one runs joins it, so a slow read cannot be overtaken by a newer one.
  let running: Promise<void> | undefined;
  const refresh = (): Promise<void> => {
    running ??= load().finally(() => {
      running = undefined;
    });
    return running;
  };

  await refresh();
  // A tick during a read is skipped, so one failed read reports once.
  const timer = setInterval(() => {
    if (!running) refresh().catch(onError);
  }, refreshMs);
  return { current: () => values, refresh, stop: () => clearInterval(timer) };
}
