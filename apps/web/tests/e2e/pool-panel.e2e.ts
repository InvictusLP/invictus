import { poolDetailSchema } from '@invictus/schemas';
import { expect, type Page, test } from '@playwright/test';
import { BUILD_EPOCH } from '../../mocks/config';
import { liveSnapshot, NO_TRAITS, siblingsOf } from '../../mocks/data/pool-market';
import { createMockRuntime } from '../../mocks/runtime';
import { poolPath } from '../../src/features/pool/model/listed';
import { poolRoute } from '../../src/lib/routes';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const pool = runtime.market.find(
  (p) =>
    p.identity.chain === 'robinhood' &&
    p.identity.variant === 'v4' &&
    p.quote.symbol === 'USDG' &&
    siblingsOf(runtime.market, p).length,
);
if (!pool) throw new Error('Expected a simulated Robinhood pool with a sibling');
const detail = poolDetailSchema.parse(runtime.request(poolPath(pool.identity)).body);
const sibling = detail.siblings[0];
if (!sibling) throw new Error('Expected a sibling');
const paths = [poolPath(detail.pool.identity), poolPath(sibling.identity)];

async function simulate(page: Page, width: number, base = 'OFFROUTER') {
  await page.setViewportSize({ width, height: 800 });
  await page.clock.setFixedTime(BUILD_EPOCH * 1000);
  await page.route('**/v1/**', (route) => {
    const { pathname, search } = new URL(route.request().url());
    const { status, body } = runtime.request(pathname + search);
    if (paths.includes(pathname)) {
      const data = poolDetailSchema.parse(body);
      for (const row of [data.pool, ...data.siblings]) row.base.symbol = base;
      return route.fulfill({ json: data });
    }
    return route.fulfill({ status, json: body });
  });
}

async function openPool(page: Page, width: number, base?: string) {
  await simulate(page, width, base);
  await page.goto(poolRoute(detail.pool.identity));
  const header = page.locator('main header').filter({ has: page.getByRole('button', { name: /^Other pools/ }) });
  await expect(header).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return header;
}

for (const width of [375, 768, 1024, 1280, 1440]) {
  test(`simulated pool at ${width}px keeps both symbols and actions clear`, async ({ page }) => {
    await page.routeWebSocket('**/v1/live', (ws) => ws.send('{"type":"hello"}'));
    const header = await openPool(page, width);
    await expect(header.getByText('Connecting')).toBeVisible();
    for (const symbol of ['OFFROUTER', 'USDG']) {
      const button = header.getByRole('button', { name: symbol, exact: true });
      const fits = await button.evaluate((el) => {
        const text = document.createRange();
        text.selectNodeContents(el);
        const box = el.getBoundingClientRect();
        return [...text.getClientRects()].every(
          (r) =>
            r.left >= box.left - 1 &&
            r.right <= box.right + 1 &&
            el.contains(document.elementFromPoint(r.right - 2, r.top + r.height / 2)),
        );
      });
      expect(fits, symbol).toBe(true);
    }
    if (width < 1024) {
      await expect(page.getByRole('button', { name: 'Close this notice' }).first()).toBeVisible();
      await expect(page.locator('[data-workstation-sections]')).toBeVisible();
    } else {
      const footer = page.getByRole('region', { name: 'Pool', exact: true }).locator('footer');
      await expect(footer.getByRole('button')).toHaveCount(2);
      expect(await footer.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    }
  });
}

for (const width of [375, 1280]) {
  test(`switching simulated pools at ${width}px returns focus on Escape and follows the sibling`, async ({ page }) => {
    await page.routeWebSocket('**/v1/live', (ws) => ws.send('{"type":"hello"}'));
    const header = await openPool(page, width);
    const trigger = page.locator('main header button[aria-label^="Other pools"]');
    const link = page.locator(`a[href^="${poolRoute(sibling.identity)}"]`);
    await expect(trigger).toHaveAccessibleName('Other pools of OFFROUTER');
    await trigger.press('Enter');
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(link).toBeVisible();
    await expect(link).toHaveAccessibleName(/^OFFROUTER \/ \S+ on Robinhood/);
    if (width === 1280) {
      await page.keyboard.press('Tab');
      await expect(page.getByRole('button', { name: 'Minimize Pool panel' })).toBeFocused();
      await page.keyboard.press('Tab');
    }
    await expect(link).toBeFocused();
    await expect(link.locator('button, a')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(link).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    if (width === 1280) {
      await trigger.click();
      await trigger.click();
      await expect(link).toBeHidden();
      await expect(trigger).toBeFocused();
    }
    await trigger.click();
    await link.click();
    await expect(page).toHaveURL((url) => url.pathname.startsWith(poolRoute(sibling.identity)));
    await expect(header.getByRole('button', { name: 'OFFROUTER', exact: true })).toBeVisible();
    await expect(header.getByRole('button', { name: sibling.quote.symbol, exact: true })).toBeVisible();
  });
}

test('mixed-script names stay inspectable while reconnecting in a resized pane', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.routeWebSocket('**/v1/live', (ws) => {
    ws.onMessage((frame) => {
      const { type, topic } = JSON.parse(String(frame));
      const reply =
        type === 'resync'
          ? liveSnapshot(pool, topic, '15m', BUILD_EPOCH, 1, NO_TRAITS, BUILD_EPOCH)
          : { type: 'error', topic, code: 'unavailable', message: 'Simulated disconnect' };
      ws.send(JSON.stringify(reply));
    });
    ws.send('{"type":"hello"}');
  });
  const name = 'WrappedStakedEthereum-日本-العربية';
  const header = await openPool(page, 1024, name);
  await page.setViewportSize({ width: 1024, height: 450 });
  const divider = page.getByRole('separator').first();
  await divider.dragTo(header, { targetPosition: { x: 160, y: 85 } });
  await expect.poll(() => header.evaluate((el) => el.clientWidth)).toBeLessThanOrEqual(160);
  const symbol = header.getByRole('button', { name, exact: true });
  await symbol.click({ trial: true });
  await symbol.focus();
  await expect(page.getByRole('tooltip')).toContainText(name);
  await header.getByRole('button', { name: /Reconnect/ }).press('Enter');
  await expect(header.getByRole('status')).toHaveText('Connected');
  await expect(header.getByRole('status')).toBeFocused();
  expect(await header.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  const pane = page.getByRole('region', { name: 'Pool', exact: true });
  expect(await pane.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
  const create = pane.getByRole('button', { name: 'Create pool', exact: true });
  await expect(create).toBeInViewport({ ratio: 1 });
  expect(await create.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  const trigger = header.getByRole('button', { name: /^Other pools/ });
  await trigger.press('Enter');
  const link = page.locator(`a[href^="${poolRoute(sibling.identity)}"]`);
  await link.focus();
  await expect(link).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(trigger).toBeInViewport({ ratio: 1 });
});

for (const { from, width } of [
  { from: 'Discover', width: 375 },
  { from: 'Discover', width: 1280 },
  { from: 'the workstation', width: 1024 },
  { from: 'the workstation', width: 1440 },
]) {
  test(`Create pool from ${from} at ${width}px returns focus to its opener`, async ({ page }) => {
    await page.routeWebSocket('**/v1/live', (ws) => ws.send('{"type":"hello"}'));
    if (from === 'Discover') {
      await simulate(page, width);
      await page.goto('/');
    } else {
      await openPool(page, width);
    }
    const opener = page.locator('main').getByRole('button', { name: 'Create pool', exact: true });
    const dialog = page.getByRole('dialog', { name: 'Create pool' });
    for (const way of ['Escape', 'Close', 'Escape']) {
      await opener.focus();
      await page.keyboard.press('Enter');
      await expect(dialog).toBeFocused();
      if (way === 'Escape') await page.keyboard.press('Escape');
      else await dialog.getByRole('button', { name: 'Close' }).press('Enter');
      await expect(dialog).toHaveCount(0);
      await expect(opener).toBeFocused();
    }
  });
}
