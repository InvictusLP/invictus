import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api';

const state = vi.hoisted(() => ({
  mutation: {
    isPending: false,
    isError: false,
    data: undefined as undefined | { code: string; expiresAt: number },
    error: null as unknown,
  },
}));
vi.mock('../hooks/use-telegram-link', () => ({ useTelegramLinkCode: () => ({ ...state.mutation, mutate: vi.fn() }) }));

const { TelegramLink, botLink, linkProblem } = await import('./telegram-link');

describe('TelegramLink', () => {
  it('shows nothing without the bot username', () =>
    expect(renderToStaticMarkup(<TelegramLink bot={null} />)).toBe(''));

  it('offers a code first, then the code with the bot and its deep link', () => {
    expect(renderToStaticMarkup(<TelegramLink bot="InvictusBot" />)).toContain('Get a code');
    state.mutation.data = { code: '23456789', expiresAt: 1_800_000_000 };
    const html = renderToStaticMarkup(<TelegramLink bot="InvictusBot" />);
    expect(html).toContain('/start 23456789');
    expect(html).toContain('href="https://t.me/InvictusBot?start=23456789"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('Make a new code');
  });
});

describe('linkProblem', () => {
  it('names a chat already linked, and nothing else about a failure', () => {
    expect(linkProblem(new ApiError('rejected', { status: 409, reason: 'telegram_linked' }))).toMatch(/already linked/);
    expect(linkProblem(new Error('boom'))).toMatch(/Try again/);
    expect(linkProblem(new ApiError('server', { status: 500 }))).toMatch(/Try again/);
  });
});

describe('botLink', () => {
  it('puts the code in the start payload', () =>
    expect(botLink('InvictusBot', '23456789')).toBe('https://t.me/InvictusBot?start=23456789'));
});
