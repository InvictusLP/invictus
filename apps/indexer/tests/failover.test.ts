import { afterEach, expect, it, vi } from 'vitest';

const fakes = vi.hoisted(() => ({
  poll: vi.fn(),
  stats: vi.fn(),
}));
vi.mock('@invictus/chains', () => ({
  createTransport: () => ({ stats: fakes.stats }),
  defaultTransportSettings: {},
  getAccounts: vi.fn(),
  solanaChain: {},
}));
vi.mock('@invictus/observability', () => ({ systemClock: {} }));
// The fake transport never fetches. Keep the providers module graph out of the timed CLI import.
vi.mock('@invictus/providers', () => ({ guardedFetch: vi.fn() }));
vi.mock('../src/chains/solana/settings.ts', () => ({ defaultSolanaSettings: { pollMs: 1000 } }));
vi.mock('../src/chains/solana/tail.ts', () => ({
  createAccountTail: () => ({ watch: vi.fn(), poll: fakes.poll }),
}));

afterEach(() => vi.restoreAllMocks());

async function run(args: string[], failures: boolean[] = []) {
  vi.resetModules();
  let now = 0;
  let polls = 0;
  let output = '';
  let error = '';
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, ms: number) => {
    now += ms;
    callback();
    return 0;
  }) as typeof setTimeout);
  vi.spyOn(process, 'argv', 'get').mockReturnValue(['node', 'script', '--accounts', 'key', ...args]);
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    output += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    error += String(chunk);
    return true;
  });
  fakes.poll.mockImplementation(async () => {
    now += 100;
    return { state: 'live', slot: 10, ...(failures[polls++] && { failure: new Error('unreachable') }) };
  });
  // Counts include refused primary attempts, even when the secondary answers the poll.
  fakes.stats.mockImplementation(() => ({ primary: { calls: polls }, secondary: { calls: polls } }));
  const exited = new Promise<number>((resolve) => {
    vi.spyOn(process, 'exit').mockImplementation(((code: number) => resolve(code)) as typeof process.exit);
  });
  await import('../scripts/solana-failover.ts');
  const code = await exited;
  return { code, report: output ? JSON.parse(output) : undefined, error };
}

it.each([
  ['--seconds', '0'],
  ['--outage-for', '0'],
  ['--seconds', '2', '--outage-at', '2'],
  ['--seconds', '2', '--outage-at', '3'],
])('rejects an impossible outage window: %j', async (...args) => {
  const result = await run(args);
  expect(result.code).toBe(2);
  expect(result.error).toContain('must');
});

it('fails when the polling cadence misses the outage, and marks absent measurements', async () => {
  const { code, report } = await run(['--seconds', '2', '--outage-at', '0.2', '--outage-for', '0.1']);
  expect(code).toBe(1);
  expect(report.phases.outage).toEqual({ polls: 0, failed: null });
  expect(report.phases.before).toEqual({ polls: 1, failed: 0 });
});

it('succeeds with a measured outage and labels endpoint counts as attempts', async () => {
  const { code, report } = await run(['--seconds', '2', '--outage-at', '0', '--outage-for', '2']);
  expect(code).toBe(0);
  expect(report.phases.outage).toEqual({ polls: 2, failed: 0 });
  expect(report.attemptsByEndpoint.outage).toEqual({ primary: 2, secondary: 2 });
  expect(report).not.toHaveProperty('callsServedByEndpoint');
});

it.each([
  [[false, true, true], 3200],
  [[true, true, true], 3300],
  [[true, false, false], 1200],
])('includes trailing failures and preserves gaps ending in success: %j', async (failures, gap) => {
  const { code, report } = await run(['--seconds', '3', '--outage-at', '0', '--outage-for', '3'], failures);
  expect(code).toBe(1);
  expect(report.maxGapBetweenGoodPollsMs).toBe(gap);
});
