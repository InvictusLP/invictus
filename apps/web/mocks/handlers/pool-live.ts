import type { IncomingMessage, ServerResponse } from 'node:http';
import type { LiveHub } from './live-hub.ts';
import { error } from './pools.ts';

export { createLiveHub, DROP_EVERY, type LiveHub } from './live-hub.ts';
/** `GET /v1/live`: holds the response open and writes each message as one event. */
export const openStream = (hub: LiveHub, request: IncomingMessage, response: ServerResponse) => {
  if (!hub.accepting()) {
    const answer = error(503, 'unavailable', 'The live stream is down.');
    response.writeHead(answer.status, answer.headers);
    response.end(JSON.stringify(answer.body));
    return;
  }
  // The headers go first, so the hello is not held behind them.
  response.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-store, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  response.flushHeaders();
  const id = hub.open(
    (message) => response.write(`data: ${JSON.stringify(message)}\n\n`),
    () => response.end(),
  );
  request.on('close', () => hub.close(id));
};

/** `POST /v1/live/{connection}`: one client message, at most 2 kB. */
export const postMessage = (hub: LiveHub, id: string, request: IncomingMessage, response: ServerResponse) => {
  let text = '';
  request.on('data', (chunk) => {
    if (text.length < 2048) text += chunk;
  });
  request.on('end', () => {
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    response.writeHead(hub.receive(id, body, Math.floor(Date.now() / 1000)));
    response.end();
  });
};
