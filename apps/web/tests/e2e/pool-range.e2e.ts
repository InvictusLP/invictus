import { expect, type Page, test } from '@playwright/test';
import { BUILD_EPOCH } from '../../mocks/config';
import { createMockRuntime } from '../../mocks/runtime';
import { poolRoute } from '../../src/lib/routes';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const pool = runtime.market.find((p) => p.identity.protocol === 'meteora' && p.spacing?.kind === 'bin-step');
if (!pool) throw new Error('Expected a simulated bin pool');

/** The form of a deposit, on simulated data: the sheet on a phone, the right card elsewhere. */
async function openDeposit(page: Page, width: number) {
  await page.setViewportSize({ width, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.setFixedTime(BUILD_EPOCH * 1000);
  await page.route('**/v1/**', (route) => {
    const { pathname, search } = new URL(route.request().url());
    const { status, body } = runtime.request(pathname + search);
    return route.fulfill({ status, json: body });
  });
  await page.routeWebSocket('**/v1/live', (ws) => ws.send('{"type":"hello"}'));
  await page.goto(poolRoute(pool.identity));
  if (width < 1024) {
    await page
      .getByRole('region', { name: 'Pool actions' })
      .getByRole('button', { name: 'Create position', exact: true })
      .click();
    return page.getByRole('dialog', { name: 'Create position' });
  }
  return page.getByRole('region', { name: 'Trade', exact: true });
}

for (const width of [375, 1024, 1280]) {
  test(`the range at ${width}px shows both edges in full`, async ({ page }) => {
    const form = await openDeposit(page, width);
    for (const name of ['Min price', 'Max price']) {
      const edge = form.getByRole('textbox', { name, exact: true });
      await expect(edge).not.toHaveValue('');
      expect(await edge.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      await expect(form.getByRole('button', { name: `${name} up` })).toBeVisible();
    }
  });
}
