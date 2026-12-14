import { copyFileSync } from 'node:fs';
import { expect, test, type Page } from './fixtures.js';

/**
 * A video of a starter button sending its prompt, for a pull request's GIF: the message writes
 * in (chat/write-in.ts) instead of popping up. Only with GIF set to a file:
 *   GIF=/tmp/write-in.webm npm run e2e -- e2e/write-in-gif.spec.ts
 */

test.skip(!process.env.GIF, 'records a video for a GIF');
test.use({ video: { mode: 'on', size: { width: 1440, height: 900 } } });

async function daemon<T>(page: Page, fn: string, arg: unknown): Promise<T> {
  return page.evaluate(
    async ({ fn, arg }) => {
      const w = window as unknown as { __gif?: Promise<unknown> };
      w.__gif ??= import('/src/lib/boot.ts').then((m) => m.connect(m.capabilities(() => ({ ok: true, message: '' }))));
      const c = await w.__gif;
      return new Function('c', 'arg', `return (${fn})(c, arg)`)(c, arg);
    },
    { fn, arg },
  ) as Promise<T>;
}

test('a starter button writes its prompt in', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/');
  const sidebar = page.getByRole('navigation', { name: 'Sidebar' });
  await expect(sidebar).toBeVisible();
  const project = await daemon<string>(page, `(c) => c.store.getState().projects.find((p) => p.name === 'bob-api').id`, null);
  await daemon(page, `(c, { project }) => c.api.workspaces.newChat(project, 'Tour the code')`, { project });
  const show = sidebar.getByRole('button', { name: /^Show what's in bob-api/ }).first();
  if (await show.isVisible()) await show.click();
  await sidebar.locator('[data-chat-id]').filter({ has: page.getByText('Tour the code', { exact: true }) }).click();
  const starter = page.getByRole('button', { name: 'Explain This Project' });
  await expect(starter).toBeVisible();
  await page.waitForTimeout(1200);
  await starter.click();
  await page.waitForTimeout(2500);
  await page.close();
  copyFileSync((await page.video()!.path()), process.env.GIF!);
});
