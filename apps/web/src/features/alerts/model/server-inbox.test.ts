import { describe, expect, it } from 'vitest';
import { fromServer } from './inbox';

const item = {
  id: 'inbox-1',
  kind: 'out-of-range' as const,
  title: 'ETH/USDC is out of range',
  subject: { type: 'position' as const, id: 'p1' },
  href: '/portfolio',
  at: 1_700_000_000,
  read: false,
};

describe('a notification of the API as an alert', () => {
  it('keeps its text and read state, with its time in milliseconds', () => {
    expect(fromServer(item)).toMatchObject({ id: 'inbox-1', title: item.title, at: 1_700_000_000_000, read: false });
    expect(fromServer({ ...item, subject: null }).subject).toBeNull();
  });

  it('opens a path of this app and nothing that leaves it', () => {
    expect(fromServer(item).href).toBe('/portfolio');
    for (const href of ['//evil.example', '/\\evil.example', 'https://evil.example/', 'javascript:alert(1)'])
      expect(fromServer({ ...item, href }).href, href).toBeNull();
  });
});
