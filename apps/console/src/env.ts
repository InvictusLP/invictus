import { parseEnv } from '@invictus/config';
import { z } from 'zod';

const port = z.coerce.number().int().min(1).max(65_535);

/** This app's variables. This file alone reads the environment. */
const consoleEnv = {
  CONSOLE_PORT: port.default(8090),
  /** The address the console listens on: the host's tailnet address, never a public one. No default: unset refuses to start. */
  CONSOLE_HOST: z.string().min(1),
  /** The console's own https origin, the only origin whose requests may change anything. */
  CONSOLE_ORIGIN: z.url({ protocol: /^https$/ }).transform((value) => new URL(value).origin),
  /** The login of the first maintainer, listed as an admin once while no maintainer exists. */
  CONSOLE_FIRST_MAINTAINER: z
    .email()
    .transform((value) => value.toLowerCase())
    .optional(),
  /** Lets the first maintainer enrol a first passkey while they hold none; a secret of at least 32 characters. Absent turns enrolment off. */
  CONSOLE_ENROLMENT_CODE: z.string().min(32).max(256).optional(),
  DATABASE_URL: z.url(),
};

export const loadEnv = (source: Readonly<Record<string, string | undefined>> = process.env) =>
  parseEnv(source, consoleEnv);
