import { MOCK_SEED, type MockConfiguration } from './config.ts';
import { generatePools } from './data/pools.ts';
import { dayNumber, generateLedger } from './data/portfolio.ts';
import { announcements } from './handlers/announcements.ts';
import { createHandles } from './handlers/handles.ts';
import { networkStatus } from './handlers/network.ts';
import { listOperations, readOperation, submitOperation } from './handlers/operations.ts';
import { isPoolRoute, poolRequest } from './handlers/pool.ts';
import { listFacets, listPools, type MockResponse, SCENARIOS, type Scenario } from './handlers/pools.ts';
import {
  portfolioCalendar,
  portfolioHistory,
  portfolioPerformance,
  portfolioSummary,
  positionReplay,
  walletList,
} from './handlers/portfolio.ts';
import { positionList } from './handlers/positions.ts';
import { claimPage, leaderboardPage, referredPage, rewards } from './handlers/rewards.ts';
import { searchPools } from './handlers/search.ts';
import { tokenList } from './handlers/tokens.ts';

/** Same seeded generators as the original API; clock and scenario are explicit for backend reproduction. */
export function createMockRuntime(configuration: MockConfiguration = { scenario: 'healthy' }) {
  const epoch = configuration.epoch ?? Math.floor(Date.now() / 1000);
  const start = Date.now();
  const scenario: Scenario = SCENARIOS.find((item) => item === configuration.scenario) ?? 'healthy';
  const market = generatePools(MOCK_SEED, epoch);
  let ledger: ReturnType<typeof generateLedger> | undefined;
  const positions = () => (ledger ??= generateLedger(MOCK_SEED, market, dayNumber(epoch)));
  const now = () => (configuration.frozen ? epoch : epoch + (Date.now() - start) / 1000);
  const handles = createHandles(scenario);
  const manifest = () => ({
    seed: MOCK_SEED,
    epoch,
    now: now(),
    scenario,
    frozen: configuration.frozen ?? false,
    poolCount: market.length,
    source: 'preview',
  });
  function request(
    path: string,
    init: { method?: string; body?: unknown; idempotencyKey?: string } = {},
    at = now(),
  ): MockResponse {
    const url = new URL(path, 'https://mock.invictus.invalid');
    const method = init.method ?? 'GET';
    const seconds = Math.floor(at);
    if (url.pathname === '/__mock/manifest') return { status: 200, body: manifest() };
    if (url.pathname === '/v1/operations' && method === 'POST')
      return submitOperation(init.body, init.idempotencyKey, scenario, at);
    if (url.pathname === '/v1/operations' && method === 'GET')
      return listOperations(market, positions, url.searchParams, scenario, at);
    if (url.pathname === '/v1/me/profile/username' && method === 'POST')
      return handles.claimUsername(init.body, init.idempotencyKey, at);
    if (url.pathname === '/v1/me/rewards/code' && method === 'POST')
      return handles.claimCode(init.body, init.idempotencyKey, at);
    const operation = /^\/v1\/operations\/([\w-]{1,64})$/.exec(url.pathname);
    if (operation?.[1] && method === 'GET') return readOperation(operation[1], scenario, at);
    if (method !== 'GET')
      return { status: 405, body: { error: { code: 'method_not_allowed', message: 'The method is not supported.' } } };
    if (isPoolRoute(url.pathname)) return poolRequest(market, scenario, url.pathname, url.searchParams, seconds, epoch);
    const routes: Record<string, () => MockResponse> = {
      '/v1/pools': () => listPools(market, scenario, url.searchParams, Math.floor(at / 2) * 2),
      '/v1/pools/facets': () => listFacets(market, scenario, url.searchParams, Math.floor(at / 2) * 2),
      '/v1/search': () => searchPools(market, scenario, url.searchParams, Math.floor(at / 2) * 2),
      '/v1/tokens': () => tokenList(market, scenario, url.searchParams, seconds),
      '/v1/network': () => networkStatus(scenario, seconds),
      '/v1/announcements': () => announcements(scenario, seconds),
      '/v1/me/positions': () => positionList(positions(), scenario, seconds),
      '/v1/me/wallets': () => walletList(scenario, seconds),
      '/v1/me/rewards': () => rewards(scenario, seconds, handles.code(seconds)),
      '/v1/me/profile': () => handles.profile(seconds),
      '/v1/me/handles/check': () => handles.check(url.searchParams),
      '/v1/me/rewards/referred': () => referredPage(scenario, url.searchParams, seconds),
      '/v1/me/rewards/claims': () => claimPage(scenario, url.searchParams, seconds),
      '/v1/me/rewards/leaderboard': () => leaderboardPage(scenario, url.searchParams, seconds),
      '/v1/me/portfolio/summary': () => portfolioSummary(positions(), scenario, url.searchParams, seconds),
      '/v1/me/portfolio/performance': () => portfolioPerformance(positions(), scenario, url.searchParams, seconds),
      '/v1/me/portfolio/history': () => portfolioHistory(positions(), scenario, url.searchParams, seconds),
      '/v1/me/portfolio/calendar': () => portfolioCalendar(positions(), scenario, url.searchParams, seconds),
    };
    const replay = /^\/v1\/me\/positions\/([\w-]{1,64})\/replay$/.exec(url.pathname);
    if (replay?.[1]) return positionReplay(positions(), scenario, replay[1], seconds);
    return (
      routes[url.pathname]?.() ?? {
        status: 404,
        body: { error: { code: 'not_found', message: 'No mock contract matches this endpoint.' } },
      }
    );
  }
  return { request, manifest, market, scenario, epoch, now };
}
