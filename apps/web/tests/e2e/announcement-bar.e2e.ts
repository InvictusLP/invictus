import { expect, type Page, test } from '@playwright/test';
import { BUILD_EPOCH } from '../../mocks/config';
import { createMockRuntime } from '../../mocks/runtime';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });

async function openDiscover(page: Page) {
  await page.route('**/v1/**', (route) => {
    const { pathname, search } = new URL(route.request().url());
    const { status, body } = runtime.request(pathname + search);
    return route.fulfill({ status, json: body });
  });
  await page.goto('/');
  const close = page.getByRole('button', { name: 'Close this notice' });
  await expect(close).toBeVisible();
  await expect(page.locator('main a[href*="/pool/"]').first()).toBeVisible();
  const bar = page.getByRole('alert').filter({ has: close });
  await bar.evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)));
  return { bar, close };
}

async function boxOf(locator: ReturnType<Page['locator']>) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('Expected a visible box');
  return box;
}

for (const width of [375, 768, 1280]) {
  test(`a notice at ${width}px covers nothing, stays put for the keyboard and closes`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const { bar, close } = await openDiscover(page);
    const main = page.locator('main');
    const before = await boxOf(bar);
    const content = await boxOf(main);
    expect(content.y + content.height).toBeLessThanOrEqual(before.y + 0.5);

    await page.locator('main button:visible').first().focus();
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => Boolean(document.activeElement?.matches('main :focus-visible')))).toBe(true);
    expect(await boxOf(bar)).toEqual(before);

    await close.click();
    await expect(close).toHaveCount(0);
    expect((await boxOf(main)).y).toBe(content.y);
    expect((await boxOf(main)).height).toBeGreaterThan(content.height);

    await page.reload();
    await expect(page.locator('main a[href*="/pool/"]').first()).toBeVisible();
    await expect(close).toHaveCount(0);
  });
}
