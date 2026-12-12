import { expect, test, type Page } from './fixtures.js';

/**
 * A chat's plan opened full size (Open the Whole Plan) stays full size: its row opens the plan's
 * page again, even after Back took you to the chat. Open the Whole Conversation chooses the chat.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const panel = (page: Page) => page.getByRole('complementary', { name: 'Panel' });
const planTab = (page: Page) => panel(page).getByRole('tab', { name: 'Plan', exact: true });
const wholePlan = (page: Page) => page.getByRole('complementary', { name: 'Conversation' });
const box = (page: Page) => page.locator('main textarea:not(.xterm-helper-textarea)').last();

test('a plan opened full size reopens full size from its row, until you choose its conversation', async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await page.keyboard.press('Meta+,');
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const toggle = page.getByRole('switch', { name: 'Chat plans' });
  if ((await toggle.getAttribute('aria-checked')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');

  const chat = sidebar(page).getByRole('button', { name: 'How do deploys work?' });
  if (!(await chat.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await chat.click();
  await box(page).fill('Turn this into a plan');
  await box(page).press('Enter');
  await expect(planTab(page)).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 });
  await expect(panel(page).getByRole('button', { name: 'Approve Plan' })).toBeVisible({ timeout: 30_000 });
  const row = sidebar(page).locator('[data-plan-row][data-chat-row^="ws:chat-"]').filter({ hasText: /deploy/i });

  // Full size, then Back to the chat (its Plan tab): the row still opens the whole plan.
  await panel(page).getByRole('button', { name: 'Open the Whole Plan' }).click();
  await expect(wholePlan(page)).toBeVisible();
  await page.keyboard.press('Meta+[');
  await expect(planTab(page)).toHaveAttribute('aria-selected', 'true');
  await expect(wholePlan(page)).toHaveCount(0);
  await row.click();
  await expect(wholePlan(page)).toBeVisible();

  // Open the Whole Conversation chooses the chat: the row opens it there from now on.
  await page.getByRole('button', { name: 'Open the Whole Conversation' }).click();
  await expect(planTab(page)).toHaveAttribute('aria-selected', 'true');
  await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await row.click();
  await expect(planTab(page)).toHaveAttribute('aria-selected', 'true');
  await expect(wholePlan(page)).toHaveCount(0);
});
