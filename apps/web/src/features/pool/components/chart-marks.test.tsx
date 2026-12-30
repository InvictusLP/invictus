import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ChartMarks } from './chart-marks';

vi.mock('./range-band', async (original) => ({
  ...(await original<typeof import('./range-band')>()),
  usePaneFrame: () => ({ left: 0, top: 0, width: 300 }),
}));

const show = (price: number) =>
  renderToStaticMarkup(
    <ChartMarks
      host={{ current: null }}
      scale={{ min: 100, max: 300, top: 0, bottom: 200, height: 200, log: false }}
      positions={[]}
      orders={[{ id: 'order', price, side: 'buy', amount: '2 SOL' }]}
    />,
  );

describe('order marks', () => {
  it('draws a line and the amount at a price on the scale', () => {
    const html = show(230);
    expect(html).toContain('border-dashed');
    expect(html).toContain('--top:70px');
    expect(html).toContain('2 SOL');
  });

  it('keeps the label inside the chart without moving the line off its price', () => {
    expect(show(295)).toContain('--top:5px');
    expect(show(295)).toContain('--offset:5px');
  });

  it.each([0.5, 500])('does not pin an off-screen order at %s to an unrelated price', (price) => {
    const html = show(price);
    expect(html).not.toContain('border-dashed');
    expect(html).not.toContain('Buy');
  });
});
