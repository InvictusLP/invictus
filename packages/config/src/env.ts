import { invictusEnv } from '@invictus/contracts/internal';
import { createEnv } from '@t3-oss/env-core';
import type { z } from 'zod';

/** The fragment every process composes. `NODE_ENV` is not used to tell environments apart. */
export const baseEnv = { INVICTUS_ENV: invictusEnv };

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
  return createEnv({
    // `baseEnv` comes last so a fragment cannot loosen `INVICTUS_ENV`.
    server: { ...fragment, ...baseEnv },
    runtimeEnv: source,
    // The issues carry the received value; only the names leave this function.
    onValidationError: (issues) => {
      const failed = [...new Set(issues.map(({ path }) => String(path?.[0])))];
      throw new EnvError(failed, `Environment missing or invalid: ${failed.join(', ')}`);
    },
  }) as Parsed<typeof baseEnv & S>;
}
