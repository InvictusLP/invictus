import { createLogger } from '@invictus/observability';
import type { Services } from '../../src/services.ts';

/** A logger that writes nowhere. */
export const silentLog = createLogger({
  service: 'api',
  role: 'api',
  version: '0',
  env: 'local',
  destination: { write: () => undefined },
});

/** Services whose stores answer as `alive` says; nothing is connected. */
export function fakeServices(alive = () => true): Services {
  return {
    ping: async () => alive(),
    readSettings: async () => [],
    close: async () => undefined,
  } as unknown as Services;
}
