import { expect, test, type Page } from './fixtures.js';

/**
 * A factory's people and settings where they already are (BLG-1588), against the demo's factory
 * scene: Settings › Your Computers › build-box is its own pane (people, sign-ins, an admin's
 * controls; inviting, approving a request and changing a role work there); the factory is one row
 * under friends that opens a card; Work has a Queue view. No factory page opens anywhere.
 */

test.use({ demoScene: 'factory' });

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const shot = (name: string): string => `../../.beluga/scratch/factory-settings/${name}.png`;

async function join(page: Page): Promise<void> {
  // One demo daemon per file: a later test in it is already in build-box.
  if (await sidebar(page).locator('[data-factory-head]').first().waitFor({ timeout: 5_000 }).then(() => true, () => false)) return;
  await sidebar(page).getByRole('button', { name: /^bob, / }).click({ timeout: 30_000 });
  const card = page.locator('[data-factory-invite]').first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.getByRole('button', { name: 'Join…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Join a Factory' });
  await sheet.getByRole('button', { name: 'Join', exact: true }).click();
  await sheet.getByRole('button', { name: 'Done' }).click();
}

async function openComputers(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'Your Computers' }).click();
}

test('a factory’s people and settings in Settings, its card under friends, and Work › Queue, light and dark', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('/');
  await join(page);

  // Settings › Your Computers › build-box: its own pane.
  await openComputers(page);
  await page.locator('[data-factory]').getByRole('button', { name: 'Settings…' }).click();
  const pane = page.locator('[data-factory-settings]');
  await expect(pane).toBeVisible();
  await expect(pane.locator('[data-member]')).toHaveCount(3);

  // Approve the join request; make Mia an admin; invite from the one main action.
  await pane.locator('[data-join-request]').getByRole('button', { name: 'Approve' }).click();
  await expect(pane.locator('[data-member]')).toHaveCount(4);
  await expect(pane.locator('[data-join-request]')).toHaveCount(0);
  await pane.getByRole('button', { name: 'More for Mia' }).click();
  await page.getByRole('menuitem', { name: 'Make Admin' }).click();
  await expect(pane.locator('[data-member] [data-role="admin"]')).toHaveCount(3);
  await pane.getByRole('button', { name: 'Invite People…' }).click();
  await expect(page.getByRole('dialog', { name: /^Invite People to build-box/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    // The pane, and the list it was matched to.
    await openComputers(page);
    await page.screenshot({ path: shot(`01-your-computers-${scheme}`) });
    await page.locator('[data-factory]').getByRole('button', { name: 'Settings…' }).click();
    await expect(page.locator('[data-factory-settings]')).toBeVisible();
    await page.screenshot({ path: shot(`02-factory-pane-${scheme}`) });
    await page.getByRole('button', { name: 'Your Computers', exact: true }).last().click();
    await page.keyboard.press('Escape');

    // The factory's group's ••• under Factories (BLG-1629), and a friend's card.
    await sidebar(page).locator('[data-factory-head]').hover();
    await sidebar(page).getByRole('button', { name: 'More for build-box' }).click();
    await expect(page.getByRole('menuitem', { name: 'build-box Settings…' })).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({ path: shot(`03-factory-menu-${scheme}`) });
    await page.keyboard.press('Escape');
    await sidebar(page).getByRole('button', { name: 'mia’s profile' }).first().click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: shot(`04-friend-card-${scheme}`) });
    await page.keyboard.press('Escape');

    // Work › Queue, and Work › Plans beside it.
    await sidebar(page).getByRole('button', { name: 'Work', exact: true }).click();
    await page.getByRole('tablist', { name: 'Work' }).getByRole('tab', { name: 'Plans' }).click();
    await page.screenshot({ path: shot(`05-work-plans-${scheme}`) });
    await page.getByRole('tablist', { name: 'Work' }).getByRole('tab', { name: 'Queue' }).click();
    await expect(page.locator('[data-factory-queue] [data-queue-item]').first()).toBeVisible();
    await page.screenshot({ path: shot(`06-work-queue-${scheme}`) });
    await sidebar(page).getByRole('button', { name: /^Chats(,|$)/ }).last().click();
  }

  // Settings… from the group's ••• goes to the pane.
  await sidebar(page).locator('[data-factory-head]').hover();
  await sidebar(page).getByRole('button', { name: 'More for build-box' }).click();
  await page.getByRole('menuitem', { name: 'build-box Settings…' }).click();
  await expect(page.locator('[data-factory-settings]')).toBeVisible();
  await expect(page.locator('[data-factory-page]')).toHaveCount(0);
});

/** The factory's page (BLG-1639): Work with who made each and what runs, People, Health and Models; New Chat starts there. */
test('the factory’s page: its work with who made what, people, health and models, and New Chat on it, light and dark', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await join(page);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await openComputers(page);
    await page.locator('[data-factory]').getByRole('button', { name: 'Settings…' }).click();
    const pane = page.locator('[data-factory-settings]');
    await expect(pane.locator('[data-factory-work]').first()).toBeVisible({ timeout: 30_000 });
    await expect(pane.locator('[data-factory-work][data-mine]').first()).toContainText('Yours');
    await expect(pane.locator('[data-factory-work]').filter({ hasText: /By \w+/ }).first()).toBeVisible();
    await expect(pane.locator('[data-factory-work]').filter({ hasText: /Running (with|now)/ }).first()).toBeVisible();
    await expect(pane.locator('[data-member]').first()).toBeVisible();
    await expect(pane.locator('[data-factory-health]')).toBeVisible();
    await expect(pane.getByText('Models', { exact: true })).toBeVisible();
    await page.screenshot({ path: shot(`20-factory-page-${scheme}`), fullPage: true });
    await pane.locator('[data-factory-health]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: shot(`21-factory-page-health-models-${scheme}`) });
    // Files and Desktop (BLG-1664): where to start browsing it, and its desktop.
    await expect(pane.locator('[data-factory-files]')).toBeVisible();
    await expect(pane.locator('[data-factory-desktop]')).not.toHaveAttribute('data-factory-desktop', 'checking');
    await pane.locator('[data-factory-desktop]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: shot(`23-factory-page-files-desktop-${scheme}`) });
    await page.getByRole('button', { name: 'Your Computers', exact: true }).last().click();
    await page.keyboard.press('Escape');
  }
  // New Chat: Settings closes, a new chat whose Runs on is build-box.
  await openComputers(page);
  await page.locator('[data-factory]').getByRole('button', { name: 'Settings…' }).click();
  await page.locator('[data-factory-new-chat]').click();
  await expect(page.locator('[data-factory-settings]')).toHaveCount(0);
  await expect(page.locator('[data-runs-on]').first()).toHaveAttribute('data-runs-on', /^[0-9a-f]{16}$/);
  await expect(page.getByRole('button', { name: /^Runs on build-box/ }).first()).toBeVisible();
  await page.screenshot({ path: shot('22-new-chat-on-factory') });
});

test('a sheet opened from a factory’s pane is above Settings and takes clicks, typing and Escape', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await join(page);
  await openComputers(page);
  await page.locator('[data-factory]').getByRole('button', { name: 'Settings…' }).click();
  const pane = page.locator('[data-factory-settings]');
  await expect(pane).toBeVisible();

  await pane.getByRole('button', { name: 'Add…' }).first().click();
  const sheet = page.getByRole('dialog', { name: /Own Models$/ });
  await expect(sheet).toBeVisible();
  // Nothing (its own backdrop, Settings) sits over the sheet: the topmost element at its centre is inside it.
  const onTop = await sheet.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && el.contains(hit);
  });
  expect(onTop).toBe(true);
  // Real clicks and typing (no force): they fail if anything covers the sheet.
  const model = sheet.getByRole('textbox', { name: 'Model' });
  await model.click();
  await model.fill('qwen3-coder:30b');
  await expect(model).toBeFocused();
  await expect(model).toHaveValue('qwen3-coder:30b');
  // Escape closes only the sheet; Settings stays on the factory's pane.
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(pane).toBeVisible();
});

test('Sign Out… on your own sign-in there asks first, then the row says Sign In… again', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await join(page);
  await openComputers(page);
  await page.locator('[data-factory]').getByRole('button', { name: 'Settings…' }).click();
  const pane = page.locator('[data-factory-settings]');
  await expect(pane).toBeVisible();

  // Accounts: your own Claude there first, the factory's own below it.
  const mine = pane.locator('[data-account-row="mine:claude"]');
  await expect(mine).toContainText('Signed in as a•••@example.com');
  await mine.getByRole('button', { name: 'Sign Out…' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Sign out of your Claude on build-box?' });
  await expect(confirm).toContainText('deleted from build-box');
  await expect(confirm).toContainText('waits');
  await page.screenshot({ path: shot('07-sign-out-confirm') });
  await confirm.getByRole('button', { name: 'Sign Out', exact: true }).click();
  await expect(confirm).toHaveCount(0);
  await expect(mine).toContainText('Not signed in');
  await expect(mine.getByRole('button', { name: 'Sign In…' })).toBeVisible();
  // The factory's own is still signed in: a different account, untouched.
  await expect(pane.locator('[data-account-row="factory:claude"]')).toContainText('Signed in as o•••@example.com');
});

test('an admin sees whose account the factory’s own Claude is, and signs it out after a confirm', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await join(page);
  await openComputers(page);
  await page.locator('[data-factory]').getByRole('button', { name: 'Settings…' }).click();
  const pane = page.locator('[data-factory-settings]');
  const own = pane.locator('[data-account-row="factory:claude"]');
  await expect(own).toContainText('The factory’s own · Claude');
  await expect(own).toContainText('Signed in as o•••@example.com');
  await page.screenshot({ path: shot('08-own-sign-in-account') });

  await own.getByRole('button', { name: 'Sign Out…' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Sign out of the factory’s own Claude?' });
  await expect(confirm).toContainText('o•••@example.com is signed out on build-box');
  await confirm.getByRole('button', { name: 'Sign Out', exact: true }).click();
  await expect(own).toContainText('Not signed in');
});
