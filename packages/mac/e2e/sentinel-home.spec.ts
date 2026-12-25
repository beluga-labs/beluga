import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';
import { inPod } from './helpers.js';

/**
 * Sentinel's page: the pod and the dashboards; the project dropdown and Find; the Sentinel chat as a
 * panel beside the page (⌘K); a tile that takes another shape by its corner, and is moved; and, with every
 * sentinel gone, the first meeting. Screenshots in light and dark go to
 * .beluga/scratch/home-*.png.
 */

const shots = path.join(import.meta.dirname, '..', '..', '..', '.beluga', 'scratch');
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const main = (page: Page) => page.locator('main');

async function shoot(page: Page, name: string): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout((await page.locator('.recharts-surface').count()) ? 1600 : 150);
    await page.screenshot({ path: path.join(shots, `home-${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

async function openSentinel(page: Page): Promise<void> {
  await page.goto('/');
  await place(page).click();
  // It opens on the dashboards; the list is the other view.
  await show(page, 'Sentinels');
  await expect(main(page).locator('[data-sentinel]').first()).toBeVisible({ timeout: 20_000 });
}

/** Sentinel's place in the bar of the sidebar's bottom card. */
const place = (page: Page) => sidebar(page).getByRole('group', { name: 'Places' }).getByRole('button', { name: /^Sentinel/ });
/** The page's tabs: the dashboards, or the sentinels. */
const show = (page: Page, what: 'Sentinels' | 'Dashboards') => main(page).getByRole('tablist', { name: 'Show', exact: true }).getByRole('tab', { name: what }).click();
/** ⌘K › Go to Sentinel Chat: the chat about all of them, beside the page. */
async function ask(page: Page): Promise<void> {
  await page.keyboard.press('Meta+k');
  await page.keyboard.type('Go to Sentinel Chat');
  await page.keyboard.press('Enter');
  await expect(main(page).getByRole('complementary', { name: 'Ask Sentinel' })).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test('Sentinel opens on the dashboard you looked at last, with what needs you above it', async ({ page }) => {
  await page.goto('/');
  await place(page).click();
  const dashboard = main(page).getByRole('region', { name: 'Dashboard' });
  await expect(dashboard.getByRole('button', { name: 'Dashboard: Overview' })).toBeVisible({ timeout: 20_000 });
  await expect(main(page).getByRole('region', { name: 'Needs you' }).getByRole('button', { name: 'Merge', exact: true })).toBeVisible();
  await expect(main(page).getByRole('complementary', { name: 'Ask Sentinel' })).toHaveCount(0);
  await sidebar(page).locator('[data-dashboard-row]').filter({ hasText: 'Revenue' }).click();
  await expect(dashboard.getByRole('button', { name: 'Dashboard: Revenue' })).toBeVisible();
  await sidebar(page).getByRole('group', { name: 'Places' }).getByRole('button', { name: /^Chats/ }).click();
  await place(page).click();
  await expect(dashboard.getByRole('button', { name: 'Dashboard: Revenue' })).toBeVisible();
  // After a restart too.
  await page.goto('/');
  await sidebar(page).getByRole('group', { name: 'Places' }).getByRole('button', { name: /^Chats/ }).click();
  await place(page).click();
  await expect(dashboard.getByRole('button', { name: 'Dashboard: Revenue' })).toBeVisible();
  // Tabs, from the keyboard too: the arrows go between them.
  const tab = (name: string) => main(page).getByRole('tablist', { name: 'Show', exact: true }).getByRole('tab', { name });
  await tab('Dashboards').focus();
  await page.keyboard.press('ArrowRight');
  await expect(tab('Sentinels')).toBeFocused();
  await expect(main(page).getByRole('region', { name: 'Watching' })).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(dashboard.getByRole('button', { name: 'Dashboard: Revenue' })).toBeVisible();
  // A mark beside its name opens the sentinel that fills it; the sidebar's All Sentinels, the list.
  await dashboard.getByRole('group', { name: 'Filled by' }).getByRole('button', { name: /^Stripe revenue/ }).click();
  await expect(main(page).getByRole('textbox', { name: 'Name', exact: true })).not.toHaveValue('');
  await expect(main(page).getByRole('textbox', { name: 'What it does' })).toHaveValue('Stripe revenue');
  await sidebar(page).locator('[data-all-sentinels]').click();
  await expect(main(page).getByRole('region', { name: 'Watching' })).toBeVisible();
  // The day's strip: a mark opens its run.
  await main(page).getByRole('region', { name: /^The last 24 hours/ }).getByRole('button', { name: /^Stripe revenue · .* · Done/ }).last().click();
  await expect(main(page).locator('[data-run-page]')).toBeVisible();
});

test('two views: Sentinels has every one, who waits for you first; Dashboards has only tiles', async ({ page }) => {
  await openSentinel(page);
  const needs = main(page).getByRole('list', { name: 'Needs you' });
  await expect(needs.locator('[data-need="merge"]').getByRole('button', { name: 'Merge', exact: true })).toBeVisible();
  await expect(needs.locator('[data-need="failing"]')).toHaveCount(1);
  const watching = main(page).getByRole('region', { name: 'Watching' });
  await expect(watching.locator('[data-sentinel]')).toHaveCount(11);
  await expect(main(page).locator('[data-tile]')).toHaveCount(0);
  // In no factory, nothing here says there are any.
  await expect(main(page)).not.toContainText(/factor(y|ies)/i);
  await expect(main(page).getByRole('switch', { name: /^Keep them going/ })).toHaveCount(0);
  await expect(inPod(page, 'Morning brief')).toContainText('3 commits landed');
  // One with a question has it there, with its answers.
  await expect(inPod(page, 'Stripe revenue').getByRole('button', { name: 'Show Me Who' })).toBeVisible();
  await shoot(page, 'page');
  await show(page, 'Dashboards');
  const dashboard = main(page).getByRole('region', { name: 'Dashboard' });
  await expect(dashboard.locator('[data-tile]').first()).toBeVisible();
  await expect(dashboard.getByRole('button', { name: 'Dashboard: Overview' })).toBeVisible();
  await expect(main(page).locator('[data-sentinel]')).toHaveCount(0);
  // Its row in the sidebar opens another one.
  await sidebar(page).locator('[data-dashboard-row]').filter({ hasText: 'Ops' }).click();
  await expect(dashboard.getByRole('button', { name: 'Dashboard: Ops' })).toBeVisible();
  await shoot(page, 'dashboards');
  await sidebar(page).locator('[data-dashboard-row]').filter({ hasText: 'Overview' }).click();
  await show(page, 'Sentinels');
  await expect(watching).toBeVisible();
});

test('the project dropdown lists only projects with sentinels; Find filters', async ({ page }) => {
  await openSentinel(page);
  await main(page).getByRole('button', { name: /^Project: All projects/ }).click();
  const menu = page.getByRole('menu', { name: 'Project' });
  await expect(menu.getByRole('menuitemcheckbox').or(menu.getByRole('menuitem'))).toHaveCount(4);
  await menu.getByText('landing').click();
  const watching = main(page).getByRole('region', { name: 'Watching' });
  await expect(watching.locator('[data-sentinel]')).toHaveCount(3);
  await main(page).getByRole('button', { name: /^Project: landing/ }).click();
  await page.getByRole('menu', { name: 'Project' }).getByText('All projects').click();
  await main(page).getByRole('textbox', { name: 'Find a sentinel' }).fill('brief');
  await expect(watching.locator('[data-sentinel]')).toHaveCount(1);
});

test('Ask Sentinel docks beside the page once you ask; × closes it until you ask again', async ({ page }) => {
  await openSentinel(page);
  const panel = main(page).getByRole('complementary', { name: 'Ask Sentinel' });
  await expect(panel).toHaveCount(0);
  await ask(page);
  await expect(panel.locator('[data-sentinel-chat]')).toContainText('What did my sentinels find this week?');
  // It reads as your agent, whatever the panel's width.
  await expect(panel.getByText('Your Agent', { exact: true })).toBeVisible();
  // The page stays beside it.
  await expect(main(page).getByRole('region', { name: 'Watching' })).toBeVisible();
  await shoot(page, 'ask');
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(panel).toHaveCount(0);
  // Closed, it stays closed when you come back.
  await sidebar(page).getByRole('group', { name: 'Places' }).getByRole('button', { name: /^Chats/ }).click();
  await place(page).click();
  await expect(main(page).getByRole('region', { name: 'Dashboard' })).toBeVisible();
  await expect(panel).toHaveCount(0);
  await ask(page);
});

test('Ask Sentinel’s panel is resized by its edge, and its message box stays on one line', async ({ page }) => {
  await openSentinel(page);
  const panel = main(page).getByRole('complementary', { name: 'Ask Sentinel' });
  await ask(page);
  await expect(panel).toBeVisible();
  // It slid in: measured once it's there.
  await panel.evaluate((el) => Promise.allSettled(el.getAnimations({ subtree: true }).map((x) => x.finished)));
  // Narrow, the box's bar keeps one line: no chip wraps, nothing runs off the edge.
  const bar = panel.getByRole('button', { name: 'Agent, model and effort' }).locator('..');
  const fits = async (): Promise<void> => {
    const b = (await bar.boundingBox())!;
    const p = (await panel.boundingBox())!;
    const send = (await panel.getByRole('button', { name: 'Send' }).boundingBox())!;
    expect(b.height).toBeLessThan(40);
    expect(send.x + send.width).toBeLessThanOrEqual(p.x + p.width - 8);
  };
  await fits();
  const edge = panel.getByRole('separator', { name: 'Resize Ask Sentinel' });
  const before = (await panel.boundingBox())!.width;
  const e = (await edge.boundingBox())!;
  await page.mouse.move(e.x + e.width / 2, e.y + 200);
  await page.mouse.down();
  await page.mouse.move(e.x - 120, e.y + 200, { steps: 6 });
  await page.mouse.up();
  const wider = (await panel.boundingBox())!.width;
  expect(wider).toBeGreaterThan(before + 100);
  await shoot(page, 'ask-wide');
  // Kept: it comes back at that width.
  await panel.getByRole('button', { name: 'Close' }).click();
  await ask(page);
  await panel.evaluate((el) => Promise.allSettled(el.getAnimations({ subtree: true }).map((x) => x.finished)));
  expect(Math.abs((await panel.boundingBox())!.width - wider)).toBeLessThan(2);
  // Narrowest, it still fits.
  const e2 = (await edge.boundingBox())!;
  await page.mouse.move(e2.x + e2.width / 2, e2.y + 200);
  await page.mouse.down();
  await page.mouse.move(e2.x + 600, e2.y + 200, { steps: 6 });
  await page.mouse.up();
  expect((await panel.boundingBox())!.width).toBeLessThan(330);
  await fits();
  await shoot(page, 'ask-narrow');
  // Double-click: back to its usual width.
  await edge.dblclick();
  expect(Math.abs((await panel.boundingBox())!.width - 380)).toBeLessThan(2);
});

test('a new chat shows what your agent builds: dashboards, watchers and pipelines, each with examples', async ({ page }) => {
  await openSentinel(page);
  const panel = main(page).getByRole('complementary', { name: 'Ask Sentinel' });
  await ask(page);
  await panel.getByRole('button', { name: 'New Chat' }).click();
  const starts = panel.getByTestId('sentinel-starts');
  await expect(starts).toBeVisible();
  const kinds = starts.getByRole('radiogroup', { name: 'What your agent can make' });
  await expect(kinds).toContainText('Dashboards');
  await expect(kinds).toContainText('Watchers');
  await expect(kinds).toContainText('Pipelines');
  await expect(starts.getByRole('group', { name: 'Dashboards to ask for' }).getByRole('button')).toHaveCount(3);
  await expect(starts.getByRole('group', { name: 'Or let it look first' }).getByRole('button').first()).toHaveText('Suggest Some for Me');
  await panel.evaluate((el) => Promise.allSettled(el.getAnimations({ subtree: true }).map((x) => x.finished)));
  await shoot(page, 'ask-new');
  await kinds.getByRole('radio', { name: 'Pipelines' }).click();
  const pipelines = starts.getByRole('group', { name: 'Pipelines to ask for' });
  await expect(pipelines).toContainText('Review Each Pull Request');
  // A tap sends it, as if you'd typed it.
  await pipelines.getByRole('button', { name: 'Review Each Pull Request' }).click();
  await expect(panel.locator('[data-sentinel-chat]')).toContainText('When a pull request opens, have the agent review it');
  await expect(starts).toHaveCount(0);
});

test('a tile takes another shape by dragging its corner', async ({ page }) => {
  await openSentinel(page);
  await show(page, 'Dashboards');
  const glance = main(page).getByRole('region', { name: 'Dashboard' });
  const tile = glance.locator('[data-tile][data-kind="number"]').first();
  await expect(tile).toHaveAttribute('data-w', '1');
  await tile.hover();
  const corner = tile.getByRole('separator');
  const box = (await corner.boundingBox())!;
  const tileBox = (await tile.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + tileBox.width * 1.1, box.y + 4, { steps: 6 });
  await expect(tile).toHaveAttribute('data-sizing', '');
  // Like a widget: it takes the size as you drag, and the tiles around make room.
  await expect(tile).toHaveAttribute('data-w', '2');
  await page.screenshot({ path: path.join(shots, 'home-resizing.png') });
  await page.mouse.up();
  await expect(tile).toHaveAttribute('data-w', '2');
  // Bigger still, a number shows how it got here.
  await tile.hover();
  const again = (await tile.getByRole('separator').boundingBox())!;
  await page.mouse.move(again.x + again.width / 2, again.y + again.height / 2);
  await page.mouse.down();
  await page.mouse.move(again.x + tileBox.width * 1.2, again.y + 4, { steps: 6 });
  await page.mouse.up();
  await expect(tile).toHaveAttribute('data-w', '3');
  // Wide, the number has its chart beside it; the sparkline steps aside.
  await expect(tile.locator('[data-look="chart"] [data-fits] svg').first()).toBeVisible();
  // A long value ("TRY 8,226") shows whole beside its chart: it shrinks to its column, never cut off.
  const clipped = await tile.locator('[data-value]').evaluate(async (el) => {
    (el as HTMLElement).style.setProperty('--chars', '9');
    el.firstChild!.textContent = 'TRY 8,226';
    await new Promise((r) => setTimeout(r, 400));
    return el.getBoundingClientRect().right - el.parentElement!.parentElement!.getBoundingClientRect().right;
  });
  expect(clipped).toBeLessThanOrEqual(0);
  await shoot(page, 'resized');
});

test('a tile is moved by dragging it; Escape puts it back', async ({ page }) => {
  await openSentinel(page);
  await show(page, 'Dashboards');
  const glance = main(page).getByRole('region', { name: 'Dashboard' });
  const tiles = glance.locator('[data-tile][data-kind="number"]');
  const first = (await tiles.nth(0).getAttribute('data-tile'))!;
  const second = (await tiles.nth(1).getAttribute('data-tile'))!;
  const tile = (id: string) => glance.locator(`[data-tile="${id}"]`);
  // Where a tile sits on the board's grid (its column and row, from 1).
  const spot = (id: string) => tile(id).evaluate((el) => `${getComputedStyle(el).gridColumnStart}:${getComputedStyle(el).gridRowStart}`);
  const from = await spot(first);
  const there = await spot(second);
  await tile(first).scrollIntoViewIfNeeded();
  const a = (await tile(first).boundingBox())!;
  const b = (await tile(second).boundingBox())!;
  // Held where it grabbed it, its corner over the second's corner. Escape: nothing moves.
  await page.mouse.move(a.x + a.width / 2, a.y + a.height - 14);
  await page.mouse.down();
  await page.mouse.move(b.x + a.width / 2, b.y + a.height - 14, { steps: 8 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect.poll(() => spot(first)).toBe(from);
  await expect.poll(() => spot(second)).toBe(there);
  // Dropped on the second's spot, it takes that spot, and the second makes room somewhere else.
  await page.mouse.move(a.x + a.width / 2, a.y + a.height - 14);
  await page.mouse.down();
  await page.mouse.move(b.x + a.width / 2, b.y + a.height - 14, { steps: 8 });
  await page.screenshot({ path: path.join(shots, 'home-moving.png') });
  await page.mouse.up();
  await expect.poll(() => spot(first)).toBe(there);
  await expect.poll(() => spot(second)).not.toBe(there);
  // It stays there: the board saved it.
  await openSentinel(page);
  await show(page, 'Dashboards');
  await expect.poll(() => spot(first)).toBe(there);
});

test('tiles show who fills them, and carry their project’s colour', async ({ page }) => {
  await openSentinel(page);
  await show(page, 'Dashboards');
  const glance = main(page).getByRole('region', { name: 'Dashboard' });
  await expect(glance.locator('[data-tile][data-kind="number"]').first().getByRole('button', { name: /^Filled by / })).toBeVisible();
  // Each tile carries its project's colour; its ⋯ › More changes it for the project's tiles.
  const revenue = glance.locator('[data-tile][data-kind="number"]').filter({ hasText: 'Revenue' }).first();
  await expect(revenue).toHaveAttribute('data-tinted', '');
  await revenue.hover();
  await revenue.getByRole('button', { name: /^More for / }).click();
  await page.getByRole('menuitem', { name: 'More', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('menuitem', { name: 'No tint' }).focus();
  await page.keyboard.press('Enter');
  await expect(revenue).not.toHaveAttribute('data-tinted', '');
  await revenue.hover();
  await revenue.getByRole('button', { name: /^More for / }).click();
  await page.getByRole('menuitem', { name: 'More', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('menuitem', { name: 'Tint from its icon' }).focus();
  await page.keyboard.press('Enter');
  await expect(revenue).toHaveAttribute('data-tinted', '');
  await shoot(page, 'tinted');
});

test('nobody yet: say what you want and the first one takes it; ideas, and every recipe a tap away', async ({ page }) => {
  await openSentinel(page);
  const all = main(page).locator('[data-sentinel]');
  // Delete every sentinel, one by one, from its menu.
  for (let left = await all.count(); left > 0; left = await all.count()) {
    await all.first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete…' }).click();
    await page.getByRole('button', { name: 'Delete Sentinel' }).click();
    await expect(all).toHaveCount(left - 1, { timeout: 10_000 });
  }
  const first = main(page).getByTestId('sentinel-first');
  await expect(first).toContainText('Someone to keep an eye on things');
  await shoot(page, 'first');
  // Every recipe is one tap away.
  await first.getByRole('button', { name: 'Every recipe' }).click();
  await expect(page.getByRole('dialog', { name: 'New Sentinel' }).locator('[data-recipe="morning-brief"]')).toBeVisible();
  await page.keyboard.press('Escape');
  // Suggest some for me: your agent looks first, in the middle of the page, with the way back to it.
  await first.getByRole('button', { name: 'Suggest some for me' }).click();
  const chat = main(page).getByTestId('sentinel-first-chat');
  await expect(chat).toContainText('suggest three helpers');
  await chat.getByRole('button', { name: 'Close' }).click();
  await expect(first.getByRole('button', { name: 'Back to your conversation' })).toBeVisible();
  // A first job: it is made, and answers in its own chat.
  await first.getByRole('button', { name: 'A morning brief' }).click();
  await first.getByRole('button', { name: 'Make It' }).click();
  await expect(main(page).getByText(/^Got it\./)).toBeVisible({ timeout: 30_000 });
  await expect(main(page).getByTestId('sentinel-asleep')).toBeVisible();
});
