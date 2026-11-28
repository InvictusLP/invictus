// `GET` and `PATCH /v1/me/inbox`: the account's notifications. Read state lives in the mock's memory, so a notification
// marked read stays read in the next answer, and the unread count follows, as the API answers it.
import { type InboxPage, inboxPageSchema, inboxReadSchema, inboxUnreadSchema } from '@invictus/contracts';
import { error, type MockResponse, type Scenario } from './pools.ts';

type Stored = InboxPage['items'][number];

/** Two notifications, drawn from the clock so the list reads the same at a frozen epoch; none in the `empty` scenario. */
const seed = (now: number): Stored[] => [
  {
    id: 'inbox-range-0001',
    kind: 'out-of-range',
    title: 'ETH/USDC is out of range',
    subject: null,
    href: '/portfolio',
    at: now - 600,
    read: false,
  },
  {
    id: 'inbox-login-0002',
    kind: 'new-login',
    title: 'New sign-in from Safari on iPhone',
    subject: null,
    href: '/portfolio',
    at: now - 86_400,
    read: true,
  },
];

export function createInbox(scenario: Scenario, start: number) {
  let items: Stored[] | undefined;
  const all = () => (items ??= scenario === 'empty' ? [] : seed(start));
  const unread = () => all().filter((item) => !item.read).length;
  const unavailable = (): MockResponse | null => {
    if (scenario === 'error-500') return error(500, 'internal', 'The inbox could not be read.');
    if (scenario === 'error-429') return error(429, 'rate_limited', 'Too many requests.', 30);
    return null;
  };
  return {
    list(now: number): MockResponse {
      const failed = unavailable();
      if (failed) return failed;
      const page: InboxPage = {
        items: [...all()].sort((a, b) => b.at - a.at),
        unread: unread(),
        nextCursor: null,
        asOf: now,
      };
      return { status: 200, body: inboxPageSchema.parse(page) };
    },
    markRead(body: unknown): MockResponse {
      const failed = unavailable();
      if (failed) return failed;
      const read = inboxReadSchema.safeParse(body);
      if (!read.success) return error(400, 'bad_request', 'The body is not a notification selection.');
      const ids = 'all' in read.data ? null : new Set(read.data.ids);
      items = all().map((item) => (ids === null || ids.has(item.id) ? { ...item, read: true } : item));
      return { status: 200, body: inboxUnreadSchema.parse({ unread: unread() }) };
    },
  };
}
