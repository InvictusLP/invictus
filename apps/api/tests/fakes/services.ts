import { createLogger } from '@invictus/observability';
import type { FastifyBaseLogger } from 'fastify';
import type { Services } from '../../src/services.ts';
import { defaultSettings } from '../../src/settings.ts';

/** A logger that writes nowhere. */
export const silentLog: FastifyBaseLogger = createLogger({
  service: 'api',
  role: 'api',
  version: '0',
  env: 'local',
  destination: { write: () => undefined },
});

/** Services whose stores answer as `alive` says; nothing is connected. */
export function fakeServices(alive = () => true): Services {
  return {
    pool: { waitingCount: 0 },
    redis: { defineCommand: () => undefined, apiGate: async () => ['anon', 0, '', 0] },
    ping: async () => alive(),
    readSettings: async () => [],
    close: async () => undefined,
  } as unknown as Services;
}

/** The origin the writes of the tests come from. */
export const webOrigin = 'https://app.invictus.test';

/** The defaults, except that a busy test machine is not shed: the event-loop bound is as wide as the setting allows. */
const testSettings = {
  ...defaultSettings,
  'api.shed': { ...defaultSettings['api.shed'], maxEventLoopDelayMs: 10_000 },
};
export const settings = () => testSettings;

/** The options every server of the tests shares. */
export const serverBase = { settings, webOrigin, serviceToken: 'x'.repeat(32), env: 'local' };
