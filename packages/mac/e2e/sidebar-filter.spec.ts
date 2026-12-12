import { expect, test, type Page } from './fixtures.js';

/** The sidebar's chat filter: a two-pane menu beside the search, one sentence chip per group, rows that don't pass hidden. */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });

test('the menu works from the keyboard, hides the rows that fail, and a chip takes its group off', async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  const unfold = sidebar(page).getByRole('button', { name: "Show what's in bob-api" }).first();
  if (await unfold.isVisible()) await unfold.click();
  await expect(sidebar(page).getByRole('button', { name: 'add-auth', exact: true })).toBeVisible();
  const button = sidebar(page).getByRole('button', { name: 'Filter chats', exact: true });
  await button.focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('dialog', { name: 'Filter chats' });
  // It opens on Type; → goes to its options, ↓ moves, Space ticks.
  await expect(menu.getByRole('listbox', { name: 'Filter groups' }).getByRole('option', { name: /^Type/ })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowRight');
  const types = menu.getByRole('listbox', { name: 'Type' });
  const question = types.getByRole('option', { name: /^Project question/ });
  while (!(await question.evaluate((el) => el === document.activeElement))) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await expect(question).toHaveAttribute('aria-checked', 'true');
  await expect(menu.getByRole('option', { name: /^Type/ })).toContainText('1');
  // Typing goes to the search field.
  await page.keyboard.type('work');
  await expect(menu.getByRole('textbox', { name: 'Filter types…' })).toHaveValue('work');
  await expect(types.getByRole('option')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(button.or(sidebar(page).getByRole('button', { name: 'Filter chats, 1 on' }))).toBeFocused();
  // A question asked in bob-api stays; its worktrees go, and so does a project with nothing left.
  await expect(sidebar(page).getByRole('button', { name: 'How do deploys work?', exact: true })).toBeVisible();
  await expect(sidebar(page).getByRole('button', { name: 'add-auth', exact: true })).toHaveCount(0);
  await expect(sidebar(page).getByRole('button', { name: 'landing', exact: true })).toHaveCount(0);
  const chips = sidebar(page).getByRole('group', { name: 'Filters on' });
  await expect(chips).toContainText('Type is Project question');
  // "+ Filter" opens the same menu.
  await chips.getByRole('button', { name: 'Filter', exact: true }).click();
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await chips.getByRole('button', { name: 'Remove the filter Type is Project question' }).click();
  await expect(sidebar(page).getByRole('button', { name: 'add-auth', exact: true })).toBeVisible();
  await expect(chips).toHaveCount(0);
});
