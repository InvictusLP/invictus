import { describe, expect, it, vi } from 'vitest';
import { silentLog } from '../tests/fakes/services.ts';
import { type StopOptions, stop } from './shutdown.ts';

const options = (over: Partial<StopOptions> = {}): StopOptions => ({
  lifecycle: { draining: false },
  servers: [{ close: async () => undefined }],
  drainTimeoutMs: 1000,
  stopSettings: () => undefined,
  services: { close: async () => undefined },
  flushTelemetry: async () => ({ flushed: true }),
  log: silentLog,
  ...over,
});

describe('stop', () => {
  it('turns readiness off, closes everything and exits 0', async () => {
    const o = options();
    expect(await stop(o)).toBe(0);
    expect(o.lifecycle.draining).toBe(true);
  });

  it('exits 0 and warns when telemetry cannot be flushed', async () => {
    const warn = vi.spyOn(silentLog, 'warn');
    expect(await stop(options({ flushTelemetry: async () => ({ flushed: false }) }))).toBe(0);
    expect(warn).toHaveBeenCalledOnce();
  });

  it('exits 1 when the drain times out, and still closes the stores and flushes', async () => {
    const close = vi.fn(async () => undefined);
    const flush = vi.fn(async () => ({ flushed: true }));
    const code = await stop(
      options({
        drainTimeoutMs: 20,
        servers: [{ close: () => new Promise(() => undefined) }],
        services: { close },
        flushTelemetry: flush,
      }),
    );
    expect(code).toBe(1);
    expect(close).toHaveBeenCalledOnce();
    expect(flush).toHaveBeenCalledOnce();
  });

  it('flushes telemetry and exits 1 when closing the stores fails', async () => {
    const flush = vi.fn(async () => ({ flushed: true }));
    const code = await stop(
      options({
        services: {
          close: async () => {
            throw new Error('redis down');
          },
        },
        flushTelemetry: flush,
      }),
    );
    expect(code).toBe(1);
    expect(flush).toHaveBeenCalledOnce();
  });
});
