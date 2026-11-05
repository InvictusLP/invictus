// `GET /v1/me/sessions`, `DELETE /v1/me/sessions` and `DELETE /v1/me/sessions/{id}`: the devices signed in to the
// account. They live in the mock's memory, so an ended session is gone from the next read, as the API would answer it.
import { type SessionPage, sessionPageSchema } from '@invictus/contracts';
import { error, type MockResponse, type Scenario } from './pools.ts';

type Stored = SessionPage['sessions'][number];

const DAY = 86_400;

/** This device and two others, drawn from the clock so the list reads the same at a frozen epoch. */
const seed = (now: number): Stored[] => [
  {
    id: 'sess-current-0001',
    device: 'Chrome on Linux',
    region: 'Jakarta, ID',
    createdAt: now - 2 * DAY,
    lastSeenAt: now,
    current: true,
  },
  {
    id: 'sess-phone-0002',
    device: 'Safari on iPhone',
    region: 'Bandung, ID',
    createdAt: now - 9 * DAY,
    lastSeenAt: now - 3600,
    current: false,
  },
  {
    id: 'sess-laptop-0003',
    device: 'Firefox on Windows',
    region: null,
    createdAt: now - 20 * DAY,
    lastSeenAt: now - 5 * DAY,
    current: false,
  },
];

export function createSessions(scenario: Scenario, start: number) {
  let sessions: Stored[] | undefined;
  const all = () => (sessions ??= scenario === 'empty' ? [] : seed(start));
  const unavailable = (): MockResponse | null => {
    if (scenario === 'error-500') return error(500, 'internal', 'The sessions could not be read.');
    if (scenario === 'error-429') return error(429, 'rate_limited', 'Too many requests.', 30);
    return null;
  };
  return {
    list(now: number): MockResponse {
      const failed = unavailable();
      if (failed) return failed;
      const page: SessionPage = {
        sessions: [...all()].sort((a, b) => b.lastSeenAt - a.lastSeenAt),
        nextCursor: null,
        asOf: now,
      };
      return { status: 200, body: sessionPageSchema.parse(page) };
    },
    /** Ends one session that is not this one; this one is ended by signing out. */
    revoke(id: string): MockResponse {
      const failed = unavailable();
      if (failed) return failed;
      const found = all().find((session) => session.id === id);
      if (!found) return error(404, 'not_found', 'No such session.');
      if (found.current) return error(409, 'current_session', 'This session ends by signing out.');
      sessions = all().filter((session) => session.id !== id);
      return { status: 204, body: null };
    },
    endOthers(): MockResponse {
      const failed = unavailable();
      if (failed) return failed;
      sessions = all().filter((session) => session.current);
      return { status: 204, body: null };
    },
  };
}
