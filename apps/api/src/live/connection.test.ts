import { EventEmitter } from 'node:events';
import type { WebSocket } from '@fastify/websocket';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultSettings } from '../settings.ts';
import { CLOSE, runConnection } from './connection.ts';

const live = defaultSettings['api.live'];

class FakeSocket extends EventEmitter {
  OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  sent: string[] = [];
  closed: [number, string][] = [];
  send = (text: string, done: (error?: Error) => void) => {
    this.sent.push(text);
    done();
  };
  close = (code: number, reason: string) => {
    this.closed.push([code, reason]);
    this.readyState = 3;
  };
  ping = vi.fn();
  terminate = vi.fn();
}

const start = (settings = live) => {
  const socket = new FakeSocket();
  let clock = 0;
  const connection = runConnection(socket as unknown as WebSocket, {
    settings: () => settings,
    now: () => clock,
    onMessage: vi.fn(),
    onClose: vi.fn(),
  });
  return { socket, connection, advance: (ms: number) => (clock += ms) };
};

afterEach(() => vi.useRealTimers());

describe('connection', () => {
  it('says hello first', () => {
    expect(start().socket.sent).toEqual(['{"type":"hello"}']);
  });

  it('closes 1013 when a send leaves the buffer past the hard bound', () => {
    const { socket, connection } = start();
    socket.bufferedAmount = live.slow.hardBytes + 1;
    connection.send({ type: 'hello' });
    expect(socket.closed).toEqual([[CLOSE.tooSlow, 'too slow']]);
  });

  it('closes 1013 when the buffer stays past the soft bound for the soft time', () => {
    const { socket, connection, advance } = start();
    socket.bufferedAmount = live.slow.softBytes + 1;
    connection.send({ type: 'hello' });
    advance(live.slow.softMs);
    connection.send({ type: 'hello' });
    expect(socket.closed).toEqual([[CLOSE.tooSlow, 'too slow']]);
  });

  it('terminates a peer that did not answer the last ping', () => {
    vi.useFakeTimers();
    const { socket } = start();
    vi.advanceTimersByTime(live.pingIntervalMs);
    expect(socket.ping).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(live.pingIntervalMs);
    expect(socket.terminate).toHaveBeenCalledOnce();
  });

  it('keeps a peer that answers, until its maximum life', () => {
    vi.useFakeTimers();
    const { socket } = start();
    for (let t = 0; t < live.maxLifeMs; t += live.pingIntervalMs) {
      vi.advanceTimersByTime(live.pingIntervalMs);
      socket.emit('pong');
    }
    expect(socket.terminate).not.toHaveBeenCalled();
    expect(socket.closed).toEqual([[CLOSE.maxLife, 'maximum life']]);
  });

  it('closes 1008 on a binary frame, an invalid frame and a frame over the rate', () => {
    for (const frame of [
      [Buffer.from('{}'), true],
      [Buffer.from('{}'), false],
    ] as const) {
      const { socket } = start();
      socket.emit('message', ...frame);
      expect(socket.closed).toEqual([[CLOSE.policy, 'invalid frame']]);
    }
    const { socket, advance } = start({ ...live, maxFramesPerSecond: 1 });
    const resync = Buffer.from(JSON.stringify({ type: 'resync', topic: 'pool/a/b/c/d/e' }));
    socket.emit('message', resync, false);
    advance(10);
    socket.emit('message', resync, false);
    expect(socket.closed).toEqual([[CLOSE.policy, 'invalid frame']]);
  });
});
