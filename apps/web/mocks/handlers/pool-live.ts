import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import type { LiveHub } from './live-hub.ts';

export type { LiveHub } from './live-hub.ts';

/** A client frame is at most this long; the real API closes the socket on a longer one. */
const MAX_FRAME_BYTES = 4096;
/** The close code for a frame that is not a client message. */
const POLICY_VIOLATION = 1008;
const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES, perMessageDeflate: false });

/**
 * `GET /v1/live` with an upgrade: from the allowed origin only, and only while the hub takes connections. Each frame
 * is one client message; each hub message is one text frame.
 */
export const upgrade = (
  hub: LiveHub,
  { origin, now }: { origin: string; now: () => number },
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
) => {
  const refuse = (status: string) => {
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  };
  if (request.headers.origin !== origin) return refuse('403 Forbidden');
  if (!hub.accepting()) return refuse('503 Service Unavailable');
  sockets.handleUpgrade(request, socket, head, (ws) => {
    // Receiver failures happen before a message reaches the JSON handler.
    ws.on('error', () => ws.terminate());
    const id = hub.open(
      (message) => ws.send(JSON.stringify(message)),
      () => ws.close(1001),
    );
    ws.on('message', (data, isBinary) => {
      let body: unknown = null;
      try {
        if (!isBinary) body = JSON.parse(data.toString());
      } catch {
        body = null;
      }
      if (hub.receive(id, body, now()) === 400) ws.close(POLICY_VIOLATION);
    });
    ws.on('close', () => hub.close(id));
  });
};
