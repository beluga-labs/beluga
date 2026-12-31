import { expect, test, type Page } from '../../../packages/mac/e2e/fixtures.js';
import { openGroupChat, personRow, pick, termText } from '../../../packages/mac/e2e/helpers.js';

/** The app's main flow, once, as a person does it: page → daemon → agent, git, terminal and settings. */

const MESSAGE = 'Add a health check endpoint';
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)');
const panel = (page: Page) => page.getByRole('complementary', { name: 'Panel' });

test('the main flow works', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  let pictures = 0;
  /** One checked step, then its picture. */
  const step = (name: string, check: () => Promise<void>) =>
    test.step(name, async () => {
      await check();
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/smoke-${++pictures}-${name.replaceAll(' ', '-')}.png`, animations: 'disabled' });
    });

  await step('the room loads from the daemon', async () => {
    await page.goto('/');
    await expect(personRow(page, 'bob')).toBeVisible();
    await openGroupChat(page);
    await expect(page.getByText('hey! just pushed my API notes')).toBeVisible();
  });

  await step('the agent answers in a worktree', async () => {
    await openWorktree(page);
    const answers = page.locator('[data-turn="done"]');
    const before = await answers.count();
    await composer(page).fill(MESSAGE);
    await composer(page).press('Enter');
    await expect(answers).toHaveCount(before + 1, { timeout: 30_000 });
  });

  await step('the conversation is still there after a reload', async () => {
    await page.reload();
    await openWorktree(page);
    await expect(page.getByText(MESSAGE).last()).toBeVisible();
  });

  await step('the changes show the diff from git', async () => {
    await panel(page).getByRole('tab', { name: 'Changes' }).click();
    await panel(page).getByRole('option', { name: /auth\.ts/ }).click();
    await expect(panel(page).getByRole('region', { name: 'Changes in auth.ts' }).getByText('requireUser').first()).toBeVisible();
  });

  await step('the terminal runs a command', async () => {
    await page.keyboard.press('ControlOrMeta+J');
    const terminal = panel(page).getByRole('region', { name: 'Terminal' });
    await terminal.locator('.xterm').click();
    await page.keyboard.type('echo verify-$((6*7))\n');
    await expect.poll(() => termText(terminal), { timeout: 15_000 }).toContain('verify-42');
  });

  await step('a setting changes the app', async () => {
    await page.keyboard.press('ControlOrMeta+,');
    await page.getByRole('button', { name: 'Appearance' }).click();
    await pick(page, 'Appearance', 'Dark');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  });

  expect(errors, 'uncaught errors in the page').toEqual([]);
});

async function openWorktree(page: Page): Promise<void> {
  const worktree = sidebar(page).getByRole('button', { name: 'add-auth', exact: true });
  const project = sidebar(page).getByRole('button', { name: "Show what's in bob-api" }).first();
  // The project is open or closed: wait for one of the two rows, then look.
  await expect(worktree.or(project).first()).toBeVisible();
  if (!(await worktree.isVisible())) await project.click();
  await worktree.click();
  // Not the message box's placeholder: after an answer it shows a suggestion.
  await expect(page.locator('header').first()).toContainText('add-auth');
}
