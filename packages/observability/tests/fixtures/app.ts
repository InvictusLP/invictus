// A tiny http server and one request to it, then the spans and log lines it produced, as JSON on stdout.
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLogger } from '../../src/index.ts';
import { createLogSink } from '../fakes/telemetry.ts';

const sink = createLogSink();
const log = createLogger({ service: 'api', role: 'api', version: '0', env: 'local', destination: sink.destination });
const server = createServer((request, response) => {
  if (request.url === '/pools') log.info('handled');
  response.end('ok');
});
// A unix socket in a private directory: the instrumented server and client, with no network port.
const directory = mkdtempSync(join(tmpdir(), 'trace-'));
const socketPath = join(directory, 's');
await new Promise<void>((resolve) => server.listen(socketPath, resolve));
const request = (path: string) =>
  new Promise<void>((resolve) => get({ socketPath, path }, (res) => res.resume().on('end', resolve)));
for (const path of ['/pools', '/livez']) await request(path);
// The server's span ends when its response closes, which the client may see end first: closing waits for it.
await new Promise((resolve) => server.close(resolve));
rmSync(directory, { recursive: true, force: true });
const { harness } = globalThis as unknown as {
  harness: {
    flushSpans(): Promise<void>;
    spans: {
      getFinishedSpans(): {
        name: string;
        kind: number;
        spanContext(): { traceId: string };
        attributes: Record<string, unknown>;
      }[];
    };
  };
};
await harness.flushSpans();
const spans = harness.spans
  .getFinishedSpans()
  .map((s) => ({ name: s.name, kind: s.kind, traceId: s.spanContext().traceId, path: s.attributes['url.path'] }));
console.log(JSON.stringify({ spans, lines: sink.lines() }));
