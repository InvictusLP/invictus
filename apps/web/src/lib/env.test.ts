import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllEnvs());

const botFor = async (value: string | undefined) => {
  vi.resetModules();
  vi.stubEnv('NEXT_PUBLIC_TELEGRAM_BOT', value);
  return (await import('./env.ts')).telegramBot;
};

describe('telegramBot', () => {
  it.each([
    ['InvictusBot', 'InvictusBot'],
    ['@InvictusBot ', 'InvictusBot'],
    ['invictus_alerts_bot', 'invictus_alerts_bot'],
  ])('reads %j', async (value, bot) => expect(await botFor(value)).toBe(bot));

  it.each([undefined, '', 'Invictus', 'bot', 'a/b_bot', 'https://t.me/InvictusBot', '1Invictus_bot'])(
    'is null for %j',
    async (value) => expect(await botFor(value)).toBeNull(),
  );
});
