import { describe, expect, it } from 'vitest';
import { type RiskRow, securityFigure } from './token-page.ts';

const fresh = { now: 1000, staleAfter: 120 };
const row = (source: string, findings: unknown, buy = 100, sell: number | null = null): RiskRow => ({
  source,
  findings,
  buy_tax_bps: buy,
  sell_tax_bps: sell,
  at: '990',
});

describe('securityFigure', () => {
  it('sorts checks by name while retaining the worse result and first tax and holder answers', () => {
    const rows = [
      row('goplus', {
        checks: [
          { check: 'mintable', risk: 'caution' },
          { check: 'honeypot', risk: 'none' },
        ],
        holders: 120,
      }),
      row(
        'honeypot',
        {
          checks: [
            { check: 'mintable', risk: 'danger' },
            { check: 'honeypot', risk: 'none' },
          ],
          holders: 200,
        },
        200,
        300,
      ),
    ];
    expect(securityFigure(rows, null, fresh)).toMatchObject({
      status: 'exact',
      value: {
        checks: [
          { check: 'honeypot', risk: 'none', source: 'goplus' },
          { check: 'mintable', risk: 'danger', source: 'honeypot' },
        ],
        buyTaxPercent: { source: 'goplus', value: { status: 'exact', value: '1.00' } },
        sellTaxPercent: { source: 'honeypot', value: { status: 'exact', value: '3.00' } },
        holders: { source: 'goplus', value: 120 },
      },
    });
  });

  it('keeps the first unavailable reason when no checker answered', () => {
    expect(
      securityFigure(
        [
          row('goplus', { checks: [], unavailable: 'first reason' }),
          row('honeypot', { checks: [], unavailable: 'second reason' }),
        ],
        null,
        fresh,
      ),
    ).toEqual({ status: 'unavailable', reason: 'first reason' });
  });

  it('keeps the default reason when no checker answered', () => {
    expect(securityFigure([], null, fresh)).toEqual({
      status: 'unavailable',
      reason: 'no security checker has answered yet',
    });
  });
});
