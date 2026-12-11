import { MAX_LIVE_APPS } from '../src/chat/mcp-app/live-apps.js';
import { expect, test, type Page } from './fixtures.js';
import { appStep, chatWithApps, startAppHost } from './mcp-apps-fixture.js';

/**
 * A chat with 30 MCP Apps: two turns of 15 steps each, the last two of the first turn and the
 * first 12 of the second with their text alone.
 */
const TURNS = [0, 15].map((from) => Array.from({ length: 15 }, (_, i) => appStep(from + i, from + i < 13 || from + i >= 27)));

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const app = (page: Page, i: number) => page.locator(`[data-app-step="app-${i}"]`);
const frames = (page: Page) => page.locator('[data-app-step] iframe');

let host: Awaited<ReturnType<typeof startAppHost>>;
test.beforeAll(async () => {
  host = await startAppHost();
});
test.afterAll(() => host.close());

/** The app is live, has its result and is as tall as it asked (240 px and its border): the chat is still again. */
async function drawn(page: Page, i: number, words: string): Promise<void> {
  await expect(app(page, i).frameLocator('iframe').getByText(words)).toBeVisible();
  await expect.poll(() => heightOf(page, i)).toBe(242);
}
const heightOf = async (page: Page, i: number): Promise<number> => (await app(page, i).boundingBox())!.height;

/** Opens the chat. → the steps whose app was asked for, and the most frames there ever were at once. */
async function openChat(page: Page) {
  const { asked } = await chatWithApps(page, 'new-hero', TURNS, host.url);
  await page.addInitScript(() => {
    const w = window as unknown as { mostFrames: number };
    w.mostFrames = 0;
    new MutationObserver(() => (w.mostFrames = Math.max(w.mostFrames, document.querySelectorAll('iframe').length))).observe(document, { childList: true, subtree: true });
  });
  await page.goto('/');
  const row = sidebar(page).getByRole('button', { name: 'new-hero', exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'landing' }).first().click({ position: { x: 60, y: 10 } });
  await row.click();
  for (const i of [27, 28, 29]) await drawn(page, i, `depth ${i}`);
  return { asked, mostFrames: () => page.evaluate(() => (window as unknown as { mostFrames: number }).mostFrames) };
}

/** Leaves the newest message as you would: until then, the chat goes back to it. */
async function leaveBottom(page: Page): Promise<void> {
  await page.getByText('I looked at 15 queues.').last().hover();
  // A gesture is many small moves: the chat counts the first as yours only once it has seen its wheel event.
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -40);
  await expect(page.getByRole('button', { name: 'Latest' })).toBeVisible();
}

const scrollTo = (page: Page, i: number) => app(page, i).evaluate((el) => el.scrollIntoView({ block: 'center' }));

test('opening a chat with 30 apps opens only those on the screen; scrolling opens the others, a few at a time', async ({ page }) => {
  const { asked, mostFrames } = await openChat(page);
  expect(new Set(asked).size).toBeLessThanOrEqual(MAX_LIVE_APPS);

  // One with its text alone waits for your click.
  await leaveBottom(page);
  await expect(app(page, 26).locator('iframe')).toHaveCount(0);
  await expect(app(page, 26)).toContainText('run_code');
  await app(page, 26).getByRole('button', { name: 'Show app' }).click();
  await drawn(page, 26, 'depth unknown');

  for (const i of [12, 8, 4, 0]) {
    await scrollTo(page, i);
    await drawn(page, i, `depth ${i}`);
  }
  expect(await mostFrames()).toBeLessThanOrEqual(MAX_LIVE_APPS);

  // One that gave its place away keeps its height.
  await expect(app(page, 12).locator('iframe')).toHaveCount(0);
  expect(await heightOf(page, 12)).toBe(242);
});

test('an app that opens over what you read does not move it', async ({ page }) => {
  await openChat(page);
  await leaveBottom(page);
  // The last line of app 7 shows over app 8: it opens, and grows over the edge.
  const before = await app(page, 8).evaluate((el) => {
    const chat = el.closest('[data-index]')!.parentElement!.parentElement!;
    chat.scrollTop += el.getBoundingClientRect().top - chat.getBoundingClientRect().top - 40;
    return el.getBoundingClientRect().top;
  });
  expect(await heightOf(page, 7)).toBeLessThan(200);
  await drawn(page, 7, 'depth 7');
  expect(Math.abs((await app(page, 8).boundingBox())!.y - before)).toBeLessThanOrEqual(1);
});

test('an app you type in or draw full screen keeps what it holds', async ({ page }) => {
  await openChat(page);
  const note = app(page, 29).frameLocator('iframe').getByLabel('Note');
  await note.fill('ask about the backlog');

  await app(page, 29).frameLocator('iframe').getByRole('button', { name: 'Full Screen' }).click();
  await page.getByRole('button', { name: 'Exit Full Screen' }).click();
  await expect(note).toHaveValue('ask about the backlog');

  // One whose top is out of sight comes back from full screen where it was.
  await leaveBottom(page);
  const before = await app(page, 28).evaluate((el) => {
    const chat = el.closest('[data-index]')!.parentElement!.parentElement!;
    chat.scrollTop += el.getBoundingClientRect().top - chat.getBoundingClientRect().top + 40;
    return el.getBoundingClientRect().top;
  });
  await app(page, 28).frameLocator('iframe').getByRole('button', { name: 'Full Screen' }).click();
  await page.getByRole('button', { name: 'Exit Full Screen' }).click();
  await expect.poll(() => heightOf(page, 28)).toBe(242);
  expect(Math.abs((await app(page, 28).boundingBox())!.y - before)).toBeLessThanOrEqual(1);

  // The focus in it, it stays while the ones beside it give their place away.
  await note.focus();
  for (const i of [12, 4]) await scrollTo(page, i);
  for (const i of [27, 28]) await expect(app(page, i).locator('iframe')).toHaveCount(0);
  await expect(frames(page)).toHaveCount(MAX_LIVE_APPS);
  await expect(note).toHaveValue('ask about the backlog');
});
