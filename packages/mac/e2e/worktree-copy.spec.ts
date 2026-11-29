import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures.js';

/**
 * How new worktrees are made (BLG-1051): a project's New worktrees setting (Automatic, Full copy,
 * Instant copy) with the sentence that says what it does there and why, and the new-worktree box's
 * Copy field for one worktree, where an instant copy can be made.
 */

const SHOTS = process.env.E2E_SHOTS ?? path.join(import.meta.dirname, '../../../.beluga/scratch');

async function both(page: Page, el: Locator, name: string): Promise<void> {
  await page.waitForTimeout(400);
  await el.screenshot({ path: path.join(SHOTS, `${name}-light.png`) });
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await page.waitForTimeout(300);
  await el.screenshot({ path: path.join(SHOTS, `${name}-dark.png`) });
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
}

test('a project picks how its worktrees are made, and says why', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto('/');
  const sidebar = page.getByRole('navigation', { name: 'Sidebar' });
  await expect(sidebar).toBeVisible();

  await sidebar.getByRole('button', { name: 'bob-api', exact: true }).first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Project Settings…' }).click();
  const sheet = page.getByRole('dialog', { name: 'bob-api Settings' });
  const field = sheet.getByRole('combobox', { name: 'New worktrees' });
  await expect(field).toBeVisible();
  // Automatic says what it does for this project: a small one gets full copies.
  await expect(sheet.getByText(/^Full copy: .* is quick to check out|can’t make instant copies|another disk/)).toBeVisible();
  await expect(sheet.getByText(/ free$/)).toBeVisible();
  await both(page, sheet, 'worktree-copy-auto');

  await field.click();
  await page.getByRole('option', { name: /^Instant copy(?! with)/ }).click();
  await expect(sheet.getByText('Will be yours').first()).toBeVisible();
  await both(page, sheet, 'worktree-copy-instant');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet).toBeHidden();

  // Opened again: it's the project's own now.
  await sidebar.getByRole('button', { name: 'bob-api', exact: true }).first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Project Settings…' }).click();
  await expect(sheet.getByRole('combobox', { name: 'New worktrees' })).toContainText('Instant copy');
  await expect(sheet.getByText('Your settings').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();

  // Its new-worktree box says this one will be an instant copy, and can make it a full one.
  await sidebar.getByRole('button', { name: 'bob-api', exact: true }).first().click();
  const copy = page.getByRole('combobox', { name: 'Copy' });
  await expect(copy).toContainText('Instant copy');
  await both(page, page.locator('body'), 'worktree-copy-box');
  await copy.click();
  await page.getByRole('option', { name: /Full copy/ }).click();
  await expect(copy).toContainText('Full copy');
});
