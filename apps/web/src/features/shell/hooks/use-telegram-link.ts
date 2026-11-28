import { telegramLinkCodeSchema } from '@invictus/contracts';
import { useMutation } from '@tanstack/react-query';
import { post } from '@/api';

/** Makes a one-time code for linking a Telegram chat (`POST /v1/me/telegram/link-code`); a new code ends the last. */
export const useTelegramLinkCode = () =>
  useMutation({
    mutationFn: () =>
      post('/v1/me/telegram/link-code', {}, telegramLinkCodeSchema, {
        idempotencyKey: `telegram-code-${crypto.randomUUID()}`,
      }),
  });
