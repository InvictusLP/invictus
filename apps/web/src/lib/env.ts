import { DEFAULT_PRIVY_APP_ID } from './client-config.ts';

// The public values the browser may see, read once. Nothing here is a secret.

/** True in `next dev` only. A page of sample content, such as the design kit, exists only then. */
export const isDevelopment = process.env.NODE_ENV === 'development';

/** Preview sessions are available only while the mock transport is enabled. */
export const demoAvailable = process.env.NEXT_PUBLIC_MOCK_MODE !== 'false';

/**
 * The Privy app the sign-in opens (`NEXT_PUBLIC_PRIVY_APP_ID`, public by design), or null when it is not set: the
 * the original public application identifier remains the default.
 */
export const privyAppId = process.env.NEXT_PUBLIC_PRIVY_APP_ID?.trim() || DEFAULT_PRIVY_APP_ID || null;

/**
 * The Cloudflare Turnstile site key of the sign-in form (`NEXT_PUBLIC_TURNSTILE_SITE_KEY`, public by design), or null
 * when it is not set: then a sign-in against the real API is refused, never skipped.
 */
export const turnstileSiteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() || null;

/**
 * Where the footer leads. Each is set in the environment of a deployment (`.env.example`), so a new address needs a
 * redeploy and no change here; unset, the default stands.
 */
export const links = {
  docs: process.env.NEXT_PUBLIC_DOCS_URL?.trim() || 'https://docs.lpinvictus.com',
  discord: process.env.NEXT_PUBLIC_DISCORD_URL?.trim() || 'https://discord.gg/invictuslp',
  x: process.env.NEXT_PUBLIC_X_URL?.trim() || 'https://x.com/invictuslp',
};

/**
 * The site's own https origin (`NEXT_PUBLIC_SITE_ORIGIN`), for the absolute address of the link preview image, or
 * null when it is not set or not https: then the preview names its image by path only.
 */
export const siteOrigin = (() => {
  try {
    const url = new URL(process.env.NEXT_PUBLIC_SITE_ORIGIN?.trim() ?? '');
    return url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
})();

/**
 * The bot's username (`NEXT_PUBLIC_TELEGRAM_BOT`, public by design), or null when it is not set or not a bot's name:
 * then the account shows no way to link Telegram, never a link to a name nobody checked.
 */
export const telegramBot = (() => {
  const name = process.env.NEXT_PUBLIC_TELEGRAM_BOT?.trim().replace(/^@/, '') ?? '';
  return /^[A-Za-z]\w{2,29}[Bb]ot$/.test(name) ? name : null;
})();
