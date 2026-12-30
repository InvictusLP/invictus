import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PoolPositionsSkeleton } from '@/components/states/positions-skeleton';

describe('pool positions while loading', () => {
  it('reserves one row for the actions above the three figures', () => {
    const html = renderToStaticMarkup(<PoolPositionsSkeleton />);
    expect(html).toContain('<table aria-hidden="true"');
    expect([...html.matchAll(/<th .*?<div [^>]*>(\w+)/g)].map((match) => match[1])).toEqual(['Range', 'Value', 'Fees']);
    expect(html).toMatch(/<tbody[^>]*><tr><td colSpan="3".*?<\/tr><tr><td /);
  });

  it('matches the labels on the phone card without adding any controls', () => {
    const html = renderToStaticMarkup(<PoolPositionsSkeleton mobile />);
    expect(html).toMatch(/>Value<.*>Unclaimed fees<.*>Shape</);
    expect(html).not.toMatch(/<button|<table/);
  });
});
