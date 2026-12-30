import { announcementsSchema } from '@invictus/schemas';
import { expect, type Page, test } from '@playwright/test';
import { BUILD_EPOCH } from '../../mocks/config';
import { createMockRuntime } from '../../mocks/runtime';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });

async function openDiscover(page: Page, more: object[] = []) {
  await page.route('**/v1/**', (route) => {
    const { pathname, search } = new URL(route.request().url());
    const { status, body } = runtime.request(pathname + search);
    if (pathname !== '/v1/announcements') return route.fulfill({ status, json: body });
    const answer = announcementsSchema.parse(body);
    return route.fulfill({ status, json: { ...answer, banners: [...answer.banners, ...more] } });
  });
  await page.goto('/');
  const close = page.getByRole('button', { name: 'Close this notice' }).first();
  await expect(close).toBeVisible();
  await expect(page.locator('main a[href*="/pool/"]').first()).toBeVisible();
  const bar = page
    .getByRole('alert')
    .filter({ has: page.getByRole('button', { name: 'Close this notice' }) })
    .first();
  await bar.evaluate((el) => Promise.all((el.parentElement?.getAnimations() ?? []).map(({ finished }) => finished)));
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
    expect(before.y).toBe(0);
    expect((await boxOf(page.locator('header').first())).y).toBeGreaterThanOrEqual(before.height - 0.5);
    expect(content.y + content.height).toBeLessThanOrEqual(800);
    if (width === 375) expect(before.height).toBeLessThanOrEqual(37);

    await page.locator('main button:visible').first().focus();
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => Boolean(document.activeElement?.matches('main :focus-visible')))).toBe(true);
    expect(await boxOf(bar)).toEqual(before);

    await close.click();
    await expect(close).toHaveCount(0);
    expect((await boxOf(main)).y).toBeCloseTo(content.y - before.height, 0);
    expect((await boxOf(main)).height).toBeGreaterThan(content.height);

    await page.reload();
    await expect(page.locator('main a[href*="/pool/"]').first()).toBeVisible();
    await expect(close).toHaveCount(0);
  });
}

test('a notice opens its row gradually, and at once with reduced motion', async ({ page }) => {
  await page.addInitScript(() => {
    const heights: number[] = [];
    Object.assign(window, { heights });
    const sample = () => {
      const bar = document.querySelector('[role="alert"]:has([aria-label="Close this notice"])');
      if (bar) heights.push(bar.getBoundingClientRect().height);
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  const openedThrough = async () => {
    const { bar } = await openDiscover(page);
    const { height } = await boxOf(bar);
    const heights = await page.evaluate(() => (window as unknown as { heights: number[] }).heights);
    return heights.filter((value) => value < height - 1).length;
  };
  expect(await openedThrough()).toBeGreaterThan(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await openedThrough()).toBe(0);
});

const alert = {
  id: 'simulated-alert',
  level: 'critical',
  message: 'Simulated alert that is much too long for one line of a phone. '.repeat(3).trim(),
  link: { url: '/alerts/', label: 'Read more' },
};

test('the keyboard steps through every notice on a phone and keeps its focus in sight', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await openDiscover(page, [alert, { ...alert, id: 'simulated-news', level: 'info', message: 'Simulated news.' }]);
  await page.getByRole('button', { name: 'Next notice, 1 of 3 shown' }).focus();
  for (const place of [2, 3, 1, 2]) {
    await page.keyboard.press('Enter');
    const counter = page.getByRole('button', { name: `Next notice, ${place} of 3 shown` });
    await expect(counter).toBeFocused();
    const bar = page.locator('.fold').filter({ has: counter });
    await expect(bar).toHaveCSS('opacity', '1');
    await expect(bar.locator('p')).toHaveCSS('animation-play-state', 'paused');
    await expect(bar.locator('p')).toHaveCSS('opacity', '1');
  }
});

test('notices take turns in one row on a phone, with all of their text', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await openDiscover(page, [alert]);
  expect((await boxOf(page.locator('header').first())).y).toBeLessThanOrEqual(37);
  await page.getByRole('button', { name: 'Next notice, 1 of 2 shown' }).click();
  const second = page.getByRole('alert').filter({ hasText: 'Simulated alert' });
  await expect(second.locator('xpath=..')).toHaveCSS('opacity', '1');
  const link = second.getByRole('link', { name: 'Read more' });
  const glide = second.locator('p');
  await glide.evaluate((el) => {
    const [animation] = el.getAnimations();
    if (!animation) throw new Error('Expected the text to glide');
    animation.pause();
    animation.currentTime = Number(animation.effect?.getComputedTiming().duration) * 0.9;
  });
  const end = await boxOf(link);
  const next = await boxOf(second.getByRole('button', { name: /^Next notice/ }));
  expect(end.x + end.width).toBeLessThanOrEqual(next.x);
  await glide.evaluate((el) => {
    const [animation] = el.getAnimations();
    if (!animation) throw new Error('Expected the text to glide');
    animation.currentTime = Number(animation.effect?.getComputedTiming().duration) * 0.999;
    animation.play();
  });
  await expect(second.locator('xpath=..')).toHaveCSS('opacity', '0');
});
