import type { Clock } from '@invictus/observability';
import { type BulkheadPolicy, BulkheadRejectedError, bulkhead } from 'cockatiel';
import { ChainError } from '../errors.ts';
import type { ChainSpec } from '../registry/spec.ts';
import { type Channel, channels, channelTiers } from './channels.ts';
import { createEndpoint, type EndpointConfig, type EndpointStats, type Fetch, type Log } from './endpoint.ts';
import type { TransportSettings } from './settings.ts';
import { type MethodClass, tiers } from './tiers.ts';

export type CallRequest = {
  readonly channel: Channel;
  readonly methodClass: MethodClass;
  readonly method: string;
  readonly params: readonly unknown[];
  /** Throws a `ChainError('invalid', …)` for an answer that must not be used; it is counted and the next endpoint asked. */
  readonly validate?: (result: unknown) => void;
  /** Recognizes an RPC error that means a successful null answer; provider text must not be retained. */
  readonly isNullError?: (code: number, message: string) => boolean;
};

export type Transport = {
  readonly spec: ChainSpec;
  readonly call: (request: CallRequest) => Promise<unknown>;
  readonly stats: () => Readonly<Record<string, EndpointStats>>;
};

export type TransportOptions = {
  readonly spec: ChainSpec;
  readonly endpoints: readonly EndpointConfig[];
  readonly settings: TransportSettings;
  readonly clock: Clock;
  readonly fetch: Fetch;
  readonly log: Log;
};

/**
 * One chain's reads: each call tries the endpoints in tier order, skipping those that are open or disabled, and
 * returns the first answer that validates. A request fault (a revert, a range too large) is the caller's and is not
 * retried elsewhere.
 */
export function createTransport(options: TransportOptions): Transport {
  const { spec, endpoints: configs, settings, clock, fetch, log } = options;
  const deps = { chain: spec.id, clock, fetch, log, settings };
  const ordered = tiers.flatMap((tier) => configs.filter((config) => config.tier === tier));
  const endpoints = ordered.map((config) => createEndpoint(config, deps));
  // At most `concurrency` calls run on a channel and `queue` wait; a call past that is refused, not buffered.
  const limiters = Object.fromEntries(
    channels.map((c) => [c, bulkhead(settings[c].concurrency, settings[c].queue)]),
  ) as Record<Channel, BulkheadPolicy>;

  async function route(request: CallRequest): Promise<unknown> {
    const { channel, methodClass, method, params, validate, isNullError } = request;
    const candidates = endpoints.filter((e) => channelTiers[channel].includes(e.tier) && e.serves(methodClass));
    const tried: string[] = [];
    for (const endpoint of candidates) {
      try {
        return await endpoint.call(methodClass, method, params, validate, isNullError);
      } catch (error) {
        if (error instanceof ChainError && error.kind === 'request') throw error;
        tried.push(`${endpoint.id}: ${error instanceof ChainError ? error.kind : 'provider'}`);
        // Any other kind was settled by the endpoint; try the next one.
      }
    }
    // Ids and kinds only: never a URL or the provider's text.
    const why =
      tried.length > 0
        ? ` (${tried.join(', ')})`
        : endpoints.some((e) => channelTiers[channel].includes(e.tier))
          ? ` (no endpoint on this channel serves ${methodClass})`
          : ' (no endpoint on this channel)';
    throw new ChainError('unavailable', `${spec.id}: no endpoint could serve ${methodClass} on ${channel}${why}`);
  }

  return {
    spec,
    call: (request) =>
      limiters[request.channel]
        .execute(() => route(request))
        .catch((error: unknown) => {
          if (error instanceof BulkheadRejectedError) throw new ChainError('saturated', 'Channel is full');
          throw error;
        }),
    stats: () => Object.fromEntries(endpoints.map((e) => [e.id, e.stats()])),
  };
}
