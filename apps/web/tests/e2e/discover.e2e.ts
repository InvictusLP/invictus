import { poolPageSchema } from '@invictus/schemas';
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

const CREATED = BUILD_EPOCH - 26_880;
const unknownCreation = { status: 'unavailable', reason: 'the creation time is not known' };

/** Discover with the given creation times on its first pools, in an answer whose figures were stored at `asOf`. */
async function openAges(page: Page, width: number, created: unknown[], asOf: number) {
  const state = { created, online: true, answers: 0 };
  await page.setViewportSize({ width, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.install({ time: BUILD_EPOCH * 1000 });
  await page.routeWebSocket('**/v1/live', (ws) => ws.send('{"type":"hello"}'));
  await page.route('**/v1/**', (route) => {
    const { pathname, search } = new URL(route.request().url());
    const { status, body } = runtime.request(pathname + search);
    if (pathname !== '/v1/pools') return route.fulfill({ status, json: body });
    if (!state.online) return route.abort();
    state.answers += 1;
    const list = poolPageSchema.parse(body);
    const items = list.items.map((item, index) => ({ ...item, createdAt: state.created[index] ?? item.createdAt }));
    return route.fulfill({ json: poolPageSchema.parse({ ...list, items, asOf }) });
  });
  await page.goto('/');
  const show = async () => {
    await expect(page.getByRole('table', { name: 'Pools' }).getByRole('link').first()).toBeVisible();
    // Against the far edge, so the pool column that stays in place does not cover it.
    if (width < 1024)
      await page.getByRole('columnheader', { name: /^Age/ }).evaluate((head) => head.scrollIntoView({ inline: 'end' }));
  };
  const age = (row: number) =>
    page
      .getByRole('table', { name: 'Pools' })
      .getByRole('button', { name: /Pool created|Pool age unknown/ })
      .nth(row);
  // On a phone the column is off to the side, and its controls are drawn when it is scrolled to.
  await show();
  return { state, age, show };
}

for (const width of [375, 1280]) {
  test(`simulated pool ages at ${width}px count from creation to now, not to when the figures were stored`, async ({
    page,
  }) => {
    const observedAt = CREATED + 17;
    const exact = { status: 'exact', value: CREATED, observedAt };
    const stale = { status: 'stale', value: CREATED, observedAt };
    const { state, age, show } = await openAges(page, width, [exact, stale, unknownCreation], observedAt);
    for (const row of [0, 1]) {
      await expect(age(row)).toHaveAccessibleName(/^7h 28m /);
      await expect(age(row)).toContainText('7h 28m');
      await expect(age(row)).not.toContainText('ago');
      const uncovered = await age(row).evaluate((cell) => {
        const { x, y, width, height } = cell.getBoundingClientRect();
        return [0.1, 0.9].every((at) => cell.contains(document.elementFromPoint(x + width * at, y + height / 2)));
      });
      expect(uncovered).toBe(true);
    }
    await expect(age(2)).toHaveAccessibleName(/^Pool age unknown;/);
    await expect(age(2)).toContainText('—');

    // It goes on while no answer comes, and an answer with the same stored time does not set it back.
    state.online = false;
    await page.clock.runFor(120_000);
    await expect(age(0)).toContainText('7h 30m');
    state.online = true;
    const answers = state.answers;
    await page.clock.runFor(60_000);
    expect(state.answers).toBeGreaterThan(answers);
    await expect(age(0)).toContainText('7h 31m');
    await expect(age(2)).toHaveAccessibleName(/^Pool age unknown;/);

    state.created = [unknownCreation, stale, exact];
    await page.reload();
    await show();
    await expect(age(0)).toHaveAccessibleName(/^Pool age unknown;/);
    await expect(age(2)).toContainText('7h 31m');
  });
}

test('simulated pool age is not cut to zero by a device clock behind the server', async ({ page }) => {
  const observedAt = BUILD_EPOCH + 10_800;
  const { age } = await openAges(page, 1280, [{ status: 'exact', value: BUILD_EPOCH, observedAt }], observedAt);
  await expect(age(0)).toHaveAccessibleName(/^3h /);
});

for (const width of [375, 1280]) {
  test(`simulated stale creation time at ${width}px says so without a pointer, apart from the age`, async ({
    browser,
  }) => {
    const context = await browser.newContext({ hasTouch: true });
    const page = await context.newPage();
    const observedAt = CREATED + 17;
    // The longest ages there are, so the word has the least room.
    const old = BUILD_EPOCH - 359 * 86_400;
    const { age } = await openAges(
      page,
      width,
      [
        { status: 'stale', value: old, observedAt },
        { status: 'exact', value: old, observedAt },
      ],
      observedAt,
    );
    const word = age(0).getByText('Stale', { exact: true });
    await expect(word).toBeInViewport({ ratio: 1 });
    await expect(age(0)).toContainText('11mo 29d');
    await expect(age(0)).toHaveAccessibleName(
      /^11mo 29d .+; Pool created: \d{4}-\d\d-\d\d \d\d:\d\d UTC; Stale reading: \d{4}-\d\d-\d\d \d\d:\d\d UTC$/,
    );
    await expect(age(1)).toHaveAccessibleName(/^11mo 29d .+; Pool created: [^;]+$/);
    await expect(age(1).getByText('Stale')).toHaveCount(0);

    // It takes no room from the row or from the figure beside it.
    const spill = await age(0).evaluate((cell) => {
      const own = cell.getBoundingClientRect();
      const row = cell.closest('[role="row"]')?.getBoundingClientRect();
      const slot = cell.closest('[role="cell"]')?.getBoundingClientRect();
      if (!row || !slot) return null;
      return own.top < row.top || own.bottom > row.bottom || own.left < slot.left;
    });
    expect(spill).toBe(false);

    await age(0).tap();
    await expect(page).toHaveURL(/\/pools?\//);
    await context.close();
  });
}

test('simulated stale age is readable at rest and under the pointer', async ({ page }) => {
  const observedAt = CREATED + 17;
  const { age } = await openAges(page, 1280, [{ status: 'stale', value: CREATED, observedAt }], observedAt);
  await page.addStyleTag({ content: '*{transition:none!important}' });
  const contrast = () =>
    age(0).evaluate((cell) => {
      const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      if (!canvas) throw new Error('Expected a canvas');
      const luminance = (layers: string[]) => {
        canvas.clearRect(0, 0, 1, 1);
        for (const layer of layers) {
          canvas.fillStyle = layer;
          canvas.fillRect(0, 0, 1, 1);
        }
        const [red = 0, green = 0, blue = 0] = [...canvas.getImageData(0, 0, 1, 1).data].map((byte) => {
          const part = byte / 255;
          return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
      };
      const back: string[] = [];
      for (let at: Element | null = cell; at; at = at.parentElement) back.unshift(getComputedStyle(at).backgroundColor);
      const ground = luminance(back);
      const texts = [...cell.querySelectorAll('span')].filter((span) => span.textContent?.trim());
      return Math.min(
        ...texts.map((span) => {
          const ink = luminance([...back, getComputedStyle(span).color]);
          return (Math.max(ink, ground) + 0.05) / (Math.min(ink, ground) + 0.05);
        }),
      );
    });
  expect(await contrast()).toBeGreaterThanOrEqual(4.5);
  await age(0).hover();
  expect(await contrast()).toBeGreaterThanOrEqual(4.5);
});

test('simulated disputed creation time gives the age of each source, and both go on', async ({ page }) => {
  const observedAt = CREATED + 17;
  const disputed = {
    status: 'disputed',
    values: [
      { value: BUILD_EPOCH - 3_600, source: 'indexer' },
      { value: BUILD_EPOCH - 7_200, source: 'rpc' },
    ],
    observedAt,
  };
  const { state, age } = await openAges(page, 1280, [disputed], observedAt);
  const figure = age(0).locator('[aria-label^="Disputed"]');
  await expect(figure).toHaveAttribute('aria-label', /^Disputed: 1h \(indexer\) or 2h \(rpc\)$/);
  state.online = false;
  await page.clock.runFor(120_000);
  await expect(figure).toHaveAttribute('aria-label', 'Disputed: 1h 2m (indexer) or 2h 2m (rpc)');
});
