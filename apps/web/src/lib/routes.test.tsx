import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import ApiRiskPage from '../app/(legal)/legal/risk/page';
import ApiTermsPage from '../app/(legal)/legal/terms/page';
import PrivacyPage from '../app/(legal)/privacy/page';
import RiskPage from '../app/(legal)/risk/page';
import TermsPage from '../app/(legal)/terms/page';
import { legalRoutes } from './routes';

const pages = {
  '/terms': TermsPage,
  '/privacy': PrivacyPage,
  '/risk': RiskPage,
  '/legal/terms': ApiTermsPage,
  '/legal/risk': ApiRiskPage,
};

describe('legal routes', () => {
  it.each(legalRoutes)('serves readable text at the public consent destination %s', (route) => {
    const Page = pages[route];
    const html = renderToStaticMarkup(<Page />);
    expect(html).toMatch(/<h1>[^<]+<\/h1>/);
    expect(html).toContain('<h2>');
    expect(html).not.toContain('Not built');
  });

  it.each(['terms', 'risk'])('serves the same %s text at the API and short URLs', async (kind) => {
    const canonical = await import(`../app/(legal)/${kind}/page.tsx`);
    const api = await import(`../app/(legal)/legal/${kind}/page.tsx`);
    expect(api.default).toBe(canonical.default);
  });
});
