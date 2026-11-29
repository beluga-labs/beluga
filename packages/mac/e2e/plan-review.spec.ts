import { expect, test, type Page } from './fixtures.js';

/**
 * A plan waiting for approval: what you type is what to change in it, so the box says so. It shows
 * "Plan Review" and one "Send Changes" button, never Steer or Queue (the turn waits on you, it isn't
 * working). The demo's Claude in Plan First proposes a plan and revises it from what you say (src/agent/mock.ts).
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('main textarea:not(.xterm-helper-textarea)').last();
const shot = (name: string): string => `../../.beluga/scratch/${name}`;

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
});

test('while a plan waits, the box sends changes to it, not a steer or a queue', async ({ page }) => {
  const row = sidebar(page).getByRole('button', { name: 'add-auth', exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await row.click();
  await composer(page).press('Shift+Tab');
  await expect(page.getByRole('button', { name: 'Mode: Plan First' })).toBeVisible();
  await composer(page).fill('Add login to the API');
  await composer(page).press('Enter');
  await expect(page.getByRole('button', { name: 'Approve plan' })).toBeVisible({ timeout: 20_000 });

  await expect(page.getByRole('status').filter({ hasText: 'Plan Review' })).toContainText('changes to the plan');
  await expect(composer(page)).toHaveAttribute('placeholder', /what to change in the plan/);
  await composer(page).fill('Use signed cookies');
  await expect(page.getByRole('button', { name: 'Send Changes' })).toBeEnabled();
  await expect(page.getByRole('group', { name: /is working/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^(Steer|Queue)$/ })).toHaveCount(0);
  await expect(page.getByText('In Plan First, messages queue.')).toHaveCount(0);
  await page.locator('main').screenshot({ path: shot('plan-review-box.png') });

  // The plan itself is in the chat, in full, set apart from the messages; the card above the box is only Approve.
  const waiting = page.locator('[data-plan-block="waiting"]');
  await expect(waiting).toContainText('Plan: add auth');
  await expect(waiting).toContainText('Waiting for you');
  await expect(waiting).toContainText('Not in this change');
  await expect(page.getByRole('button', { name: 'Read in full' })).toHaveCount(0);
  await expect(page.locator('[data-plan-card="slim"]')).toContainText('has a plan for you to review');

  // Sent: Claude takes it as the plan's changes and the card goes.
  await page.getByRole('button', { name: 'Send Changes' }).click();
  await expect(page.getByText(/revise the plan: Use signed cookies/)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Approve plan' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Send Changes' })).toHaveCount(0);
  // ...and the plan stays in the chat, with what you asked to change.
  await expect(waiting).toHaveCount(0);
  const sentBack = page.locator('[data-plan-block="changes"]');
  await expect(sentBack).toContainText('Changes asked for');
  await expect(sentBack).toContainText('Use signed cookies');
  await expect(sentBack).toContainText('Plan: add auth');
});

test('the plan you approved stays in the chat, marked approved', async ({ page }) => {
  const row = sidebar(page).getByRole('button', { name: 'add-auth', exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await row.click();
  await composer(page).press('Shift+Tab');
  await composer(page).fill('Add login to the API');
  await composer(page).press('Enter');
  await expect(page.getByRole('button', { name: 'Approve plan' })).toBeVisible({ timeout: 20_000 });
  await page.locator('[data-plan-block="waiting"]').scrollIntoViewIfNeeded();
  await page.locator('main').screenshot({ path: shot('plan-in-chat-waiting.png') });

  await page.getByRole('button', { name: 'Approve plan' }).click();
  await expect(page.getByRole('button', { name: 'Approve plan' })).toHaveCount(0);
  const approved = page.locator('[data-plan-block="approved"]');
  await expect(approved).toContainText('Approved');
  await expect(approved).toContainText('Plan: add auth');
  await expect(page.getByText(/27 tests/)).toBeVisible({ timeout: 20_000 });
  // A long plan you answered shows its start: Show all opens the rest.
  const more = approved.getByRole('button', { name: 'Show all' });
  if (await more.isVisible()) {
    await more.click();
    await expect(approved.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
  }
  await approved.scrollIntoViewIfNeeded();
  await page.locator('main').screenshot({ path: shot('plan-in-chat-approved.png') });
});
