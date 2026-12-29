import { JOBS } from '@invictus/schemas/internal';
import { settingDefaults } from '../../src/settings.ts';
import { fixture } from './fixture.mjs';

const keys = [
  'lease',
  'outbox',
  'anti_entropy',
  'refresh',
  'provider_refresh',
  'provider_budget',
  'sanctions',
  'fx',
  'pool_fee',
  'pool_history',
  'wallet_backfill',
  'token_metadata',
  'warm_up',
  'attention_trim',
  'discover',
  'candle_repair',
  'position_valuation',
  'alert_range',
  'alert_account',
  'alert_digest',
  'idempotency_purge',
].map((k) => 'worker.' + k);
fixture(
  new URL('./fixtures/settings.json', import.meta.url),
  JSON.stringify(Object.fromEntries(keys.map((k) => [k, settingDefaults[k]])), null, 2) + '\n',
);

fixture(
  new URL('./fixtures/concurrency.json', import.meta.url),
  JSON.stringify(Object.fromEntries(Object.entries(JOBS).map(([kind, job]) => [kind, job.concurrency])), null, 2) +
    '\n',
);
