import { describe, expect, it, vi } from 'vitest';
import { announcements } from './announcements.ts';

const slide = {
  release_version: '1.2.0',
  id: 's1',
  title: 'T',
  body: 'B',
  media_kind: null,
  media_url: null,
  poster_url: null,
  alt: null,
  link_label: null,
  link_url: null,
};

describe('announcements', () => {
  it('builds media and links from their columns', () => {
    const log = { warn: vi.fn() };
    const answer = announcements(
      [
        {
          ...slide,
          media_kind: 'video',
          media_url: 'https://x/v.mp4',
          poster_url: 'https://x/p.png',
          link_label: 'More',
          link_url: '/notes',
        },
        { ...slide, id: 's2', media_kind: 'image', media_url: 'https://x/i.png', alt: 'A' },
      ],
      [],
      5,
      log,
    );
    expect(answer.updates[0]).toMatchObject({
      media: { kind: 'video', poster: 'https://x/p.png', alt: '' },
      link: { label: 'More', url: '/notes' },
    });
    expect(answer.updates[1]?.media).toEqual({ kind: 'image', url: 'https://x/i.png', alt: 'A' });
    expect(answer).toMatchObject({ version: '1.2.0', asOf: 5 });
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('names, and leaves out, rows over the contract bounds', () => {
    const log = { warn: vi.fn() };
    const answer = announcements(
      [{ ...slide, title: 'x'.repeat(81) }],
      [{ id: 'b1', level: 'info', message: 'm'.repeat(201), link_label: null, link_url: null }],
      5,
      log,
    );
    expect(answer.updates).toEqual([]);
    expect(answer.banners).toEqual([]);
    expect(log.warn).toHaveBeenCalledWith({ skipped: ['slide:s1', 'banner:b1'] }, expect.any(String));
  });

  it('has no updates and version 0 when nothing is published', () => {
    expect(announcements([], [], 5, { warn: vi.fn() })).toEqual({ version: '0', updates: [], banners: [], asOf: 5 });
  });
});
