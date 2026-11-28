import { parseEnv } from '@invictus/config';
import { z } from 'zod';

/** This app's variables. This file alone reads the environment. */
const telegramEnv = {
  /** The webhook's listener, behind the edge proxy. */
  TELEGRAM_PORT: z.coerce.number().int().min(1).max(65_535).default(8082),
  TELEGRAM_HOST: z.string().min(1).default('0.0.0.0'),
  /** A secret: Telegram sends it in `X-Telegram-Bot-Api-Secret-Token` (1 to 256 of `A-Z a-z 0-9 _ -`) with every update. */
  TELEGRAM_WEBHOOK_SECRET: z
    .string()
    .min(32)
    .max(256)
    .regex(/^[A-Za-z0-9_-]+$/),
  /** The api's internal listener, on the private network. */
  API_INTERNAL_URL: z.url({ protocol: /^https?$/ }).transform((value) => new URL(value).origin),
  /** How long a call to the api may take. This app has no database, so this bound is its own variable, not a setting. */
  API_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5000),
  /** A secret: the bearer credential the api's internal listener accepts. */
  SERVICE_TOKEN: z.string().min(32),
};

export const loadEnv = (source: Readonly<Record<string, string | undefined>> = process.env) =>
  parseEnv(source, telegramEnv);
