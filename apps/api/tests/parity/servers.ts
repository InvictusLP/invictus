import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { type IncomingHttpHeaders, request } from 'node:http';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { loadSettings, type SettingsRow } from '@invictus/config';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import type pg from 'pg';
import { cacheSession, revokeCached } from '../../src/auth/sessions.ts';
import { telegramKeysOf } from '../../src/auth/telegram-keys.ts';
import { buildServer } from '../../src/server.ts';
import type { Services } from '../../src/services.ts';
import { defaultSettings, settingsSchemas } from '../../src/settings.ts';
import { serverBase, silentLog, webOrigin } from '../fakes/services.ts';

const BINARY = fileURLToPath(
  new URL(`../../../../target/debug/examples/parity${process.platform === 'win32' ? '.exe' : ''}`, import.meta.url),
);
const TRACEPARENT = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
/** What the transport adds, which no caller reads. */
const TRANSPORT = ['date', 'connection', 'keep-alive', 'transfer-encoding', 'content-length'];

export type Answer = { status: number; headers: Record<string, unknown>; body: unknown };
export type Ask = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS';
  headers?: Record<string, string>;
  /** The bytes of the body, sent as they are. */
  body?: string | undefined;
};

const answer = (status: number, headers: IncomingHttpHeaders | object, text: string): Answer => ({
  status,
  headers: Object.fromEntries(Object.entries(headers).filter(([name]) => !TRANSPORT.includes(name))),
  body: text === '' ? null : JSON.parse(text),
});

/**
 * What both must agree on: all but two deliberate differences, each asserted on Rust's side by the tests.
 * - A cached TypeScript answer sets `Vary: Accept-Encoding` over the `Origin` its CORS plugin put there, so a shared
 *   cache could give the web app an answer stored without its CORS header. Rust always names both.
 * - A TypeScript refusal of a cached read keeps the `ETag` of the answer it did not give, so sending it back is a 304
 *   for something that does not exist. A Rust refusal has none.
 */
export function agreed({ status, headers: { vary: _vary, etag, ...headers }, body }: Answer): Answer {
  return { status, headers: status < 400 ? { ...headers, etag } : headers, body };
}

/** The headers of a browser that holds the session `token`. */
export const cookie = (token: string) => ({ cookie: `other=1; __Host-invictus_session=${token}` });

const UNLIMITED = { perMinute: 100_000, burst: 10_000 };

/** The TypeScript server with what `system.settings` holds now, but for a rate limit and an overload no case meets. */
export async function startTypeScript(
  pool: pg.Pool,
  redis: Redis,
  listener: 'public' | 'internal' | 'unconfigured' = 'public',
): Promise<FastifyInstance> {
  const { current, stop } = await loadSettings({
    schemas: settingsSchemas,
    defaults: defaultSettings,
    read: async () => (await pool.query<SettingsRow>('SELECT key, value FROM system.settings')).rows,
    onInvalid: () => {},
    onError: () => {},
    refreshMs: 3_600_000,
  });
  stop();
  const settings = {
    ...current(),
    // No event-loop bound: a sample the busy test process misses reads as an endless delay.
    'api.shed': { ...current()['api.shed'], maxEventLoopDelayMs: 0 },
    'api.gate': { ...current()['api.gate'], public: UNLIMITED, private: UNLIMITED },
  };
  const telegramKeys =
    listener === 'internal'
      ? telegramKeysOf({ TELEGRAM_SUBJECT_KEY: '11'.repeat(32), TELEGRAM_CHAT_KEY: '22'.repeat(32) })
      : undefined;
  return buildServer({
    ...serverBase,
    settings: () => settings,
    kind: listener === 'public' ? 'public' : 'internal',
    ...(telegramKeys ? { telegramKeys } : {}),
    services: { pool, redis, ping: async () => true } as unknown as Services,
    log: silentLog,
    lifecycle: { draining: false },
  });
}

/** Keeps `sessions`, principals by token hash and empty text for one that ended, where the TypeScript gate reads them. */
export async function signIn(redis: Redis, sessions: Record<string, string>, nobody: string): Promise<void> {
  const absoluteMs = 3_600_000;
  for (const [hash, principal] of Object.entries(sessions)) {
    await cacheSession(redis, serverBase.env, { hash, principal: principal || nobody, nowMs: Date.now(), absoluteMs });
    if (!principal) await revokeCached(redis, serverBase.env, [hash], absoluteMs);
  }
}

/** The Rust router on the same database as the TypeScript server; `sessions` are principals by token hash. */
export async function startRust(
  databaseUrl: string,
  sessions: Record<string, string>,
  listener: 'public' | 'internal' | 'unconfigured' = 'public',
): Promise<{ port: number; stop: () => Promise<void> }> {
  const child: ChildProcess = spawn(BINARY, [], {
    env: {
      ...process.env,
      PARITY_LISTENER: listener,
      PARITY_DATABASE_URL: databaseUrl,
      PARITY_WEB_ORIGIN: webOrigin,
      PARITY_SESSIONS: JSON.stringify(sessions),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  if (!child.stdout) throw new Error('the Rust server has no output');
  const lines = createInterface({ input: child.stdout });
  const [line] = await Promise.race([
    once(lines, 'line'),
    once(child, 'exit').then(() => {
      throw new Error('the Rust server stopped before it listened');
    }),
  ]);
  return {
    port: Number(String(line).split(':').at(-1)),
    stop: async () => {
      const gone = once(child, 'exit');
      child.kill();
      await gone;
    },
  };
}

export function askRust(port: number, path: string, { method = 'GET', headers = {}, body }: Ask = {}): Promise<Answer> {
  // Node sends the body of a DELETE without its length.
  const length = body === undefined ? {} : { 'content-length': String(Buffer.byteLength(body)) };
  return new Promise((resolve, reject) => {
    const sent = request(
      { host: '127.0.0.1', port, path, method, headers: { traceparent: TRACEPARENT, ...length, ...headers } },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () =>
          resolve(answer(response.statusCode ?? 0, response.headers, Buffer.concat(chunks).toString('utf8'))),
        );
      },
    );
    sent.on('error', reject);
    sent.end(body);
  });
}

export async function askTypeScript(
  app: FastifyInstance,
  url: string,
  { method = 'GET', headers = {}, body }: Ask = {},
): Promise<Answer> {
  const response = await app.inject({
    url,
    method,
    headers: { traceparent: TRACEPARENT, ...headers },
    ...(body !== undefined && { payload: body }),
  });
  // `inject` gives a lone cookie as text, a socket gives a list.
  const { 'set-cookie': set, ...rest } = response.headers;
  const answered = set === undefined ? rest : { ...rest, 'set-cookie': [set].flat() };
  return answer(response.statusCode, answered, response.body);
}
