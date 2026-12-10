import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';
import { termText } from './helpers.js';

/** Select text in a terminal and Add to Chat puts it in the message box as a code block (BLG-1236). */

const SHOTS = process.env.E2E_SHOTS ?? path.join(import.meta.dirname, '../../../.beluga/scratch');
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)');

test('a terminal selection goes into the chat as a code block', async ({ page }) => {
  await page.goto('/');
  const row = sidebar(page).getByRole('button', { name: 'add-auth', exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await row.click();
  await expect(composer(page)).toHaveAttribute('placeholder', /add-auth/);
  await page.keyboard.press('Meta+J');
  const term = page.getByRole('complementary', { name: 'Panel' }).getByRole('region', { name: 'Terminal' });
  await expect(term).toBeVisible();
  await term.locator('.xterm').click();
  await page.keyboard.type("clear; printf 'FAIL tests/auth.test.ts\\n  TypeError: token is undefined\\n    at verify (src/auth.ts:42:9)\\n'\n");
  await expect.poll(() => termText(term), { timeout: 15_000 }).toContain('at verify');

  // Drag across the three lines of the error.
  const screen = (await term.locator('.xterm-screen').boundingBox())!;
  const rows = await page.evaluate(() => Object.values((window as unknown as { __belugaTerms: Record<string, { element?: Element; rows: number }> }).__belugaTerms).find((t) => t.element?.closest('[aria-label="Terminal"]'))!.rows);
  const rowH = screen.height / rows;
  const lines = await termText(term);
  const first = lines.split('\n').findIndex((l) => l.startsWith('FAIL'));
  const top = screen.y + rowH * (first + 0.5);
  await page.mouse.move(screen.x + 2, top);
  await page.mouse.down();
  await page.mouse.move(screen.x + 300, top + rowH * 2, { steps: 8 });
  await page.mouse.up();

  const bar = page.getByRole('toolbar', { name: 'Selected text' });
  await expect(bar.getByRole('button', { name: 'Add to Chat' })).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, 'term-add-01-bar.png') });

  await bar.getByRole('button', { name: 'Add to Chat' }).click();
  await expect(bar).toBeHidden();
  await expect(composer(page)).toHaveValue(/^```\nFAIL tests\/auth\.test\.ts\n {2}TypeError: token is undefined\n {4}at verify/);
  await composer(page).pressSequentially('why does this fail?');
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, 'term-add-02-chat.png') });
});
