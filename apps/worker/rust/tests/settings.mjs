import { writeFileSync } from 'node:fs';
import { settingDefaults } from '../../src/settings.ts';

const keys = [
  'lease',
  'outbox',
  'candle_repair',
  'position_valuation',
  'alert_range',
  'alert_account',
  'alert_digest',
  'idempotency_purge',
].map((k) => 'worker.' + k);
writeFileSync(
  new URL('./fixtures/settings.json', import.meta.url),
  JSON.stringify(Object.fromEntries(keys.map((k) => [k, settingDefaults[k]])), null, 2) + '\n',
);
