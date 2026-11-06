import { parseEnv } from '@invictus/config';
import { z } from 'zod';

const port = z.coerce.number().int().min(1).max(65_535);

/** This app's variables. This file alone reads the environment. */
const apiEnv = {
  /** The public listener, behind the edge proxy. */
  API_PUBLIC_PORT: port.default(8080),
  /** The internal listener, on the private network only; compose never publishes it. */
  API_INTERNAL_PORT: port.default(8081),
  API_HOST: z.string().min(1).default('0.0.0.0'),
  /** The origin of the web app, the only origin that may write. */
  WEB_ORIGIN: z.url({ protocol: /^https?$/ }).transform((value) => new URL(value).origin),
  /** The API's own public origin, named as `servers` in the served OpenAPI document; absent leaves `servers` out. */
  API_PUBLIC_ORIGIN: z
    .url({ protocol: /^https?$/ })
    .transform((value) => new URL(value).origin)
    .optional(),
  /** The Telegram app's bearer credential, accepted on the internal listener only. */
  SERVICE_TOKEN: z.string().min(32),
  /** Addresses of the edge proxy whose forwarded client address is trusted; absent trusts none. */
  API_TRUST_PROXY: z.string().min(1).optional(),
  DATABASE_URL: z.url(),
  /** The cache Redis. */
  REDIS_URL: z.url(),
};

export const loadEnv = (source: Readonly<Record<string, string | undefined>> = process.env) => parseEnv(source, apiEnv);

export type Env = ReturnType<typeof loadEnv>;
