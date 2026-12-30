import { expect, type Page, test } from '@playwright/test';
import { BUILD_EPOCH } from '../../mocks/config';
import { createMockRuntime } from '../../mocks/runtime';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });

/** Discover on simulated pools, with the choices of its filters answered or failing. */
async function openDiscover(page: Page, width: number, facets: 'answered' | 'failing' = 'answered') {
  await page.setViewportSize({ width, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.setFixedTime(BUILD_EPOCH * 1000);
  await page.routeWebSocket('**/v1/live', (ws) => ws.send('{"type":"hello"}'));
  await page.route('**/v1/**', (route) => {
    const { pathname, search } = new URL(route.request().url());
    if (facets === 'failing' && pathname === '/v1/pools/facets') return route.fulfill({ status: 503 });
    const { status, body } = runtime.request(pathname + search);
    return route.fulfill({ status, json: body });
  });
  await page.goto('/');
  await expect(page.getByRole('table', { name: 'Pools' }).getByRole('link').first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

for (const width of [375, 1280]) {
  test(`at ${width}px the pool list cuts no pair and the filters work by keyboard`, async ({ page }) => {
    await openDiscover(page, width);
    const cut = await page.locator('main [role="row"] bdi').evaluateAll((names) =>
      names.flatMap((name) => {
        const box = name.parentElement;
        return box && box.scrollWidth > box.clientWidth + 1 ? [name.textContent] : [];
      }),
    );
    expect(cut).toEqual([]);
    // Nor the fee, the spacing or the version under it: the version is the last of its line.
    const cutVersions = await page.locator('main [role="row"] .num.overflow-hidden').evaluateAll((lines) =>
      lines.flatMap((line) => {
        const last = line.lastElementChild;
        return last && last.getBoundingClientRect().right > line.getBoundingClientRect().right + 0.5
          ? [line.textContent]
          : [];
      }),
    );
    expect(cutVersions).toEqual([]);

    const tab = page.getByRole('main').getByRole('tab', { name: 'All', exact: true });
    for (let press = 0; press < 40; press += 1) {
      await page.keyboard.press('Tab');
      if (await tab.evaluate((element) => element === document.activeElement)) break;
    }
    await expect(tab).toBeFocused();
    await expect(tab).not.toHaveCSS('box-shadow', 'none');

    const filters = page.getByRole('button', { name: 'Filters', exact: true });
    for (let press = 0; press < 40; press += 1) {
      await page.keyboard.press('Tab');
      if (await filters.evaluate((element) => element === document.activeElement)) break;
    }
    await expect(filters).toBeFocused();
    await page.keyboard.press('Enter');
    const drawer = page.getByRole('dialog', { name: 'Filters' });
    await expect(drawer.getByText('640 pools')).toBeVisible();

    // Every field says which range it is an end of, so no two have the same name.
    const names = await drawer
      .getByRole('textbox')
      .evaluateAll((fields) => fields.map((field) => field.getAttribute('aria-label')));
    expect(names).toContain('TVL Min');
    expect(new Set(names).size).toBe(names.length);
    const label = drawer.getByText('Real-world asset');
    expect(await label.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);

    await drawer.getByRole('textbox', { name: 'TVL Min' }).fill('10');
    await drawer.getByRole('textbox', { name: 'TVL Max' }).fill('5');
    await expect(drawer.getByRole('alert')).toHaveText('Min is above max');
    await drawer.getByRole('button', { name: 'Clear TVL Max' }).click();
    await expect(drawer.getByRole('alert')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Filters, 1 set' })).toBeFocused();
  });
}

test('choices that could not be read are said once, with one way to ask again', async ({ page }) => {
  await openDiscover(page, 1280, 'failing');
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: 'Filters' });
  await expect(drawer.getByRole('alert')).toContainText('Some filters are unavailable', { timeout: 10_000 });
  await expect(drawer.getByRole('button', { name: 'Try again' })).toHaveCount(1);
  // A count that is not known is left out, never written as zero.
  await expect(drawer).not.toContainText('0 pools');
});

for (const width of [375, 1280]) {
  test(`at ${width}px a search cuts no name, badge or version of a pool`, async ({ page }) => {
    await openDiscover(page, width);
    await page.keyboard.press('/');
    const dialog = page.getByRole('dialog');
    const hit = runtime.market.find((pool) => pool.identity.variant === 'v4' && pool.spacing);
    await dialog.getByRole('combobox', { name: 'Search' }).fill(hit?.base.address ?? '');
    await expect(dialog.getByText('Token address').first()).toBeVisible();
    const cut = await dialog.getByRole('option').evaluateAll((rows) =>
      rows.flatMap((row) =>
        [...row.querySelectorAll('bdi, .uppercase')].flatMap((label) => {
          const { right, bottom } = label.getBoundingClientRect();
          for (let box = label.parentElement; box && row.contains(box); box = box.parentElement) {
            const edge = box.getBoundingClientRect();
            const clips = box === row || getComputedStyle(box).overflowX !== 'visible';
            if (clips && (right > edge.right + 0.5 || bottom > edge.bottom + 0.5)) return [label.textContent];
          }
          return [];
        }),
      ),
    );
    expect(cut).toEqual([]);
  });
}
