import { expect, test, type Page } from './fixtures.js';

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });

/** "@" typed in the middle of the words opens the list there too, and what's picked goes in there. */

test('an @ typed in the middle of a message offers mentions and fills one in where it was typed', async ({ page }) => {
  await page.goto('/');
  const row = sidebar(page).getByRole('button', { name: 'new-hero', exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'landing' }).first().click({ position: { x: 60, y: 10 } });
  await sidebar(page).getByRole('button', { name: 'new-hero', exact: true }).click();
  const box = page.locator('main textarea').last();
  const list = page.getByRole('listbox', { name: 'Suggestions' });

  await box.fill('ask  about the login');
  // The caret between the two spaces, then "@cl" typed there.
  await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(4, 4));
  await box.pressSequentially('@cl');
  await expect(box).toHaveValue('ask @cl about the login');
  await expect(list.getByRole('option', { name: /^@claude\b/ }).first()).toBeVisible();
  if (process.env.BELUGA_SHOTS) await page.screenshot({ path: `${process.env.BELUGA_SHOTS}/01-mid-text-list.png` });

  await page.keyboard.press('Tab');
  await expect(box).toHaveValue('ask @claude about the login');
  await expect(list).toHaveCount(0);
  // The caret right after the mention and its space, so typing goes on there.
  await expect.poll(() => box.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe('ask @claude '.length);
  if (process.env.BELUGA_SHOTS) await page.screenshot({ path: `${process.env.BELUGA_SHOTS}/02-mid-text-picked.png` });

  // Moving the caret back onto it by hand opens nothing (Return stays Send).
  await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(11, 11));
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowRight');
  await expect(list).toHaveCount(0);
});
