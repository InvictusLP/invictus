import { expect, type Page, test } from '@playwright/test';
import { BUILD_EPOCH } from '../../mocks/config';
import { createMockRuntime } from '../../mocks/runtime';
import { poolRoute } from '../../src/lib/routes';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const pool = runtime.market.find((p) => p.identity.protocol === 'meteora' && p.spacing?.kind === 'bin-step');
if (!pool) throw new Error('Expected a simulated bin pool');

/** The form of the trade panel, on simulated data: the sheet on a phone, the right card elsewhere. */
async function openForm(page: Page, width: number, name: 'Swap') {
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
    await page.getByRole('region', { name: 'Pool actions' }).getByRole('button', { name, exact: true }).click();
    return page.getByRole('dialog', { name });
  }
  await page.getByRole('tab', { name, exact: true }).click();
  return page.getByRole('region', { name: 'Trade', exact: true });
}

for (const width of [375, 1024, 1280]) {
  test(`a swap quote at ${width}px shows every term, whole and with nothing to open`, async ({ page }) => {
    const form = await openForm(page, width, 'Swap');
    await form.getByRole('textbox', { name: /to pay$/ }).fill('0.2');
    const quote = form.getByRole('region', { name: 'Swap', exact: true });
    for (const term of ['Least received', 'Slippage', 'Price impact', /^Swap fee/, 'Network fee'])
      await expect(quote.getByText(term)).toBeVisible();
    const cut = await quote.evaluate((el) =>
      [...el.querySelectorAll('*')]
        // Words for a screen reader alone are cut to a pixel on purpose.
        .filter((node) => node.clientWidth > 1 && getComputedStyle(node).overflowX !== 'visible')
        .some((node) => node.scrollWidth > node.clientWidth + 1),
    );
    expect(cut).toBe(false);
  });

  test(`choosing a token at ${width}px goes back a step on Escape and returns the focus`, async ({ page }) => {
    const form = await openForm(page, width, 'Swap');
    const badge = form.getByRole('button', { name: /^You receive/ });
    await badge.press('Enter');
    await expect(page.getByPlaceholder('Name, ticker or address')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('region', { name: 'Select token' })).toHaveCount(0);
    await expect(form).toBeVisible();
    await expect(badge).toBeFocused();
  });
}
