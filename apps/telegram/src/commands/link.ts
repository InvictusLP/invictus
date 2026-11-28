import type { TelegramLinkCode } from '@invictus/contracts';
import { commandOf, HELP, type StatusOutcome, statusReply } from './status.ts';

export const LINK_INSTRUCTION =
  'To link this chat, open Account in INVICTUS, choose Link Telegram and send me the code it shows as /start <code>.';

/** What the api answered to a redemption: linked, or why not. */
export type LinkOutcome = 'linked' | 'invalid' | 'taken' | 'unavailable';

export type LinkApi = {
  /** `POST /v1/telegram/link` on the internal listener; 204 is linked, 404 invalid, 409 taken, anything else unavailable. */
  link: (
    request: { code: string; telegramUser: string; chatId: string },
    idempotencyKey: string,
  ) => Promise<LinkOutcome>;
  /** `GET /v1/telegram/status` for the Telegram user who asked: only that user's own counts. */
  status: (telegramUser: string) => Promise<StatusOutcome>;
};

const REPLIES: Record<LinkOutcome, string> = {
  linked: 'Linked. Alerts and updates for your account will arrive in this chat.',
  invalid: `That code is wrong, expired or used. ${LINK_INSTRUCTION}`,
  taken: 'This Telegram account is already linked to another INVICTUS account.',
  unavailable: 'I could not link this chat right now. Try again in a minute.',
};

/** Crockford base32 without I, L, O and U, as the contract names it; typed codes are read case-insensitively. */
const START = /^\/start(?:@\w+)?\s+([0-9a-z]{8})\s*$/i;

/** The code in a `/start <code>` message, upper-cased, or null. */
export function linkCodeOf(text: string): TelegramLinkCode['code'] | null {
  const match = START.exec(text);
  return match?.[1] ? match[1].toUpperCase() : null;
}

/**
 * The reply to a message. `/start <code>` redeems the code; `/status` and `/help` answer for the asking user only; every other message gets only the link instruction, so a
 * chat that is not linked learns nothing about accounts or commands.
 */
export async function replyTo(
  message: { telegramUser: string; chatId: string; text: string },
  key: string,
  api: LinkApi,
): Promise<string> {
  const command = commandOf(message.text);
  if (command === 'help') return HELP;
  if (command === 'status') {
    let outcome: StatusOutcome;
    try {
      outcome = await api.status(message.telegramUser);
    } catch {
      outcome = 'unavailable';
    }
    return statusReply(outcome, LINK_INSTRUCTION);
  }
  const code = linkCodeOf(message.text);
  if (!code) return LINK_INSTRUCTION;
  let outcome: LinkOutcome;
  try {
    outcome = await api.link({ code, telegramUser: message.telegramUser, chatId: message.chatId }, key);
  } catch {
    outcome = 'unavailable';
  }
  return REPLIES[outcome];
}
