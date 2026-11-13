import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

/** The two keys a linked Telegram chat is stored under: its user id as an HMAC, its chat id encrypted. */
export type TelegramKeys = {
  /** HMAC-SHA-256 of the Telegram user id, as the identity's `subject`: the id itself is not stored. */
  readonly subjectOf: (telegramUser: string) => string;
  /** AES-256-GCM of the chat id, bound to its identity's subject: a fresh 12-byte nonce, the ciphertext, the 16-byte tag. */
  readonly sealChat: (chatId: string, subject: string) => Buffer;
  /** The chat id `sealChat` sealed under this subject; undefined for bytes that do not open (another key, subject or a flipped bit). */
  readonly openChat: (sealed: Buffer, subject: string) => string | undefined;
};

/** The keys from the environment, or none while either is unset, which refuses linking a chat. */
export const telegramKeysOf = (env: {
  readonly TELEGRAM_SUBJECT_KEY?: string | undefined;
  readonly TELEGRAM_CHAT_KEY?: string | undefined;
}): TelegramKeys | undefined => {
  if (!env.TELEGRAM_SUBJECT_KEY || !env.TELEGRAM_CHAT_KEY) return undefined;
  const subjectKey = Buffer.from(env.TELEGRAM_SUBJECT_KEY, 'hex');
  const chatKey = Buffer.from(env.TELEGRAM_CHAT_KEY, 'hex');
  return {
    subjectOf: (telegramUser) => createHmac('sha256', subjectKey).update(`telegram:${telegramUser}`).digest('hex'),
    sealChat: (chatId, subject) => {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', chatKey, nonce);
      cipher.setAAD(Buffer.from(subject));
      const sealed = Buffer.concat([cipher.update(chatId, 'utf8'), cipher.final()]);
      return Buffer.concat([nonce, sealed, cipher.getAuthTag()]);
    },
    openChat: (sealed, subject) => {
      if (sealed.length < 12 + 16) return undefined;
      try {
        const decipher = createDecipheriv('aes-256-gcm', chatKey, sealed.subarray(0, 12));
        decipher.setAAD(Buffer.from(subject));
        decipher.setAuthTag(sealed.subarray(sealed.length - 16));
        return Buffer.concat([decipher.update(sealed.subarray(12, sealed.length - 16)), decipher.final()]).toString(
          'utf8',
        );
      } catch {
        return undefined;
      }
    },
  };
};
