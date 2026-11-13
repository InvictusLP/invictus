import type { AlertRule } from '@invictus/contracts';

/** What each kind of rule says, in the words of the screen. */
export const KIND_LABEL: Record<AlertRule['kind'], string> = {
  'out-of-range': 'Position out of range',
  'back-in-range': 'Position back in range',
  'near-edge': 'Position near its edge',
  'fees-ready': 'Fees ready to collect',
  'value-moved': 'Position value moved',
  'closed-elsewhere': 'Position closed elsewhere',
  'price-level': 'Price level',
  'price-move': 'Price move',
  'pool-metric': 'Pool figure',
  'new-pool': 'New pool',
  'token-change': 'Token changed',
  transaction: 'Transaction',
  'funds-moved': 'Funds moved',
  'new-login': 'New sign-in',
  'key-export': 'Key export',
  'source-stale': 'Data source stale',
};

/** The kinds an account switches on from here: they are about the account itself and take no condition. */
export const ACCOUNT_KINDS = ['new-login', 'key-export', 'transaction'] as const satisfies readonly AlertRule['kind'][];

const WINDOW: Record<number, string> = { 300: '5 minutes', 3600: 'an hour', 86400: 'a day' };
const METRIC: Record<string, string> = { 'fee-apr': 'fee APR', tvl: 'TVL', volume: 'volume', liquidity: 'liquidity' };

/** The condition as a phrase, or null when the kind takes none. */
export function conditionText(condition: AlertRule['condition']): string | null {
  const parts: string[] = [];
  if (condition.metric) parts.push(METRIC[condition.metric] ?? condition.metric);
  if (condition.direction) parts.push(condition.direction === 'either' ? 'either way' : condition.direction);
  if (condition.levelUsd) parts.push(`$${condition.levelUsd}`);
  if (condition.thresholdPercent) parts.push(`${condition.thresholdPercent}%`);
  if (condition.windowSeconds) parts.push(`in ${WINDOW[condition.windowSeconds] ?? `${condition.windowSeconds} s`}`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** What the rule is about, as the text of the subject, or the account. */
export const subjectText = (subject: AlertRule['subject']): string =>
  subject ? `${subject.type} ${subject.id}` : 'Your account';

/** Where its notifications go. */
export const channelsText = (delivery: AlertRule['delivery']): string =>
  delivery.channels.map((channel) => (channel === 'inbox' ? 'Inbox' : 'Telegram')).join(' and ');
