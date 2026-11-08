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

  it.each([
    ['no contact', { contact: undefined }],
    ['an empty contact', { contact: '' }],
    ['a bare address', { contact: 'security@example.org' }],
    ['an http contact', { contact: 'http://example.org' }],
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
