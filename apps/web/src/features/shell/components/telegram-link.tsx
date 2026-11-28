'use client';

import type { TelegramLinkCode } from '@invictus/contracts';
import { ApiError } from '@/api';
import { Button } from '@/components/ui/button';
import { telegramBot } from '@/lib/env';
import { useTelegramLinkCode } from '../hooks/use-telegram-link';

/** What a refused code request tells the user: a chat already linked is the one case they can act on. */
export function linkProblem(error: unknown): string {
  return error instanceof ApiError && error.status === 409
    ? 'A Telegram chat is already linked to this account.'
    : 'The code could not be made. Try again in a minute.';
}

/** The deep link that opens the bot with the code already sent as `/start <code>`. */
export const botLink = (bot: string, code: TelegramLinkCode['code']) => `https://t.me/${bot}?start=${code}`;

/**
 * Links a Telegram chat for alerts: the account makes a one-time code and the user sends it to the bot. Nothing shows
 * without the bot's username in the build's configuration, so no button leads to a bot nobody named.
 */
export function TelegramLink({ bot = telegramBot }: { bot?: string | null }) {
  const code = useTelegramLinkCode();
  if (!bot) return null;
  const made = code.data;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="chip" size="sm" disabled={code.isPending} onClick={() => code.mutate()}>
          {made ? 'Make a new code' : 'Get a code'}
        </Button>
        {made ? (
          <a
            className="text-accent text-meta underline-offset-2 hover:underline"
            href={botLink(bot, made.code)}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open @{bot}
          </a>
        ) : null}
      </div>
      {made ? (
        <p className="text-fg-soft text-meta">
          Send <span className="num font-medium text-white">/start {made.code}</span> to @{bot} before{' '}
          {new Date(made.expiresAt * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. It works
          once.
        </p>
      ) : null}
      {code.isError ? (
        <p role="alert" className="text-fg-soft text-meta">
          {linkProblem(code.error)}
        </p>
      ) : null}
    </div>
  );
}
