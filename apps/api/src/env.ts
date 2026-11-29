import { parseEnv, telemetryEnv } from '@invictus/config';
import { z } from 'zod';

/** A variable an environment may leave empty, which then counts as unset. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

/** One exact IPv4 or IPv6 address: no range, name or wildcard. */
const ipAddress = z.union([
  z.ipv4(),
  // Fastify's IP parser accepts an alphanumeric zone identifier on IPv6 addresses.
  z.string().refine((value) => z.ipv6().safeParse(value.replace(/%[0-9a-z]+$/i, '')).success),
]);

const port = z.coerce.number().int().min(1).max(65_535);

/** This app's variables. This file alone reads the environment. */
export const apiEnv = {
  ...telemetryEnv,
  /** The public listener, behind the edge proxy. */
  API_PUBLIC_PORT: port.default(8080),
  /** The internal listener, on the private network only; compose never publishes it. */
  API_INTERNAL_PORT: port.default(8081),
  /** The address both listeners bind to inside the container. */
  API_HOST: z.string().min(1).default('0.0.0.0'),
  /** The origin of the web app, the only origin that may write. */
  WEB_ORIGIN: z.url({ protocol: /^https?$/ }).transform((value) => new URL(value).origin),
  /** The API's own public origin, named as `servers` in the served OpenAPI document; absent leaves `servers` out. */
  API_PUBLIC_ORIGIN: z
    .url({ protocol: /^https?$/ })
    .transform((value) => new URL(value).origin)
    .optional(),
  /** The Telegram app's bearer credential, accepted on the internal listener only. */
  /** The bearer credential the Telegram app presents on the internal listener, a secret of at least 32 characters. */
  SERVICE_TOKEN: z.string().min(32),
  /**
   * The edge proxy's exact addresses, comma separated, whose forwarded client address is trusted; absent trusts none.
   * A range, a name, `true` or `*` is refused: trusting more than the proxy lets a caller choose its own address.
   */
  API_TRUST_PROXY: optional(
    z
      .string()
      .max(200)
      .refine((value) => value.split(',').every((address) => ipAddress.safeParse(address.trim()).success), {
        message: 'must be exact IP addresses, comma separated',
      }),
  ),
  /** 32 bytes as 64 hex characters, a secret: the key a Telegram user id is HMACed with. Linking a chat is refused while unset. */
  TELEGRAM_SUBJECT_KEY: optional(z.string().regex(/^[0-9a-f]{64}$/i)),
  /** 32 bytes as 64 hex characters, a secret: the AES-256-GCM key a Telegram chat id is stored under. */
  TELEGRAM_CHAT_KEY: optional(z.string().regex(/^[0-9a-f]{64}$/i)),
  /** The wallet vendor's app id, which a sign-in token must name as its audience. Sign-in is refused while unset. */
  PRIVY_APP_ID: optional(z.string().min(1).max(128)),
  /** The wallet vendor's app secret, a secret: it reads a user's linked logins. The sync of identities is refused while unset. */
  PRIVY_APP_SECRET: optional(z.string().min(1).max(256)),
  /** Where the vendor publishes the keys its tokens are signed with. */
  PRIVY_JWKS_URL: optional(z.url({ protocol: /^https$/ })),
  /** The secret that checks a sign-in form's challenge answer. Sign-in is refused while unset. */
  TURNSTILE_SECRET: optional(z.string().min(1).max(256)),
  /** Where error reports go, a secret: the DSN names the project's ingest key. Absent leaves error reporting off. */
  SENTRY_DSN: optional(
    z.url({ protocol: /^https$/ }).refine((value) => {
      const url = URL.parse(value);
      return url !== null && url.username.length > 0 && /^\d+$/.test(url.pathname.split('/').at(-1) ?? '');
    }, 'Invalid Sentry DSN'),
  ),
  /** The Postgres the api reads and writes, as its connection URL. */
  DATABASE_URL: z.url(),
  /** The cache Redis. */
  REDIS_URL: z.url(),
};

export const loadEnv = (source: Readonly<Record<string, string | undefined>> = process.env) => parseEnv(source, apiEnv);

export type Env = ReturnType<typeof loadEnv>;
