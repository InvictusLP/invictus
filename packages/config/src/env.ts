import { z } from 'zod';

export const ENVIRONMENTS = ['local', 'staging', 'production'] as const;

/** The fragment every process composes. `NODE_ENV` is not used to tell environments apart. */
export const baseEnv = { INVICTUS_ENV: z.enum(ENVIRONMENTS) };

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
