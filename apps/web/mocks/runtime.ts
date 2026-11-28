import { chainSlug } from '@invictus/contracts';
import { MOCK_SEED, type MockConfiguration } from './config.ts';
import { generatePools } from './data/pools.ts';
import { dayNumber, generateLedger } from './data/portfolio.ts';
import { createAlerts } from './handlers/alerts.ts';
import { announcements } from './handlers/announcements.ts';
import { createHandles } from './handlers/handles.ts';
import { createInbox } from './handlers/inbox.ts';
import { networkStatus } from './handlers/network.ts';
import {
  abandonOperation,
  confirmOperation,
  listOperations,
  readOperation,
  submitOperation,
  submitTransaction,
} from './handlers/operations.ts';
import { isPoolRoute, poolRequest } from './handlers/pool.ts';
import { error, listFacets, listPools, type MockResponse, SCENARIOS, type Scenario } from './handlers/pools.ts';
import {
  portfolioCalendar,
  portfolioHistory,
  portfolioPerformance,
  portfolioSummary,
  positionReplay,
} from './handlers/portfolio.ts';
import { positionList } from './handlers/positions.ts';
import { exchangeRates } from './handlers/rates.ts';
import { claimPage, createClaims, leaderboardPage, referredPage, rewards } from './handlers/rewards.ts';
import { searchPools } from './handlers/search.ts';
import { createSessions } from './handlers/sessions.ts';
import { createSettings } from './handlers/settings.ts';
import { finishStepUp, startStepUp } from './handlers/step-up.ts';
import { createTelegram } from './handlers/telegram.ts';
import { tokenList, tokenLookup } from './handlers/tokens.ts';
import { createWallets } from './handlers/wallets.ts';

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
  const wallets = createWallets(scenario);
  const sessions = createSessions(scenario, Math.floor(epoch));
  const telegram = createTelegram(scenario);
  const alerts = createAlerts(scenario, Math.floor(epoch));
  const settings = createSettings(scenario);
  const inbox = createInbox(scenario, Math.floor(epoch));
  const claims = createClaims(scenario);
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
      return submitOperation(market, positions, init.body, init.idempotencyKey, scenario, at);
    if (url.pathname === '/v1/operations' && method === 'GET')
      return listOperations(market, positions, url.searchParams, scenario, at);
    if (url.pathname === '/v1/me/profile/username' && method === 'POST')
      return handles.claimUsername(init.body, init.idempotencyKey, at);
    if (url.pathname === '/v1/me/rewards/code' && method === 'POST')
      return handles.claimCode(init.body, init.idempotencyKey, at);
    if (url.pathname === '/v1/me/step-up' && method === 'POST') return startStepUp(init.body, Math.floor(at));
    const stepUp = /^\/v1\/me\/step-up\/([\w-]{1,64})$/.exec(url.pathname);
    if (stepUp?.[1] && method === 'POST') return finishStepUp(stepUp[1], init.body, Math.floor(at));
    if (url.pathname === '/v1/me/settings' && method === 'PATCH') return settings.change(init.body, seconds);
    if (url.pathname === '/v1/me/telegram/link-code' && method === 'POST') return telegram.createCode(seconds);
    if (url.pathname === '/v1/me/alerts' && method === 'POST') return alerts.create(init.body);
    const rule = /^\/v1\/me\/alerts\/([\w-]{1,64})$/.exec(url.pathname);
    if (rule?.[1] && method === 'PATCH') return alerts.change(rule[1], init.body);
    if (rule?.[1] && method === 'DELETE') return alerts.remove(rule[1]);
    if (url.pathname === '/v1/me/inbox' && method === 'PATCH') return inbox.markRead(init.body);
    if (url.pathname === '/v1/me/sessions' && method === 'DELETE') return sessions.endOthers();
    const session = /^\/v1\/me\/sessions\/([\w-]{8,64})$/.exec(url.pathname);
    if (session?.[1] && method === 'DELETE') return sessions.revoke(session[1]);
    if (url.pathname === '/v1/me/wallets' && method === 'POST') return wallets.create(init.body, init.idempotencyKey);
    if (url.pathname === '/v1/me/rewards/claims' && method === 'POST')
      return claims.create(init.body, init.idempotencyKey, at);
    const approvals = /^\/v1\/me\/wallets\/((?:evm|solana)(?::|%3[Aa])[A-Za-z0-9]{1,57})\/approvals$/.exec(
      url.pathname,
    );
    if (approvals?.[1] && method === 'GET')
      return wallets.approvals(decodeURIComponent(approvals[1]), url.searchParams, seconds);
    const wallet = /^\/v1\/me\/wallets\/((?:evm|solana)(?::|%3[Aa])[A-Za-z0-9]{1,57})$/.exec(url.pathname);
    if (wallet?.[1] && method === 'PATCH') return wallets.rename(decodeURIComponent(wallet[1]), init.body);
    if (wallet?.[1] && method === 'DELETE') return wallets.remove(decodeURIComponent(wallet[1]));
    const operation = /^\/v1\/operations\/([\w-]{1,64})$/.exec(url.pathname);
    if (operation?.[1] && method === 'GET') return readOperation(operation[1], scenario, at);
    if (operation?.[1] && method === 'DELETE') return abandonOperation(operation[1]);
    const confirm = /^\/v1\/operations\/([\w-]{1,64})\/confirm$/.exec(url.pathname);
    if (confirm?.[1] && method === 'POST') return confirmOperation(confirm[1], init.body, at);
    const signed = /^\/v1\/operations\/([\w-]{1,64})\/transactions\/(\d{1,2})$/.exec(url.pathname);
    if (signed?.[1] && signed[2] && method === 'POST')
      return submitTransaction(signed[1], Number(signed[2]), init.body, scenario, at);
    if (method !== 'GET') return error(405, 'method_not_allowed', 'The method is not supported.');
    const token = /^\/v1\/tokens\/([^/]{1,64})\/([^/]{1,64})$/.exec(url.pathname);
    if (token?.[1] && token[2]) {
      let chain: unknown;
      let address: string;
      try {
        chain = decodeURIComponent(token[1]);
        address = decodeURIComponent(token[2]);
      } catch {
        return error(400, 'bad_request', 'The token chain or address has invalid path encoding.');
      }
      const slug = chainSlug.safeParse(chain);
      if (!slug.success) return error(400, 'bad_request', 'The token chain is not a chain slug.');
      return tokenLookup(market, scenario, slug.data, address, seconds);
    }
    if (isPoolRoute(url.pathname)) return poolRequest(market, scenario, url.pathname, url.searchParams, seconds, epoch);
    const routes: Record<string, () => MockResponse> = {
      '/v1/pools': () => listPools(market, scenario, url.searchParams, Math.floor(at / 2) * 2),
      '/v1/pools/facets': () => listFacets(market, scenario, url.searchParams, Math.floor(at / 2) * 2),
      '/v1/search': () => searchPools(market, scenario, url.searchParams, Math.floor(at / 2) * 2),
      '/v1/tokens': () => tokenList(market, scenario, url.searchParams, seconds),
      '/v1/network': () => networkStatus(scenario, seconds),
      '/v1/announcements': () => announcements(scenario, seconds),
      '/v1/rates': () => exchangeRates(scenario, seconds),
      '/v1/me/positions': () => positionList(positions(), scenario, seconds),
      '/v1/me/wallets': () => wallets.list(seconds),
      '/v1/me/sessions': () => sessions.list(seconds),
      '/v1/me/alerts': () => alerts.list(url.searchParams, seconds),
      '/v1/me/inbox': () => inbox.list(seconds),
      '/v1/me/settings': () => settings.read(seconds),
      '/v1/me/rewards': () => rewards(scenario, seconds, handles.code(seconds), claims.claimed()),
      '/v1/me/profile': () => handles.profile(seconds),
      '/v1/me/handles/check': () => handles.check(url.searchParams),
      '/v1/me/rewards/referred': () => referredPage(scenario, url.searchParams, seconds),
      '/v1/me/rewards/claims': () => claimPage(scenario, url.searchParams, seconds, claims.made()),
      '/v1/me/rewards/leaderboard': () => leaderboardPage(scenario, url.searchParams, seconds),
      '/v1/me/portfolio/summary': () =>
        portfolioSummary(positions(), scenario, url.searchParams, seconds, wallets.all()),
      '/v1/me/portfolio/performance': () => portfolioPerformance(positions(), scenario, url.searchParams, seconds),
      '/v1/me/portfolio/history': () => portfolioHistory(positions(), scenario, url.searchParams, seconds),
      '/v1/me/portfolio/calendar': () => portfolioCalendar(positions(), scenario, url.searchParams, seconds),
    };
    const replay = /^\/v1\/me\/positions\/([\w-]{1,64})\/replay$/.exec(url.pathname);
    if (replay?.[1]) return positionReplay(positions(), scenario, replay[1], seconds);
    return routes[url.pathname]?.() ?? error(404, 'not_found', 'No mock contract matches this endpoint.');
  }
  return { request, manifest, market, scenario, epoch, now };
}
