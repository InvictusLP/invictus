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

/** The kinds a rule about a position or a pool can take, where that thing is shown. */
export const SUBJECT_KINDS = {
  position: ['out-of-range', 'back-in-range', 'near-edge', 'fees-ready', 'value-moved', 'closed-elsewhere'],
  pool: ['price-level', 'price-move', 'pool-metric'],
} as const satisfies Record<string, readonly AlertRule['kind'][]>;

/** What the user fills in for a kind; a kind not here takes no condition. */
export type Fields = {
  thresholdPercent?: true;
  levelUsd?: true;
  direction?: true;
  windowSeconds?: true;
  metric?: true;
};
export const FIELDS: Partial<Record<AlertRule['kind'], Fields>> = {
  'near-edge': { thresholdPercent: true },
  'value-moved': { thresholdPercent: true, windowSeconds: true },
  'price-level': { levelUsd: true, direction: true },
  'price-move': { thresholdPercent: true, windowSeconds: true },
  'pool-metric': { metric: true, thresholdPercent: true, windowSeconds: true },
};

export type Form = {
  thresholdPercent: string;
  levelUsd: string;
  direction: NonNullable<AlertRule['condition']['direction']>;
  windowSeconds: NonNullable<AlertRule['condition']['windowSeconds']>;
  metric: NonNullable<AlertRule['condition']['metric']>;
};
export const BLANK: Form = {
  thresholdPercent: '',
  levelUsd: '',
  direction: 'either',
  windowSeconds: 3600,
  metric: 'fee-apr',
};

/** A positive decimal as text, with no sign, exponent or separator: what the contract's `decimal` takes. */
const positive = (text: string): boolean => /^\d+(\.\d+)?$/.test(text) && /[1-9]/.test(text);

/**
 * The condition a kind takes from the form, or null when a field it needs is not a positive number. Only the fields
 * of the kind are sent, as the API refuses any other.
 */
export function conditionOf(kind: AlertRule['kind'], form: Form): AlertRule['condition'] | null {
  const needs = FIELDS[kind] ?? {};
  const condition: AlertRule['condition'] = {};
  if (needs.thresholdPercent) {
    if (!positive(form.thresholdPercent)) return null;
    condition.thresholdPercent = form.thresholdPercent;
  }
  if (needs.levelUsd) {
    if (!positive(form.levelUsd)) return null;
    condition.levelUsd = form.levelUsd;
  }
  if (needs.direction) condition.direction = form.direction;
  if (needs.windowSeconds) condition.windowSeconds = form.windowSeconds;
  if (needs.metric) condition.metric = form.metric;
  return condition;
}
