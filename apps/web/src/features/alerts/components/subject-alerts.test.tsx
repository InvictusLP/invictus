import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';

const asked = vi.hoisted(() => vi.fn());
vi.mock('../hooks/use-alert-rules', () => ({
  useAlertRules: (wanted: boolean) => {
    asked(wanted);
    return { data: undefined, isError: false };
  },
  useRuleChanges: () => ({
    create: { isPending: false, mutate: vi.fn() },
    switchOn: { isPending: false, mutate: vi.fn() },
    remove: { isPending: false, mutate: vi.fn() },
  }),
}));

const { SubjectAlerts } = await import('./subject-alerts');

describe('SubjectAlerts', () => {
  it('shows a bell named for its subject, and reads no rules until it is opened', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <SubjectAlerts type="position" id="pos-1" name="ETH / USDC" />
      </TooltipProvider>,
    );
    expect(html).toContain('aria-label="Alerts, ETH / USDC"');
    expect(asked).toHaveBeenCalledWith(false);
    expect(asked).not.toHaveBeenCalledWith(true);
  });
});
