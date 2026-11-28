import { problemSchema, telegramLinkCodeSchema } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { BUILD_EPOCH } from './config.ts';
import { createMockRuntime } from './runtime.ts';

const start = (scenario = 'healthy') => createMockRuntime({ scenario, epoch: BUILD_EPOCH, frozen: true });
const make = (runtime: ReturnType<typeof start>) =>
  runtime.request('/v1/me/telegram/link-code', { method: 'POST', body: {}, idempotencyKey: 'k' });

describe('the mock Telegram link code', () => {
  it('answers 201 with a code in the contract shape, valid for ten minutes', () => {
    const answer = make(start());
    expect(answer.status).toBe(201);
    const code = telegramLinkCodeSchema.parse(answer.body);
    expect(code.expiresAt).toBe(Math.floor(BUILD_EPOCH) + 600);
  });

  it('makes a different code each time, as a new code ends the one before', () => {
    const runtime = start();
    const codes = [make(runtime), make(runtime), make(runtime)].map(
      (answer) => telegramLinkCodeSchema.parse(answer.body).code,
    );
    expect(new Set(codes).size).toBe(3);
  });

  it.each([
    ['error-500', 500],
    ['error-429', 429],
  ])('answers a problem in the %s scenario', (scenario, status) => {
    const answer = make(start(scenario));
    expect([answer.status, problemSchema.safeParse(answer.body).success]).toEqual([status, true]);
  });
});
