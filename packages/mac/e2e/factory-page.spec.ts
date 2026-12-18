import { expect, test, type Page } from './fixtures.js';

/**
 * The factory's page (BLG-1528) against the demo: joined with the code from Settings › Your Computers ›
 * Add a Computer › •••, opened from Settings, it shows all three members' chats with their owners,
 * the queue with four items, and an admin invites a friend and approves Zoe's waiting request.
 */

test.describe.configure({ mode: 'serial' });

const shot = (name: string): string => `../../.beluga/scratch/factory-page/${name}.png`;

async function joinWithCode(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'Your Computers' }).click();
  await page.getByRole('button', { name: 'Add a Computer…' }).click();
  await page.getByRole('button', { name: 'More ways to add a computer' }).click();
  await page.getByRole('menuitem', { name: 'Join a Factory…' }).click();
  await page.getByLabel('The factory’s link or code').fill('buil-dbox-2468');
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(page.getByText('Sign In There')).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();
}

test('the page shows everyone’s chats, the queue, and People for an admin', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Sidebar' })).toBeVisible();
  await joinWithCode(page);
  const row = page.locator('[data-factory]');
  await expect(row).toContainText('build-box', { timeout: 15_000 });
  await row.getByRole('button', { name: 'Open' }).click();

  const fp = page.locator('[data-factory-page]');
  await expect(fp).toBeVisible();
  // Chats: all three members', each with its owner.
  const chats = fp.getByRole('list', { name: 'chats' });
  await expect(chats).toContainText('Why is the deploy slow?');
  await expect(chats).toContainText('You · bob-api');
  await expect(chats).toContainText('webhook-retries');
  await expect(chats).toContainText('Bran · bob-api');
  await expect(chats).toContainText('Landing copy review');
  await expect(chats).toContainText('Mia · landing');
  await expect(chats.locator('[data-factory-item="wt-fac70000-0002"]')).toContainText('Claimed');
  await page.screenshot({ path: shot('01-chats') });

  // Queue: one running, three waiting in their places.
  await fp.getByRole('tab', { name: /^Queue/ }).click();
  await expect(fp.locator('[data-queue-item]')).toHaveCount(4);
  await expect(fp.getByRole('list', { name: 'Waiting' }).locator('[data-queue-item]')).toHaveCount(3);
  await expect(fp.locator('[data-queue-item="q-1"]')).toContainText('build-box’s Claude Max');
  await page.screenshot({ path: shot('02-queue') });

  // People: invite bob, then approve Zoe.
  await fp.getByRole('tab', { name: /^People/ }).click();
  await expect(fp.getByRole('list', { name: 'Members' }).locator('[data-member]')).toHaveCount(3);
  await fp.getByRole('button', { name: 'Invite People…' }).click();
  const sheet = page.getByRole('dialog', { name: /Invite People to build-box/ });
  await expect(sheet.getByLabel('Invite code')).toHaveText('BUILDBOX2468');
  await sheet.getByRole('combobox', { name: 'Add a friend' }).click();
  await page.getByRole('option', { name: /^bob/ }).first().click();
  await page.screenshot({ path: shot('03-invite') });
  await sheet.getByRole('button', { name: 'Invite', exact: true }).click();
  await expect(sheet).toBeHidden();
  await fp.locator('[data-join-request]').getByRole('button', { name: 'Approve' }).click();
  await expect(fp.locator('[data-join-request]')).toHaveCount(0);
  await expect(fp.getByRole('list', { name: 'Members' }).locator('[data-member]')).toHaveCount(4);
  await page.screenshot({ path: shot('04-people') });
});
