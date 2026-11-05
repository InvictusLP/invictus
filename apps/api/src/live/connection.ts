import type { WebSocket } from '@fastify/websocket';
import type { LiveClientMessage, LiveServerMessage } from '@invictus/contracts';
import type { ApiSettings } from '../settings.ts';
import { createFrameLimiter, parseFrame } from './messages.ts';
import { createSlowGuard } from './slow.ts';

export const CLOSE = { goingAway: 1001, policy: 1008, maxLife: 4000, tooSlow: 1013 } as const;

export type Connection = {
  readonly send: (message: LiveServerMessage) => void;
  /** A frame already serialized, as the tick shares one body among watchers. */
  readonly sendText: (text: string) => void;
  readonly close: (code: number, reason: string) => void;
};

export type ConnectionOptions = {
  readonly settings: () => ApiSettings['api.live'];
  readonly now: () => number;
  readonly onMessage: (message: LiveClientMessage, connection: Connection) => void;
  readonly onClose: () => void;
};

/**
 * Runs one socket: says `hello`, pings and closes a peer that does not answer, ends the socket after its maximum
 * life, closes on a client frame that is binary, over the rate or not a message of the contract, and closes a peer
 * whose send buffer grows past the slow bounds. Timers die with the socket.
 */
export function runConnection(socket: WebSocket, options: ConnectionOptions): Connection {
  const { settings, now, onMessage, onClose } = options;
  const slow = createSlowGuard(() => settings().slow);
  const allow = createFrameLimiter(() => settings().maxFramesPerSecond);
  let answered = true;

  const close = (code: number, reason: string) => {
    if (socket.readyState === socket.OPEN) socket.close(code, reason);
  };
  const checkBuffer = () => {
    if (slow(socket.bufferedAmount, now())) close(CLOSE.tooSlow, 'too slow');
  };
  const sendText = (text: string) => {
    if (socket.readyState !== socket.OPEN) return;
    socket.send(text, (error) => {
      if (error) socket.terminate();
    });
    checkBuffer();
  };
  const connection: Connection = { send: (message) => sendText(JSON.stringify(message)), sendText, close };

  const life = setTimeout(close, settings().maxLifeMs, CLOSE.maxLife, 'maximum life');
  const ping = setInterval(() => {
    if (!answered) return socket.terminate();
    answered = false;
    socket.ping();
    checkBuffer();
  }, settings().pingIntervalMs);
  socket.on('pong', () => {
    answered = true;
  });
  socket.on('message', (data, isBinary) => {
    const message = !isBinary && allow(now()) ? parseFrame(data.toString()) : null;
    if (message) onMessage(message, connection);
    else close(CLOSE.policy, 'invalid frame');
  });
  socket.once('close', () => {
    clearTimeout(life);
    clearInterval(ping);
    onClose();
  });
  connection.send({ type: 'hello' });
  return connection;
}
