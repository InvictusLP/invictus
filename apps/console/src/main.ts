import { EnvError, loadSettings, type SettingsRow } from '@invictus/config';
import {
  acceptInvitations,
  addAccessRule,
  addPasskey,
  addTokenEntry,
  advanceSignCount,
  changeRole,
  changeSetting,
  checkMismatches,
  countTelegramLinks,
  createAnnouncement,
  createBanner,
  createInvitation,
  type DB,
  decideSuspension,
  endBanner,
  endSession,
  findPasskey,
  invitationHolds,
  inviteMaintainer,
  latestChecks,
  listAccessRules,
  listAnnouncements,
  listBanners,
  listExplorers,
  listFlags,
  listHooks,
  listInvitations,
  listMaintainers,
  listPasskeyIds,
  listScreeningHits,
  listSettings,
  listStuckOperations,
  listSuspensions,
  listTokenEntries,
  listTraders,
  lookupSanction,
  openConsoleSession,
  readAudit,
  readChainHealth,
  readDeliveryBacklog,
  readMaintainer,
  readOutboxBacklog,
  readOverviewCounts,
  readRpcHealth,
  readSignups,
  readWebhookBacklog,
  recordAuditExport,
  recordMaintainerAudit,
  removeMaintainer,
  removeTokenEntry,
  reviewHook,
  revokeAccessRule,
  revokeInvitation,
  sanctionsSummary,
  seedFirstMaintainer,
  setAnnouncementPublished,
  setExplorer,
  setFlag,
  setTraderStatus,
  settingAt,
  settingHistory,
  stopAllFlags,
  touchSession,
  verifyAuditChain,
} from '@invictus/db';
import { createLogger } from '@invictus/observability';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { registerAccess } from './access.ts';
import { registerAnalytics } from './analytics.ts';
import { registerAnnouncements } from './announcements.ts';
import { registerAuditLog } from './audit-log.ts';
import { registerBanners } from './banners.ts';
import { registerConfiguration } from './configuration.ts';
import { registerDeliveries } from './deliveries.ts';
import { loadEnv } from './env.ts';
import { registerExplorers } from './explorers.ts';
import { registerFlags } from './flags.ts';
import { registerHealth } from './health.ts';
import { registerHooks } from './hooks.ts';
import { registerIntegrity } from './integrity.ts';
import { registerMaintainers } from './maintainers.ts';
import { registerOperations } from './operations.ts';
import { registerOverview } from './overview.ts';
import { registerQueues } from './queues.ts';
import { registerSanctions } from './sanctions.ts';
import { registerScreenings } from './screenings.ts';
import { buildServer } from './server.ts';
import {
  accessSchema,
  analyticsSchema,
  defaultAccess,
  defaultAnalytics,
  defaultDeliveries,
  defaultHealth,
  defaultOperations,
  deliveriesSchema,
  healthSchema,
  operationsSchema,
} from './settings.ts';
import { registerSignIn } from './sign-in.ts';
import { registerStepUp } from './step-up.ts';
import { registerSuspensions } from './suspensions.ts';
import { registerTokenLists } from './token-lists.ts';
import { registerTraders } from './traders.ts';

const SETTINGS_REFRESH_MS = 30_000;

try {
  const env = loadEnv();
  const log = createLogger({
    service: 'console',
    role: 'console',
    version: process.env.npm_package_version ?? '0',
    env: env.INVICTUS_ENV,
    secrets: [],
  });
  const pool = new pg.Pool({
    connectionString: env.DATABASE_URL,
    max: 4,
    statement_timeout: 2000,
    connectionTimeoutMillis: 2000,
    query_timeout: 3000,
  });
  pool.on('error', (error) => log.error({ err: error }, 'postgres pool error'));
  const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
  if (env.CONSOLE_FIRST_MAINTAINER && (await seedFirstMaintainer(db, env.CONSOLE_FIRST_MAINTAINER)))
    log.info('the first maintainer was listed');
  const settings = await loadSettings({
    schemas: {
      'console.access': accessSchema,
      'console.analytics': analyticsSchema,
      'console.health': healthSchema,
      'console.operations': operationsSchema,
      'console.deliveries': deliveriesSchema,
    },
    defaults: {
      'console.access': defaultAccess,
      'console.analytics': defaultAnalytics,
      'console.health': defaultHealth,
      'console.operations': defaultOperations,
      'console.deliveries': defaultDeliveries,
    },
    read: async () => (await pool.query<SettingsRow>('select key, value from system.settings')).rows,
    onInvalid: (key) => log.warn({ key }, 'setting missing or invalid, default used'),
    onError: (error) => log.error({ err: error }, 'settings refresh failed'),
    refreshMs: SETTINGS_REFRESH_MS,
  });
  const app = await buildServer({
    origin: env.CONSOLE_ORIGIN,
    settings: () => settings.current()['console.access'],
    now: () => new Date(),
    session: (key, limits) => touchSession(db, key, limits),
    endSession: (id, now) => endSession(db, id, now),
    ping: () =>
      pool.query('select 1').then(
        () => true,
        () => false,
      ),
    log,
    stepUp: (instance) =>
      registerStepUp(instance, {
        origin: env.CONSOLE_ORIGIN,
        now: () => new Date(),
        store: {
          findPasskey: (id) => findPasskey(db, id),
          advanceSignCount: (id, count) => advanceSignCount(db, id, count),
          listPasskeyIds: (maintainerId) => listPasskeyIds(db, maintainerId),
          audit: (entry) => recordMaintainerAudit(db, entry),
        },
      }),
    modules: (instance, gate) => {
      registerConfiguration(instance, gate, {
        store: {
          list: () => listSettings(db),
          history: (key, limit) => settingHistory(db, key, limit),
          at: (key, revision) => settingAt(db, key, revision),
          change: (actor, change) => changeSetting(db, actor, change),
        },
      });
      registerAuditLog(instance, gate, {
        now: () => new Date(),
        store: {
          read: (viewerId, filter) => readAudit(db, viewerId, filter),
          verify: (viewerId, last) => verifyAuditChain(db, viewerId, last),
          recordExport: (actor, count) => recordAuditExport(db, actor, count),
        },
      });
      registerFlags(instance, gate, {
        store: {
          list: () => listFlags(db),
          set: (actor, flag) => setFlag(db, actor, flag),
          stopAll: (actor) => stopAllFlags(db, actor),
        },
      });
      registerAccess(instance, gate, {
        now: () => new Date(),
        store: {
          invitations: (limit) => listInvitations(db, limit),
          invite: (actor, invitation) => createInvitation(db, actor, invitation),
          revokeInvitation: (actor, id, reason) => revokeInvitation(db, actor, id, reason),
          rules: (limit) => listAccessRules(db, limit),
          addRule: (actor, rule) => addAccessRule(db, actor, rule),
          revokeRule: (actor, id, reason) => revokeAccessRule(db, actor, id, reason),
        },
      });
      registerHealth(instance, {
        now: () => new Date(),
        settings: () => settings.current()['console.health'],
        store: {
          chains: () => readChainHealth(db),
          rpc: (now, windowHours) => readRpcHealth(db, now, windowHours),
        },
      });
      registerSuspensions(instance, gate, {
        store: {
          list: (query) => listSuspensions(db, query),
          decide: (actor, change) => decideSuspension(db, actor, change),
        },
      });
      registerTraders(instance, gate, {
        store: {
          list: (query) => listTraders(db, query),
          setStatus: (actor, change) => setTraderStatus(db, actor, change),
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
          create: (actor, draft) => createAnnouncement(db, actor, draft),
          setPublished: (actor, change) => setAnnouncementPublished(db, actor, change),
        },
      });
      registerBanners(instance, gate, {
        now: () => new Date(),
        store: {
          list: (now, limit) => listBanners(db, now, limit),
          create: (actor, banner) => createBanner(db, actor, banner),
          end: (actor, id, now) => endBanner(db, actor, id, now),
        },
      });
      registerOverview(instance, { now: () => new Date(), store: { counts: (now) => readOverviewCounts(db, now) } });
      registerHooks(instance, gate, {
        store: {
          list: (review, limit) => listHooks(db, review, limit),
          review: (actor, change) => reviewHook(db, actor, change),
        },
      });
      registerAnalytics(instance, {
        now: () => new Date(),
        settings: () => settings.current()['console.analytics'],
        store: { signups: (now, days) => readSignups(db, now, days) },
      });
      registerDeliveries(instance, {
        now: () => new Date(),
        settings: () => settings.current()['console.deliveries'],
        store: {
          backlog: (reasons, since) => readDeliveryBacklog(db, reasons, since),
          telegramLinks: () => countTelegramLinks(db),
        },
      });
      registerOperations(instance, {
        now: () => new Date(),
        settings: () => settings.current()['console.operations'],
        store: { stuck: (before, limit) => listStuckOperations(db, before, limit) },
      });
      registerScreenings(instance, { store: { hits: (query) => listScreeningHits(db, query) } });
      registerQueues(instance, {
        now: () => new Date(),
        store: { outbox: () => readOutboxBacklog(db), webhooks: () => readWebhookBacklog(db) },
      });
      registerIntegrity(instance, {
        store: { latest: () => latestChecks(db), mismatches: (id, limit) => checkMismatches(db, id, limit) },
      });
      registerExplorers(instance, gate, {
        store: { list: () => listExplorers(db), set: (actor, change) => setExplorer(db, actor, change) },
      });
      registerTokenLists(instance, gate, {
        store: {
          list: (list, limit) => listTokenEntries(db, list, limit),
          add: (actor, change) => addTokenEntry(db, actor, change),
          remove: (actor, change) => removeTokenEntry(db, actor, change),
        },
      });
      registerMaintainers(instance, gate, {
        now: () => new Date(),
        store: {
          list: () => listMaintainers(db),
          invite: (actor, invite) => inviteMaintainer(db, actor, invite),
          changeRole: (actor, id, role) => changeRole(db, actor, id, role),
          remove: (actor, id, now) => removeMaintainer(db, actor, id, now),
        },
      });
    },
    signIn: (instance) =>
      registerSignIn(instance, {
        origin: env.CONSOLE_ORIGIN,
        enrolmentCode: env.CONSOLE_ENROLMENT_CODE,
        settings: () => settings.current()['console.access'],
        now: () => new Date(),
        log,
        store: {
          invitation: (hash, id, now) => invitationHolds(db, hash, id, now),
          acceptInvitations: (id, now) => acceptInvitations(db, id, now),
          maintainer: (login) => readMaintainer(db, login),
          addPasskey: (key) => addPasskey(db, key),
          findPasskey: (id) => findPasskey(db, id),
          advanceSignCount: (id, count) => advanceSignCount(db, id, count),
          openSession: (session) => openConsoleSession(db, session),
        },
      }),
  });
  await app.listen({ host: env.CONSOLE_HOST, port: env.CONSOLE_PORT });
  const stop = async () => {
    settings.stop();
    await app.close();
    await pool.end();
    process.exit(0);
  };
  process.once('SIGTERM', () => void stop());
  process.once('SIGINT', () => void stop());
} catch (error) {
  // An environment error names variables, never their values.
  console.error(error instanceof EnvError ? error.message : 'console failed to start');
  process.exit(1);
}
