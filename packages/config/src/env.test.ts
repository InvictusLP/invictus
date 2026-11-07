import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { EnvError, parseEnv } from './index.ts';

const fragment = { DATABASE_URL: z.url(), PORT: z.coerce.number().int() };

describe('parseEnv', () => {
  it('parses the base and the process fragment', () => {
    const env = parseEnv({ INVICTUS_ENV: 'staging', DATABASE_URL: 'postgres://u:p@h/db', PORT: '8080' }, fragment);
    expect(env).toEqual({ INVICTUS_ENV: 'staging', DATABASE_URL: 'postgres://u:p@h/db', PORT: 8080 });
  });

  it('has no default for INVICTUS_ENV and ignores NODE_ENV', () => {
    const source = { NODE_ENV: 'production', DATABASE_URL: 'postgres://h/db', PORT: '1' };
    expect(() => parseEnv(source, fragment)).toThrow(/INVICTUS_ENV/);
  });

  it('fails naming every bad variable and never a value', () => {
    const source = { INVICTUS_ENV: 'prod', DATABASE_URL: 'hunter2-not-a-url' };
    let error: unknown;
    try {
      parseEnv(source, fragment);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(EnvError);
    expect((error as EnvError).variables).toEqual(['DATABASE_URL', 'PORT', 'INVICTUS_ENV']);
    expect((error as EnvError).message).not.toMatch(/hunter2|prod\b(?!,)/);
    expect((error as EnvError).message).toBe('Environment missing or invalid: DATABASE_URL, PORT, INVICTUS_ENV');
  });
});

describe('parseEnv with several issues for one variable', () => {
  it('names the variable once', () => {
    const source = { INVICTUS_ENV: 'local', TOKEN: 'abc' };
    const strict = {
      TOKEN: z
        .string()
        .min(10)
        .regex(/^[0-9]+$/),
    };
    expect(() => parseEnv(source, strict)).toThrow(
      expect.objectContaining({ variables: ['TOKEN'], message: 'Environment missing or invalid: TOKEN' }),
    );
  });
});

describe('parseEnv base', () => {
  it('lets no fragment loosen INVICTUS_ENV', () => {
    expect(() => parseEnv({}, { INVICTUS_ENV: z.string().default('local') })).toThrow(/INVICTUS_ENV/);
  });
});
