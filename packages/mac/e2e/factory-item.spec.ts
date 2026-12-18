import { expect, test, type Page } from './fixtures.js';

/**
 * In a chat on a factory (BLG-1529), against the demo's build-box: Bran's Claimed add-auth is
 * watch-only with Knock; his Open webhook-retries takes a message; your own chat switches to Private;
 * the Runs With chip lists your sign-ins, the factory's own and its local model.
 */

test.describe.configure({ mode: 'serial' });

const shot = (name: string): string => `../../.beluga/scratch/factory-item/${name}.png`;
const composer = (page: Page) => page.locator('main textarea:not(.xterm-helper-textarea)');

async function joinAndOpen(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Sidebar' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'Your Computers' }).click();
  await page.getByRole('button', { name: 'Add a Computer…' }).click();
  await page.getByRole('button', { name: 'More ways to add a computer' }).click();
  await page.getByRole('menuitem', { name: 'Join a Factory…' }).click();
  await page.getByLabel('The factory’s link or code').fill('BUILDBOX2468');
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.locator('[data-factory]').getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('[data-factory-page]')).toBeVisible();
}

async function openItem(page: Page, title: string): Promise<void> {
  const fp = page.locator('[data-factory-page]');
  if (!(await fp.isVisible())) {
    await page.keyboard.press('ControlOrMeta+,');
    await page.getByRole('button', { name: 'Your Computers' }).click();
    await page.locator('[data-factory]').getByRole('button', { name: 'Open' }).click();
    await expect(fp).toBeVisible();
  }
  await fp.getByRole('button', { name: title, exact: true }).click();
  await expect(page.locator('[data-factory-owner]')).toBeVisible({ timeout: 20_000 });
}

test('Knock, an open chat, Private and Runs With', async ({ page }) => {
  test.setTimeout(120_000);
  await joinAndOpen(page);

  // Bran's Claimed worktree: watch-only, Knock.
  await openItem(page, 'add-auth');
  await expect(page.locator('[data-factory-owner]')).toContainText('Bran’s on build-box');
  const strip = page.getByRole('status', { name: 'Bran is working on this' });
  await expect(strip).toBeVisible();
  await expect(composer(page)).toHaveCount(0);
  await page.screenshot({ path: shot('01-claimed-watch-only') });
  await strip.getByRole('button', { name: 'Knock' }).click();
  await expect(strip.getByRole('button', { name: 'Knocked' })).toBeDisabled();

  // Bran's Open worktree: the box works.
  await openItem(page, 'webhook-retries');
  await expect(page.locator('[data-factory-owner]')).toContainText('Open');
  await composer(page).fill('Can I help with the retry tests?');
  await composer(page).press('Enter');
  await expect(page.getByRole('main').getByText('Can I help with the retry tests?').first()).toBeVisible();

  // Runs With beside the model: the four kinds.
  await page.locator('[data-runs-with]').click();
  for (const label of ['My Claude', /^My Codex/, 'build-box’s Claude Max', 'Qwen3 Coder on build-box']) await expect(page.getByRole('menuitem', { name: label })).toBeVisible();
  await page.screenshot({ path: shot('02-runs-with') });
  await page.keyboard.press('Escape');

  // Your own chat: Private.
  await openItem(page, 'How do deploys work?');
  const own = page.locator('[data-factory-owner]');
  await expect(own).toContainText('Yours on build-box');
  await own.getByRole('radio', { name: 'Private' }).or(own.getByRole('tab', { name: 'Private' })).click();
  await expect(own.getByRole('radio', { name: 'Private' }).or(own.getByRole('tab', { name: 'Private' }))).toHaveAttribute('aria-selected', 'true');
  await page.screenshot({ path: shot('03-own-private') });
});
