import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { type IncomingHttpHeaders, request } from 'node:http';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { webOrigin } from '../fakes/services.ts';

const BINARY = fileURLToPath(
  new URL(`../../../../target/debug/examples/parity${process.platform === 'win32' ? '.exe' : ''}`, import.meta.url),
);
const TRACEPARENT = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
/** What the transport adds, which no caller reads. */
const TRANSPORT = ['date', 'connection', 'keep-alive', 'transfer-encoding', 'content-length'];

export type Answer = { status: number; headers: Record<string, unknown>; body: unknown };
type Ask = { method?: 'GET' | 'POST' | 'OPTIONS'; headers?: Record<string, string> };

const answer = (status: number, headers: IncomingHttpHeaders | object, text: string): Answer => ({
  status,
  headers: Object.fromEntries(Object.entries(headers).filter(([name]) => !TRANSPORT.includes(name))),
  body: text === '' ? null : JSON.parse(text),
});

/** The Rust router on the same database as the TypeScript server; `sessions` are principals by token hash. */
export async function startRust(
  databaseUrl: string,
  sessions: Record<string, string>,
): Promise<{ port: number; stop: () => Promise<void> }> {
  const child: ChildProcess = spawn(BINARY, [], {
    env: {
      ...process.env,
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

export function askRust(port: number, path: string, { method = 'GET', headers = {} }: Ask = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const sent = request(
      { host: '127.0.0.1', port, path, method, headers: { traceparent: TRACEPARENT, ...headers } },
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
    sent.end();
  });
}

export async function askTypeScript(
  app: FastifyInstance,
  url: string,
  { method = 'GET', headers = {} }: Ask = {},
): Promise<Answer> {
  const response = await app.inject({ url, method, headers: { traceparent: TRACEPARENT, ...headers } });
  // `inject` gives a lone cookie as text, a socket gives a list.
  const { 'set-cookie': cookie, ...rest } = response.headers;
  const answered = cookie === undefined ? rest : { ...rest, 'set-cookie': [cookie].flat() };
  return answer(response.statusCode, answered, response.body);
}
