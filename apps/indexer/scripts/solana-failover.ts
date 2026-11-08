// Measures what the account tail does when its primary endpoint dies: it follows the given accounts for a while through
// a transport of two endpoints, makes the primary fail for a window, and prints how long reads were missing, how many
// polls failed, which endpoint answered each phase and whether any read answered from an older slot than one before.
//
//   node scripts/solana-failover.ts --accounts <key>,<key>,… [--seconds 90] [--outage-at 20] [--outage-for 30]
//
// The endpoints are `SOLANA_PRIMARY_URL` and `SOLANA_SECONDARY_URL` (public ones by default, no key needed). Only the
// primary's calls are failed, by this script, as a refused connection; nothing is written anywhere. Exit code 0 when
// an outage poll completed, no poll failed and no read went back in slots, 1 otherwise, 2 on a usage error.
import { createTransport, defaultTransportSettings, type Fetch, getAccounts, solanaChain } from '@invictus/chains';
import { systemClock } from '@invictus/observability';
import { guardedFetch } from '@invictus/providers';
import { defaultSolanaSettings } from '../src/chains/solana/settings.ts';
import { createAccountTail } from '../src/chains/solana/tail.ts';

const PRIMARY = process.env.SOLANA_PRIMARY_URL ?? 'https://solana-rpc.publicnode.com';
const SECONDARY = process.env.SOLANA_SECONDARY_URL ?? 'https://api.mainnet-beta.solana.com';

const argument = (name: string): string | undefined => {
  const at = process.argv.indexOf(`--${name}`);
  if (at === -1) return undefined;
  const value = process.argv[at + 1];
  if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value`);
  return value;
};
const seconds = (name: string, fallback: number): number => {
  const value = argument(name) === undefined ? fallback : Number(argument(name));
  if (!Number.isFinite(value) || value < 0) throw new Error(`--${name} must be a number of seconds`);
  return value;
};

async function main(): Promise<number> {
  const accounts = (argument('accounts') ?? '').split(',').filter((key) => key !== '');
  if (accounts.length === 0) throw new Error('--accounts needs at least one key');
  const [total, outageAt, outageFor] = [seconds('seconds', 90), seconds('outage-at', 20), seconds('outage-for', 30)];

  if (total <= 0 || outageFor <= 0 || outageAt >= total) {
    throw new Error('--seconds and --outage-for must be positive, and --outage-at must be less than --seconds');
  }

  const start = Date.now();
  const outage = () => {
    const t = (Date.now() - start) / 1000;
    return t >= outageAt && t < outageAt + outageFor;
  };
  // The transport's own network dependency, as the indexer hands it over; only the primary's outage is injected here.
  const network: Fetch = async (url, init) => {
    const result = await guardedFetch(url, {
      method: init.method,
      headers: init.headers,
      body: init.body,
      contentTypes: ['application/json'],
      maxRedirects: 0,
      timeoutMs: defaultTransportSettings.timeoutMs,
      maxBytes: defaultTransportSettings.maxResponseBytes,
    });
    return {
      status: result.status,
      headers: new Headers(result.retryAfterS === undefined ? {} : { 'retry-after': String(result.retryAfterS) }),
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(result.body);
          controller.close();
        },
      }),
    };
  };
  const failingPrimary: Fetch = (url, init) =>
    url === PRIMARY && outage() ? Promise.reject(new TypeError('connection refused (injected)')) : network(url, init);
  const transport = createTransport({
    spec: solanaChain,
    endpoints: [
      { id: 'primary', tier: 'primary', url: PRIMARY },
      { id: 'secondary', tier: 'secondary', url: SECONDARY },
    ],
    settings: defaultTransportSettings,
    clock: systemClock,
    fetch: failingPrimary,
    log: { warn: () => undefined },
  });
  const read = (keys: readonly string[], minSlot: number | undefined) =>
    getAccounts(transport, 'live', keys, { commitment: 'confirmed', ...(minSlot !== undefined && { minSlot }) });
  const tail = createAccountTail({ read, settings: () => defaultSolanaSettings });
  tail.watch(accounts);

  type Phase = 'before' | 'outage' | 'after';
  const phaseOf = (t: number): Phase => (t < outageAt ? 'before' : t < outageAt + outageFor ? 'outage' : 'after');
  const stats = { before: { polls: 0, failed: 0 }, outage: { polls: 0, failed: 0 }, after: { polls: 0, failed: 0 } };
  const attemptsByEndpoint = (): Record<string, number> =>
    Object.fromEntries(Object.entries(transport.stats()).map(([id, s]) => [id, s.calls]));
  const attempts: Record<Phase, Record<string, number>> = { before: {}, outage: {}, after: {} };
  let lastGood = start;
  let maxGapMs = 0;
  let degraded = 0;
  let lastSlot = 0;
  let slotRegressions = 0;
  let previous = attemptsByEndpoint();
  const latency: Record<Phase, number[]> = { before: [], outage: [], after: [] };

  while (Date.now() - start < total * 1000) {
    const t = (Date.now() - start) / 1000;
    const phase = phaseOf(t);
    const began = Date.now();
    const polled = await tail.poll();
    latency[phase].push(Date.now() - began);
    stats[phase].polls++;
    if (polled.failure !== undefined) stats[phase].failed++;
    else {
      maxGapMs = Math.max(maxGapMs, Date.now() - lastGood);
      lastGood = Date.now();
    }
    if (polled.state === 'degraded') degraded++;
    if (polled.slot !== undefined) {
      if (polled.slot < lastSlot) slotRegressions++;
      lastSlot = Math.max(lastSlot, polled.slot);
    }
    const now = attemptsByEndpoint();
    for (const [id, calls] of Object.entries(now)) {
      attempts[phase][id] = (attempts[phase][id] ?? 0) + calls - (previous[id] ?? 0);
    }
    previous = now;
    await new Promise((resolve) => setTimeout(resolve, defaultSolanaSettings.pollMs));
  }

  maxGapMs = Math.max(maxGapMs, Date.now() - lastGood);

  const p = (xs: number[], q: number) =>
    [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * q))];
  const report = {
    accounts: accounts.length,
    seconds: total,
    outage: { at: outageAt, for: outageFor },
    phases: Object.fromEntries(
      Object.entries(stats).map(([phase, s]) => [phase, { ...s, failed: s.polls === 0 ? null : s.failed }]),
    ),
    maxGapBetweenGoodPollsMs: maxGapMs,
    degradedPolls: degraded,
    attemptsByEndpoint: attempts,
    pollLatencyMs: Object.fromEntries(
      (Object.keys(latency) as Phase[]).map((k) => [k, { p50: p(latency[k], 0.5), p95: p(latency[k], 0.95) }]),
    ),
    lastSlot,
    slotRegressions,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  const failed = stats.before.failed + stats.outage.failed + stats.after.failed;
  return stats.outage.polls > 0 && failed === 0 && slotRegressions === 0 ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  },
);
