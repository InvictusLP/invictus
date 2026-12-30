import { expect, test } from '@playwright/test';
import { BUILD_EPOCH } from '../../mocks/config';
import { createMockRuntime } from '../../mocks/runtime';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });

for (const width of [375, 1280]) {
  test(`signed out at ${width}px, Alerts speaks of alerts and is reached by keyboard`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.route('**/v1/**', (route) => {
      const { pathname, search } = new URL(route.request().url());
      const { status, body } = runtime.request(pathname + search);
      return route.fulfill({ status, json: body });
    });
    await page.goto('/alerts/');
    const main = page.locator('main');
    await expect(main.getByRole('heading', { name: 'Range and account alerts' })).toBeVisible();
    await expect(main).not.toContainText(/liquidity|balances|earnings/i);
    await expect(main.locator('.content-enter')).toHaveCSS('animation-name', 'none');
    const signIn = main.getByRole('button', { name: 'Sign in' });
    await expect(main.getByRole('button')).toHaveCount(1);
    for (let press = 0; press < 40; press += 1) {
      await page.keyboard.press('Tab');
      if (await signIn.evaluate((element) => element === document.activeElement)) break;
    }
    await expect(signIn).toBeFocused();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
}
