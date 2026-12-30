import {
  checkMismatches,
  countTelegramLinks,
  type DB,
  latestChecks,
  listAccessRules,
  listAnnouncements,
  listBanners,
  listExplorers,
  listFlags,
  listHooks,
  listInvitations,
  listMaintainers,
  listScreeningHits,
  listSettings,
  listStuckOperations,
  listSuspensions,
  listTokenEntries,
  listTraders,
  lookupSanction,
  readAudit,
  readChainHealth,
  readDeliveryBacklog,
  readOutboxBacklog,
  readOverviewCounts,
  readRpcHealth,
  readSignups,
  readWebhookBacklog,
  sanctionsSummary,
  settingAt,
  settingHistory,
  touchSession,
  verifyAuditChain,
} from '@invictus/db';
import { Kysely, PostgresDialect } from 'kysely';
import type pg from 'pg';
import { registerAccess } from '../../src/access.ts';
import { registerAnalytics } from '../../src/analytics.ts';
import { registerAnnouncements } from '../../src/announcements.ts';
import { registerAuditLog } from '../../src/audit-log.ts';
import { registerBanners } from '../../src/banners.ts';
import { registerConfiguration } from '../../src/configuration.ts';
import { registerDeliveries } from '../../src/deliveries.ts';
import { registerExplorers } from '../../src/explorers.ts';
import { registerFlags } from '../../src/flags.ts';
import { registerHealth } from '../../src/health.ts';
import { registerHooks } from '../../src/hooks.ts';
import { registerIntegrity } from '../../src/integrity.ts';
import { registerMaintainers } from '../../src/maintainers.ts';
import { registerOperations } from '../../src/operations.ts';
import { registerOverview } from '../../src/overview.ts';
import { registerQueues } from '../../src/queues.ts';
import { registerSanctions } from '../../src/sanctions.ts';
import { registerScreenings } from '../../src/screenings.ts';
import { buildServer } from '../../src/server.ts';
import type { AccessSettings } from '../../src/settings.ts';
import { defaultAnalytics, defaultDeliveries, defaultHealth, defaultOperations } from '../../src/settings.ts';
import { registerSuspensions } from '../../src/suspensions.ts';
import { registerTokenLists } from '../../src/token-lists.ts';
import { registerTraders } from '../../src/traders.ts';

const closed = async (): Promise<never> => {
  throw new Error('No changes in read parity');
};
const silent = () => undefined;
const log = {
  info: silent,
  warn: silent,
  error: silent,
  debug: silent,
  trace: silent,
  fatal: silent,
  child: () => log,
  level: 'silent',
  silent,
} as never;
export const origin = 'https://console.example.test';
export const settings = {
  analytics: { ...defaultAnalytics, windowDays: 4 },
  health: { ...defaultHealth, staleAfterSeconds: 20 },
  operations: { ...defaultOperations, limit: 1 },
  deliveries: { ...defaultDeliveries, windowHours: 4 },
};
export function startTypeScript(pool: pg.Pool, access: AccessSettings, now: () => Date) {
  const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
  return buildServer({
    origin,
    log,
    settings: () => access,
    now,
    session: (key, limits) => touchSession(db, key, limits),
    endSession: closed,
    ping: async () => true,
    signIn: silent,
    stepUp: () => ({ require: () => closed }),
    modules: (instance, gate) => {
      registerConfiguration(instance, gate, {
        store: {
          list: () => listSettings(db),
          history: (key, limit) => settingHistory(db, key, limit),
          at: (key, revision) => settingAt(db, key, revision),
          change: closed,
        },
      });
      registerAuditLog(instance, gate, {
        now,
        store: {
          read: (viewerId, filter) => readAudit(db, viewerId, filter),
          verify: (viewerId, last) => verifyAuditChain(db, viewerId, last),
          recordExport: closed,
        },
      });
      registerFlags(instance, gate, {
        store: {
          list: () => listFlags(db),
          set: closed,
          stopAll: closed,
        },
      });
      registerAccess(instance, gate, {
        now,
        store: {
          invitations: (limit) => listInvitations(db, limit),
          invite: closed,
          revokeInvitation: closed,
          rules: (limit) => listAccessRules(db, limit),
          addRule: closed,
          revokeRule: closed,
        },
      });
      registerHealth(instance, {
        now,
        settings: () => settings.health,
        store: {
          chains: () => readChainHealth(db),
          rpc: (now, windowHours) => readRpcHealth(db, now, windowHours),
        },
      });
      registerSuspensions(instance, gate, {
        store: {
          list: (query) => listSuspensions(db, query),
          decide: closed,
        },
      });
      registerTraders(instance, gate, {
        store: {
          list: (query) => listTraders(db, query),
          setStatus: closed,
        },
      });
      registerSanctions(instance, {
        store: {
          lookup: (vm, address) => lookupSanction(db, vm, address),
          summary: () => sanctionsSummary(db),
        },
      });
      registerAnnouncements(instance, gate, {
        store: {
          list: (limit) => listAnnouncements(db, limit),
          create: closed,
          setPublished: closed,
        },
      });
      registerBanners(instance, gate, {
        now,
        store: {
          list: (now, limit) => listBanners(db, now, limit),
          create: closed,
          end: closed,
        },
      });
      registerOverview(instance, { now, store: { counts: (now) => readOverviewCounts(db, now) } });
      registerHooks(instance, gate, {
        store: {
          list: (review, limit) => listHooks(db, review, limit),
          review: closed,
        },
      });
      registerAnalytics(instance, {
        now,
        settings: () => settings.analytics,
        store: { signups: (now, days) => readSignups(db, now, days) },
      });
      registerDeliveries(instance, {
        now,
        settings: () => settings.deliveries,
        store: {
          backlog: (reasons, since) => readDeliveryBacklog(db, reasons, since),
          telegramLinks: () => countTelegramLinks(db),
        },
      });
      registerOperations(instance, {
        now,
        settings: () => settings.operations,
        store: { stuck: (before, limit) => listStuckOperations(db, before, limit) },
      });
      registerScreenings(instance, { store: { hits: (query) => listScreeningHits(db, query) } });
      registerQueues(instance, {
        now,
        store: { outbox: () => readOutboxBacklog(db), webhooks: () => readWebhookBacklog(db) },
      });
      registerIntegrity(instance, {
        store: { latest: () => latestChecks(db), mismatches: (id, limit) => checkMismatches(db, id, limit) },
      });
      registerExplorers(instance, gate, {
        store: { list: () => listExplorers(db), set: closed },
      });
      registerTokenLists(instance, gate, {
        store: {
          list: (list, limit) => listTokenEntries(db, list, limit),
          add: closed,
          remove: closed,
        },
      });
      registerMaintainers(instance, gate, {
        now,
        store: {
          list: () => listMaintainers(db),
          invite: closed,
          changeRole: closed,
          remove: closed,
        },
      });
    },
  });
}
