// A tiny http server and one request to it, then the spans and log lines it produced, as JSON on stdout.
import { createServer, get } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createLogger } from '../../src/index.ts';
import { createLogSink } from '../fakes/telemetry.ts';

const sink = createLogSink();
const log = createLogger({ service: 'api', role: 'api', version: '0', env: 'local', destination: sink.destination });
const server = createServer((request, response) => {
  if (request.url === '/pools') log.info('handled');
  response.end('ok');
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address() as AddressInfo;
const request = (path: string) =>
  new Promise<void>((resolve) => get({ host: '127.0.0.1', port, path }, (res) => res.resume().on('end', resolve)));
for (const path of ['/pools', '/livez']) await request(path);
server.close();
const { harness } = globalThis as unknown as {
  harness: {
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
const spans = harness.spans
  .getFinishedSpans()
  .map((s) => ({ name: s.name, kind: s.kind, traceId: s.spanContext().traceId, path: s.attributes['url.path'] }));
console.log(JSON.stringify({ spans, lines: sink.lines() }));
