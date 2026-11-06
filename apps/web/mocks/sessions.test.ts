import { problemSchema, sessionPageSchema } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { BUILD_EPOCH } from './config.ts';
import { createMockRuntime } from './runtime.ts';

const start = (scenario = 'healthy') => createMockRuntime({ scenario, epoch: BUILD_EPOCH, frozen: true });
const list = (runtime: ReturnType<typeof start>) => sessionPageSchema.parse(runtime.request('/v1/me/sessions').body);

describe('the mock sessions, as the API keeps them', () => {
  it('lists the devices with this one marked, the newest activity first', () => {
    const { sessions } = list(start());
    expect(sessions.filter((session) => session.current)).toHaveLength(1);
    expect(sessions.map((session) => session.lastSeenAt)).toEqual(
      [...sessions.map((session) => session.lastSeenAt)].sort((a, b) => b - a),
    );
  });

  it('ends another session, and refuses to end this one or one that is not there', () => {
    const runtime = start();
    const other = list(runtime).sessions.find((session) => !session.current);
    const current = list(runtime).sessions.find((session) => session.current);
    if (!other || !current) throw new Error('the mock has no sessions');
    expect(runtime.request(`/v1/me/sessions/${other.id}`, { method: 'DELETE' }).status).toBe(204);
    expect(list(runtime).sessions.some((session) => session.id === other.id)).toBe(false);
    const refused = runtime.request(`/v1/me/sessions/${current.id}`, { method: 'DELETE' });
    expect([refused.status, problemSchema.safeParse(refused.body).success]).toEqual([409, true]);
    expect(runtime.request('/v1/me/sessions/no-such-session', { method: 'DELETE' }).status).toBe(404);
  });

  it('ends every other session at once and keeps this one', () => {
    const runtime = start();
    expect(runtime.request('/v1/me/sessions', { method: 'DELETE' }).status).toBe(204);
    expect(list(runtime).sessions.map((session) => session.current)).toEqual([true]);
  });

  it('answers a failing scenario with its problem', () => {
    expect(start('error-500').request('/v1/me/sessions').status).toBe(500);
    expect(start('error-429').request('/v1/me/sessions').status).toBe(429);
  });
});
