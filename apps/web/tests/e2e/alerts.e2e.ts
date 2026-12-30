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
    await expect(main.getByRole('heading', { name: 'Your alerts' })).toBeVisible();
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

test('signed out, the alert dialog of a pool lets go of the focus before sign-in opens', async ({ page, baseURL }) => {
  // The sign-in vendor is never reached: only what this app does before it opens is under test.
  await page.route(
    (url) => url.origin !== baseURL,
    (route) => route.abort(),
  );
  await page.route('**/v1/**', (route) => {
    const { pathname, search } = new URL(route.request().url());
    const { status, body } = runtime.request(pathname + search);
    return route.fulfill({ status, json: body });
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.locator('main a[href*="/pool/"]').first().click();
  await page
    .getByRole('button', { name: /^Alerts, / })
    .first()
    .press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Alerts' });
  await expect(dialog).toContainText('Your alerts');
  await expect(dialog.getByRole('button', { name: /^(Price|Add)/ })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Sign in' }).press('Enter');
  await expect(dialog).toHaveCount(0);
});
