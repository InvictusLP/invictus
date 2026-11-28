import { invictusEnv } from '@invictus/contracts/internal';
import { z } from 'zod';

/** The fragment every process composes. `NODE_ENV` is not used to tell environments apart. */
export const baseEnv = { INVICTUS_ENV: invictusEnv };

/**
 * Where a process with no HTTP server of its own serves `/livez` and `/readyz`. The port stays unpublished; the
 * timeout is deployment's, since it must stay under the orchestrator's own probe timeout.
 */
export const probeEnv = {
  HEALTH_HOST: z.string().min(1).default('0.0.0.0'),
  HEALTH_PORT: z.coerce.number().int().min(1).max(65_535).default(8081),
  HEALTH_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(2000),
};

/** The Collector a process sends its telemetry to; without it a process sends to a Collector on its own host. */
export const telemetryEnv = { OTEL_EXPORTER_OTLP_ENDPOINT: z.url({ protocol: /^https?$/ }).optional() };

/** Names the variables that failed and why in a word, never what they held. */
export class EnvError extends Error {
  readonly variables: readonly string[];

  constructor(variables: readonly string[], message: string) {
    super(message);
    this.name = 'EnvError';
    this.variables = variables;
  }
}

type Shape = Readonly<Record<string, z.ZodType>>;
type Parsed<S extends Shape> = { [K in keyof S]: z.output<S[K]> };

/**
 * Parses `source` once against `baseEnv` and the process's own variables, which an app composes by spreading the
 * fragments of the packages it uses. Throws `EnvError` naming every missing or invalid variable.
 */
export function parseEnv<const S extends Shape>(
  source: Readonly<Record<string, string | undefined>>,
  fragment: S,
): Parsed<typeof baseEnv & S> {
  // `baseEnv` comes last so a fragment cannot loosen `INVICTUS_ENV`.
  const values: Record<string, unknown> = {};
  const failed: string[] = [];
  for (const [name, schema] of Object.entries({ ...fragment, ...baseEnv })) {
    const result = schema.safeParse(source[name]);
    if (result.success) values[name] = result.data;
    else failed.push(name);
  }
  if (failed.length > 0) throw new EnvError(failed, `Environment missing or invalid: ${failed.join(', ')}`);
  return values as Parsed<typeof baseEnv & S>;
}
