// After `next build`: writes `out/.well-known/security.txt` (RFC 9116) from the build environment. A release build
// (`RELEASE_BUILD=true`) needs the contact (`SECURITY_CONTACT`) and the expiry (`SECURITY_EXPIRES`) and fails without them: no
// address is ever guessed. Other builds write the file only when both are set.
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { originOf } from '../src/lib/origins.mjs';
import { loadReleaseEnv } from './release-env.mjs';

const YEAR_MS = 366 * 24 * 60 * 60 * 1000;

/** The file's text; throws an Error naming the field that is missing or invalid. */
export function securityTxt({ contact, expires, siteOrigin }, now = new Date()) {
  const origin = originOf(siteOrigin);
  if (!origin?.startsWith('https://')) throw new Error('NEXT_PUBLIC_SITE_ORIGIN must be an https origin');
  const contacts = (contact ?? '').split(',').map((entry) => entry.trim());
  if (
    contacts.length === 0 ||
    !contacts.every((entry) => {
      if (/%(?![0-9a-fA-F]{2})/.test(entry)) return false;
      if (/^(mailto:[^\s@]+@[^\s@]+|tel:\+[\d-]+)$/.test(entry)) return true;
      if (!/^https:\/\/[^\s]+$/.test(entry)) return false;
      try {
        const url = new URL(entry);
        return url.protocol === 'https:' && url.hostname.length > 0;
      } catch {
        return false;
      }
    })
  )
    throw new Error('SECURITY_CONTACT must be mailto:, https: or tel: URIs, comma separated');
  const at = new Date(expires ?? '');
  // The text must be exactly what the date prints as: `2027-02-31T00:00:00Z` is not a day, whatever Date makes of it.
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(expires ?? '') ||
    at.toISOString() !== expires?.replace('Z', '.000Z')
  )
    throw new Error('SECURITY_EXPIRES must be a UTC time such as 2027-06-30T00:00:00Z');
  if (at <= now) throw new Error('SECURITY_EXPIRES is in the past');
  if (at.getTime() - now.getTime() > YEAR_MS) throw new Error('SECURITY_EXPIRES is more than a year away');
  return `${[
    ...contacts.map((entry) => `Contact: ${entry}`),
    `Expires: ${expires}`,
    `Preferred-Languages: en`,
    `Canonical: ${origin}/.well-known/security.txt`,
  ].join('\n')}\n`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadReleaseEnv();
  const production = process.env.RELEASE_BUILD === 'true';
  const given = Boolean(process.env.SECURITY_CONTACT && process.env.SECURITY_EXPIRES);
  if (!production && !given) {
    console.log('security.txt skipped: SECURITY_CONTACT and SECURITY_EXPIRES are not set.');
  } else {
    const text = securityTxt({
      contact: process.env.SECURITY_CONTACT,
      expires: process.env.SECURITY_EXPIRES,
      siteOrigin: process.env.NEXT_PUBLIC_SITE_ORIGIN,
    });
    await mkdir(join('out', '.well-known'), { recursive: true });
    await writeFile(join('out', '.well-known', 'security.txt'), text);
    console.log('security.txt written to out/.well-known/security.txt');
  }
}
