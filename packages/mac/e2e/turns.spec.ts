import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures.js';

/**
 * Turns in the main folder (BLG-1068): a project that does without worktrees. The first task
 * takes the main folder, the next waits in line, each says so above its message box.
 */

const SHOTS = process.env.E2E_SHOTS ?? path.join(import.meta.dirname, '../../../.beluga/scratch');
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)');

async function both(page: Page, el: Locator, name: string): Promise<void> {
  await page.waitForTimeout(400);
  await el.screenshot({ path: path.join(SHOTS, `${name}-light.png`) });
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await page.waitForTimeout(300);
  await el.screenshot({ path: path.join(SHOTS, `${name}-dark.png`) });
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
}

test('tasks take turns in the main folder, one at a time', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();

  // The project does without worktrees.
  await sidebar(page).getByRole('button', { name: 'bob-api', exact: true }).first().click();
  await page.getByRole('button', { name: 'Project Settings…' }).click();
  const settings = page.getByRole('dialog', { name: 'bob-api Settings' });
  await settings.getByRole('combobox', { name: 'New worktrees' }).click();
  await page.getByRole('option', { name: /Turns in the main folder/ }).click();
  await expect(settings.getByText(/each takes its turn in the main folder/)).toBeVisible();
  await both(page, settings, 'turns-setting');
  await settings.getByRole('button', { name: 'Save' }).click();
  await expect(settings).toBeHidden();

  // The first task gets the main folder at once.
  await sidebar(page).getByRole('button', { name: 'bob-api', exact: true }).first().click();
  await composer(page).first().fill('add a health check');
  await page.getByRole('button', { name: /Create Worktree/ }).click();
  const holding = page.getByRole('note', { name: 'Has the main folder' });
  await expect(holding).toBeVisible({ timeout: 20_000 });
  await expect(holding).toContainText('on its own branch');
  await both(page, page.locator('body'), 'turns-holding');

  // The next waits in line, and says who has it.
  await sidebar(page).getByRole('button', { name: 'bob-api', exact: true }).first().click();
  await composer(page).first().fill('rate-limit the login endpoint');
  await page.getByRole('button', { name: /Create Worktree/ }).click();
  const waiting = page.getByRole('note', { name: 'Waiting for the main folder' });
  await expect(waiting).toBeVisible({ timeout: 20_000 });
  await expect(waiting).toContainText('this task is next');
  await expect(waiting.getByRole('button', { name: 'Take It Now' })).toBeVisible();
  // Waiting isn't working: no agent runs until it has the main folder.
  await expect(page.getByText('Agent working')).toHaveCount(0);
  await expect(page.getByText(/is starting…/)).toHaveCount(0);
  await both(page, page.locator('body'), 'turns-waiting');
});
