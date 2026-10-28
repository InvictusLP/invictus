import type { LiveClientMessage, LiveServerMessage } from '@/internal/schemas/public';
import type { MockConfiguration } from '../config.ts';
import type { MockResponse } from '../handlers/pools.ts';
export type WorkerRequest =
  | { type: 'configure'; configuration: MockConfiguration }
  | { type: 'request'; id: number; url: string; init: { method?: string; body?: unknown; idempotencyKey?: string } }
  | { type: 'live-open'; id: number }
  | { type: 'live-send'; id: number; message: LiveClientMessage }
  | { type: 'live-close'; id: number };
export type WorkerResponse =
  | { type: 'response'; id: number; response: MockResponse }
  | { type: 'failure'; id: number; message: string }
  | { type: 'live-message'; id: number; message: LiveServerMessage }
  | { type: 'live-closed'; id: number };
