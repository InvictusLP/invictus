import type { UseQueryResult } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api';
import { statusCase } from '@/api/error-cases';
import { ViewState } from '@/features/portfolio/components/view-state';
import type { AuthState } from '@/providers/auth';
import { VIEWS, type ViewKey } from './views';

const session = vi.hoisted(() => ({ status: 'signed-out' as AuthState['status'] }));
vi.mock('@/providers/auth', () => ({
  useAuth: () => ({ status: session.status, signIn: () => {} }),
  preloadSignIn: () => {},
}));

const AT = Date.UTC(2026, 9, 15, 12, 30);
const show = (query: object, view: ViewKey = 'alerts') =>
  renderToStaticMarkup(
    <ViewState
      query={
        { data: undefined, error: null, isError: false, isPending: false, ...query } as unknown as UseQueryResult<
          number[]
        >
      }
      view={view}
      isEmpty={(rows) => rows.length === 0}
      empty="No alerts"
    >
      {(rows) => <p>{rows.length} shown</p>}
    </ViewState>,
  );

describe('ViewState', () => {
  beforeEach(() => {
    session.status = 'signed-in';
  });

  it.each(Object.keys(VIEWS) as ViewKey[])('asks for a session in the words of %s, with one action', (view) => {
    session.status = 'signed-out';
    const html = show({ isPending: true }, view);
    expect(html).toContain(`>${VIEWS[view].title}</h2>`);
    expect(html.match(/<(button|a)\b/g)).toHaveLength(1);
    expect(html).toContain('Sign in');
  });

  it('names what is loading', () => {
    expect(show({ isPending: true })).toContain('Loading alerts');
  });

  it('says what failed once, how long to wait, and offers a retry', () => {
    const error = new ApiError('rate-limited', { status: 429, retryAfterSeconds: 30 });
    const html = show({ error, isError: true });
    expect(html).toContain('aria-label="429: Alerts could not be loaded"');
    expect(html).toContain('Too many requests. Wait 30 s.');
    expect(html.match(/could not be loaded/g)).toHaveLength(1);
    expect(html).toContain('Try again');
  });

  it('offers no retry where asking again cannot help', () => {
    const html = show({ error: new ApiError('server', { status: 501 }), isError: true });
    expect(html).toContain(statusCase(501).title);
    expect(html).not.toContain('<button');
  });

  it.each([[[]], [[1, 2]]])('marks figures that are not updating with their time, over %j', (data) => {
    const error = new ApiError('server', { status: 503 });
    const html = show({ data, error, isError: true, dataUpdatedAt: AT });
    expect(html).toContain('Not updating');
    expect(html).toContain('503 Service Unavailable');
    expect(html).toContain('2026-10-15 12:30 UTC');
    expect(html).toContain('aria-label="Try again"');
    expect(html).toContain(data.length ? '2 shown' : 'No alerts');
  });

  it('shows an empty answer as empty, never as a failure or a figure', () => {
    const html = show({ data: [] });
    expect(html).toContain('No alerts');
    expect(html).not.toContain('role="alert"');
    expect(html.replace(/<[^>]*>/g, '')).toBe('No alerts');
  });
});
