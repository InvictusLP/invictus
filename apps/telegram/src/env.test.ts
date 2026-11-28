import { describe, expect, it } from 'vitest';
import { loadEnv } from './env.ts';

const base = {
  INVICTUS_ENV: 'local',
  TELEGRAM_WEBHOOK_SECRET: 'w'.repeat(40),
  API_INTERNAL_URL: 'http://api:8081',
  SERVICE_TOKEN: 's'.repeat(40),
};

describe('bot token', () => {
  it('is absent when unset or an empty secret file, so the app only takes the webhook', () => {
    expect(loadEnv(base).TELEGRAM_BOT_TOKEN).toBeUndefined();
    expect(loadEnv({ ...base, TELEGRAM_BOT_TOKEN: '' }).TELEGRAM_BOT_TOKEN).toBeUndefined();
  });

  it('is kept when it has the shape of a bot token, and refused otherwise', () => {
    const token = `${'1'.repeat(9)}:${'x'.repeat(35)}`;
    expect(loadEnv({ ...base, TELEGRAM_BOT_TOKEN: token }).TELEGRAM_BOT_TOKEN).toBe(token);
    expect(() => loadEnv({ ...base, TELEGRAM_BOT_TOKEN: 'nope' })).toThrow();
  });
});
