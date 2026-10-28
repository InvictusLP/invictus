import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { AnyMeasured } from '@/lib/measured';
import { MeasuredValue } from './measured-value';

const asOf = 1_792_108_800;
const show = (value: AnyMeasured<string>) =>
  renderToStaticMarkup(
    <TooltipProvider>
      <MeasuredValue value={value} format={(text) => `$${text}`} asOf={asOf} />
    </TooltipProvider>,
  );

describe('MeasuredValue', () => {
  it('writes an exact value as it is', () => {
    expect(show({ status: 'exact', value: '5', observedAt: asOf })).toContain('$5');
  });

  it('writes a stale value with its age', () => {
    const html = show({ status: 'stale', value: '5', observedAt: asOf - 120 });
    expect(html).toContain('$5');
    expect(html).toContain('ago');
  });

  it('marks a provisional value as resting on one source', () => {
    const html = show({ status: 'provisional', value: '5', observedAt: asOf, source: 'dexscreener' });
    expect(html).toContain('$5');
    expect(html).toContain('1 source');
  });

  it('shows a disputed value as disputed, with both values and no single one', () => {
    const html = show({
      status: 'disputed',
      values: [
        { value: '5', source: 'a' },
        { value: '6', source: 'b' },
      ],
      observedAt: asOf,
    });
    expect(html).toContain('Disputed');
    expect(html).toContain('$5 (a) or $6 (b)');
  });

  it('never writes a number for a value it does not have', () => {
    for (const value of [{ status: 'unavailable', reason: 'not read' }, { status: 'unknown' }] as const) {
      expect(show(value)).not.toMatch(/\$\d/);
    }
  });
});
