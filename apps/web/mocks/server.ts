import { createServer } from 'node:http';
import { createLiveHub } from './handlers/live-hub.ts';
import { openStream, postMessage } from './handlers/pool-live.ts';
import { type MockResponse, SCENARIOS } from './handlers/pools.ts';
import { createMockRuntime } from './runtime.ts';

const epoch = process.env.MOCK_EPOCH ? Number(process.env.MOCK_EPOCH) : undefined;
if (epoch !== undefined && (!Number.isSafeInteger(epoch) || epoch <= 0))
  throw new Error('MOCK_EPOCH must be positive Unix seconds');
const configuration = {
  scenario: process.env.MOCK_SCENARIO ?? 'healthy',
  ...(epoch ? { epoch } : {}),
  frozen: process.env.MOCK_FROZEN === 'true',
};
let runtime = createMockRuntime(configuration);
let live = createLiveHub(runtime.market, () => runtime.scenario, runtime.epoch);
const tick = setInterval(() => live.tick(Math.floor(runtime.now())), 1000);
const send = (response: import('node:http').ServerResponse, answer: MockResponse) => {
  response.writeHead(answer.status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    ...answer.headers,
  });
  response.end(JSON.stringify(answer.body));
};
const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const origin = process.env.MOCK_ALLOWED_ORIGIN ?? 'http://localhost:3000';
  response.setHeader('Access-Control-Allow-Origin', origin);
  response.setHeader('Access-Control-Allow-Credentials', 'true');
  response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Idempotency-Key');
  response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (request.method === 'OPTIONS') {
    response.writeHead(204);
    response.end();
    return;
  }
  if (url.pathname === '/__mock' && request.method === 'GET') {
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end(
      `<!doctype html><title>Invictus mock controls</title><h1>Mock API</h1><p>Sample data only. No funds move.</p><form method="post" action="/__mock/scenario">${SCENARIOS.map((name) => `<label><input type="radio" name="scenario" value="${name}"${name === runtime.scenario ? ' checked' : ''}>${name}</label><br>`).join('')}<button>Apply</button></form>`,
    );
    return;
  }
  if (url.pathname === '/v1/live' && request.method === 'GET') {
    openStream(live, request, response);
    return;
  }
  const connection = /^\/v1\/live\/([\w-]{8,64})$/.exec(url.pathname);
  if (connection?.[1] && request.method === 'POST') {
    postMessage(live, connection[1], request, response);
    return;
  }
  let text = '';
  for await (const chunk of request) {
    text += chunk;
    if (Buffer.byteLength(text) > 16_384) {
      send(response, {
        status: 413,
        body: { error: { code: 'body_too_large', message: 'At most 16 KB per request.' } },
      });
      return;
    }
  }
  if (url.pathname === '/__mock/scenario' && request.method === 'POST') {
    const scenario = new URLSearchParams(text).get('scenario');
    if (!SCENARIOS.some((value) => value === scenario)) {
      send(response, { status: 400, body: { error: { code: 'bad_request', message: 'Unknown scenario' } } });
      return;
    }
    for (const connection of live.connections.values()) connection.end();
    runtime = createMockRuntime({ ...configuration, scenario: scenario ?? 'healthy' });
    live = createLiveHub(runtime.market, () => runtime.scenario, runtime.epoch);
    response.writeHead(303, { location: '/__mock' });
    response.end();
    return;
  }
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    send(response, { status: 400, body: { error: { code: 'bad_request', message: 'Invalid JSON body.' } } });
    return;
  }
  const key = request.headers['idempotency-key'];
  try {
    const answer = runtime.request(url.pathname + url.search, {
      method: request.method ?? 'GET',
      ...(body === undefined ? {} : { body }),
      ...(typeof key === 'string' ? { idempotencyKey: key } : {}),
    });
    if (answer.delayMs) await new Promise((resolve) => setTimeout(resolve, answer.delayMs));
    send(response, answer);
  } catch {
    send(response, {
      status: 500,
      body: { error: { code: 'internal', message: 'The mock could not produce a valid response.' } },
    });
  }
});
server.on('close', () => clearInterval(tick));
server.listen(Number(process.env.MOCK_PORT ?? 3101), '127.0.0.1', () =>
  console.log(`Mock reference API: http://127.0.0.1:${process.env.MOCK_PORT ?? 3101}`),
);
