import type { TelegramStatus } from '@invictus/contracts';

/** What the api answered to a status request: the caller's own counts, no such link, or no answer. */
export type StatusOutcome = TelegramStatus | 'unlinked' | 'unavailable';

export const HELP =
  'Commands: /status shows your unread alerts and active rules, /help shows this list. Alerts arrive here on their own once this chat is linked.';

const COMMAND = /^\/(status|help)(?:@\w+)?\s*$/i;

/** The command a message is, or null. Arguments are not accepted: a command with text after it is no command. */
export function commandOf(text: string): 'status' | 'help' | null {
  const name = COMMAND.exec(text)?.[1]?.toLowerCase();
  return name === 'status' || name === 'help' ? name : null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The reply to a status outcome. An unlinked chat gets the instruction passed in, and nothing about any account. */
export function statusReply(outcome: StatusOutcome, instruction: string): string {
  if (outcome === 'unlinked') return instruction;
  if (outcome === 'unavailable') return 'I could not read your status right now. Try again in a minute.';
  return `You have ${plural(outcome.unreadAlerts, 'unread alert', 'unread alerts')} and ${plural(outcome.activeRules, 'active rule', 'active rules')}.`;
}
