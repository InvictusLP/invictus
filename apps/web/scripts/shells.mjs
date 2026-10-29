// The edge's half of the static shells (owner, 2026-10-28; invictus-research 2026-10-rendering-security): which shell
// answers which path, and the headers of each page, with a CSP that allows only the inline scripts of that page by
// their hashes. Next writes those scripts, so their hashes are known only after the build. Pure.
import { createHash } from 'node:crypto';

/** Paths served by one shell each: anything under the prefix gets the shell's page and RSC files. */
export const SHELLS = [
  { prefix: '/pool/', shell: '/pool/' },
  { prefix: '/token/', shell: '/token/' },
];

/**
 * The file of `out/` that answers a path: the shell's own file for a path under a shell's prefix (its HTML for a page,
 * the same-named RSC file for a client navigation), or null when the path is served as it is.
 */
export const shellFileOf = (pathname) => {
  const shell = SHELLS.find(({ prefix }) => pathname.startsWith(prefix) && pathname !== prefix);
  if (!shell) return null;
  const last = pathname.slice(pathname.lastIndexOf('/') + 1);
  return last.endsWith('.txt') ? `${shell.shell}${last}` : `${shell.shell}index.html`;
};

const INLINE_SCRIPT = /<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;

/** The CSP source of every inline script of a page, `'sha256-…'`, in the order they appear, each once. */
export const inlineScriptHashes = (html) => {
  const hashes = new Set();
  for (const [, body] of html.matchAll(INLINE_SCRIPT))
    if (body.length > 0) hashes.add(`'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`);
  return [...hashes];
};

/** An https origin from the environment, or null: anything else is left out of the policy, never widened. */
const originOf = (value) => {
  try {
    const url = new URL(String(value ?? '').trim());
    return url.protocol === 'https:' && url.pathname === '/' && !url.search ? url.origin : null;
  } catch {
    return null;
  }
};

// Privy's sign-in and embedded wallets, and Turnstile, as Privy's and Cloudflare's CSP guides list them.
const PRIVY_FRAMES = ['https://auth.privy.io', 'https://verify.walletconnect.com', 'https://verify.walletconnect.org'];
const PRIVY_CONNECT = ['https://auth.privy.io', 'wss://relay.walletconnect.com', 'wss://relay.walletconnect.org'];
const TURNSTILE = 'https://challenges.cloudflare.com';

/**
 * The CSP of one page. Scripts: this origin and the page's own inline scripts by hash, never `'unsafe-inline'` or
 * `'unsafe-eval'`. Images: this origin and the logo CDN only. Data: this origin and the API's. No page may be framed.
 */
export const cspOf = (hashes, env = {}) => {
  const api = originOf(env.NEXT_PUBLIC_API_ORIGIN);
  const logos = originOf(env.NEXT_PUBLIC_LOGO_ORIGIN);
  const policy = {
    'default-src': ["'self'"],
    'script-src': ["'self'", ...hashes, TURNSTILE],
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': ["'self'", 'data:', 'blob:', ...(logos ? [logos] : [])],
    'font-src': ["'self'"],
    'connect-src': ["'self'", ...(api ? [api] : []), ...PRIVY_CONNECT],
    'frame-src': [...PRIVY_FRAMES, TURNSTILE],
    'worker-src': ["'self'", 'blob:'],
    'manifest-src': ["'self'"],
    'media-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'none'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  };
  return [
    ...Object.entries(policy).map(([name, sources]) => `${name} ${sources.join(' ')}`),
    'upgrade-insecure-requests',
  ].join('; ');
};

/** Every header a page is served with: its CSP and the rest of the security headers. */
export const headersOf = (hashes, env = {}) => ({
  'content-security-policy': cspOf(hashes, env),
  'strict-transport-security': 'max-age=63072000; includeSubDomains; preload',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
  // Privy's sign-in opens popups that must reach back to this page.
  'cross-origin-opener-policy': 'same-origin-allow-popups',
  'x-frame-options': 'DENY',
});
