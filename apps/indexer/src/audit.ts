import { createTransport, defaultTransportSettings, type TransportOptions } from '@invictus/chains';
import { EnvError } from '@invictus/config';

/** The operator must be independent of every live fallback, including endpoints under different hostnames. */
export function independentTransport(
  options: Pick<TransportOptions, 'spec' | 'endpoints' | 'clock' | 'fetch' | 'log'> & { url: string | undefined },
) {
  const { spec, endpoints, url, clock, fetch, log } = options;
  const variable = `AUDIT_RPC_${spec.slug}`;
  if (url === undefined) throw new EnvError([variable], `an independent audit RPC is required for ${spec.id}`);
  // Different paths, ports or credentials on one host do not establish another operator.
  const hostname = (value: string) => new URL(value).hostname.toLowerCase().replace(/\.$/, '');
  if (endpoints.some((endpoint) => hostname(endpoint.url) === hostname(url)))
    throw new EnvError(
      [variable],
      `the audit RPC must use a separate operator from every live endpoint for ${spec.id}`,
    );
  return createTransport({
    spec,
    endpoints: [{ id: `${spec.slug.toLowerCase()}-audit`, tier: 'secondary', url }],
    settings: defaultTransportSettings,
    clock,
    fetch,
    log,
  });
}
