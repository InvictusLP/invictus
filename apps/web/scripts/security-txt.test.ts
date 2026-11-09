import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { securityTxt } from './security-txt.mjs';

const now = new Date('2026-11-09T00:00:00Z');
const valid = {
  contact: 'mailto:security@example.org',
  expires: '2027-06-30T00:00:00Z',
  siteOrigin: 'https://lpinvictus.com',
};

describe('security.txt', () => {
  it('writes the RFC 9116 fields', () => {
    expect(securityTxt(valid, now)).toBe(
      [
        'Contact: mailto:security@example.org',
        'Expires: 2027-06-30T00:00:00Z',
        'Preferred-Languages: en',
        'Canonical: https://lpinvictus.com/.well-known/security.txt',
        '',
      ].join('\n'),
    );
  });

  it('writes one Contact line for each of several contacts', () => {
    const text = securityTxt({ ...valid, contact: 'mailto:a@example.org, https://example.org/report' }, now);
    expect(text).toContain('Contact: mailto:a@example.org\nContact: https://example.org/report\n');
  });

  it('accepts valid percent escapes in contacts', () => {
    const contact = 'mailto:security%2Bteam@example.org, https://example.org/%2f?value=%AB#%25';
    expect(securityTxt({ ...valid, contact }, now)).toContain('Contact: https://example.org/%2f?value=%AB#%25\n');
  });

  it.each([
    ['no contact', { contact: undefined }],
    ['an empty contact', { contact: '' }],
    ['a bare address', { contact: 'security@example.org' }],
    ['an http contact', { contact: 'http://example.org' }],
    ['a malformed https contact', { contact: 'https://%' }],
    ['an incomplete percent escape in an https path', { contact: 'https://example.org/%' }],
    ['a short percent escape in an https query', { contact: 'https://example.org/?q=%2' }],
    ['a non-hex percent escape in an https fragment', { contact: 'https://example.org/#%2G' }],
    ['a malformed escape in a mailto contact', { contact: 'mailto:security%GG@example.org' }],
    ['a malformed escape in a later contact', { contact: 'mailto:a@example.org, https://example.org/%GG' }],
    ['no expiry', { expires: undefined }],
    ['an expiry that is not UTC', { expires: '2027-06-30' }],
    ['an expiry that is not a day', { expires: '2027-02-31T00:00:00Z' }],
    ['an expiry with fractions', { expires: '2027-06-30T00:00:00.5Z' }],
    ['an expiry in the past', { expires: '2026-01-01T00:00:00Z' }],
    ['an expiry over a year away', { expires: '2028-01-01T00:00:00Z' }],
    ['no site origin', { siteOrigin: undefined }],
    ['an http site origin', { siteOrigin: 'http://lpinvictus.com' }],
  ])('refuses %s', (_name, change) => {
    expect(() => securityTxt({ ...valid, ...change }, now)).toThrow();
  });
});

it('rejects an invalid HTTPS contact before writing security.txt', async () => {
  const root = await mkdtemp(join(tmpdir(), 'invictus-security-'));
  try {
    const script = fileURLToPath(new URL('./security-txt.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [script], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        RELEASE_BUILD: 'true',
        SECURITY_CONTACT: 'https://example.org/%2G',
        SECURITY_EXPIRES: new Date(Date.now() + 86400000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
        NEXT_PUBLIC_SITE_ORIGIN: valid.siteOrigin,
      },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('SECURITY_CONTACT');
    await expect(readFile(join(root, 'out/.well-known/security.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
