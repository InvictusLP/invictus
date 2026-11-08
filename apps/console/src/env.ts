import { parseEnv } from '@invictus/config';
import { z } from 'zod';

const port = z.coerce.number().int().min(1).max(65_535);

/** This app's variables. This file alone reads the environment. */
const consoleEnv = {
  /** The private listener's port. The console is never published beyond the private network. */
  CONSOLE_PORT: port.default(8090),
  /** The address to listen on: the tailnet interface's own address, never a wildcard in production. */
  CONSOLE_HOST: z.string().min(1).default('127.0.0.1'),
  /** The private network daemon's local API socket, which names who is behind an address. */
  TAILSCALE_SOCKET: z.string().min(1).default('/var/run/tailscale/tailscaled.sock'),
  DATABASE_URL: z.url(),
};

export const loadEnv = (source: Readonly<Record<string, string | undefined>> = process.env) =>
  parseEnv(source, consoleEnv);
