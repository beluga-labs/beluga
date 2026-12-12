import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Locator, type Page } from './fixtures.js';

/**
 * Let your agents search (Settings › Experimental › Your own connections, BLG-17), on the demo: a switch
 * before the search is good enough says what is missing, and Beluga proposes it in the bell once it is
 * (demo-agents/search-ready gives the demo enough calls). Screenshots go to $BELUGA_SHOTS_DIR when it's set.
 */

const shots = process.env.BELUGA_SHOTS_DIR;
const settingsOf = (page: Page): Locator => page.getByRole('dialog', { name: 'Settings' });
const shoot = async (page: Page, name: string): Promise<void> => void (shots && (await page.screenshot({ path: `${shots}/switch-${name}.png` })));

async function openExperiment(page: Page): Promise<Locator> {
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Sidebar' }).waitFor();
  await page.keyboard.press('Meta+,');
  const settings = settingsOf(page);
  await settings.getByRole('combobox', { name: 'Search settings' }).fill('your own connections');
  await page.keyboard.press('Enter');
  return settings;
}

test('says what is missing before an early switch, leaves a project out, and switches back', async ({ page }) => {
  const settings = await openExperiment(page);
  await settings.getByRole('switch', { name: 'Your own connections' }).click();
  const section = settings.getByRole('region', { name: 'Let your agents search' });
  const on = section.getByRole('switch', { name: 'Let your agents search' });
  // The demo's calls are compared first.
  await expect(settings.getByRole('meter', { name: 'Calls' })).toHaveAttribute('aria-valuetext', '54 of 100 calls');
  await on.click();
  const alert = page.getByRole('alertdialog');
  await expect(alert).toContainText('54 of 100 calls compared, 5 of 7 days');
  await shoot(page, '1-early');
  await alert.getByRole('button', { name: 'Cancel' }).click();
  await expect(on).toHaveAttribute('aria-checked', 'false');
  await on.click();
  await alert.getByRole('button', { name: 'Switch Anyway' }).click();
  await expect(on).toHaveAttribute('aria-checked', 'true');

  const project = section.getByRole('switch', { name: /^Search in / }).first();
  await project.click();
  await expect(project).toHaveAttribute('aria-checked', 'false');
  await on.click();
  await expect(on).toHaveAttribute('aria-checked', 'false');
  await expect(project).toHaveCount(0);
  await settings.getByRole('switch', { name: 'Your own connections' }).click();
});

test('proposes in the bell once the search is good enough, and a yes there switches', async ({ page }) => {
  const agents = path.join(process.env.BELUGA_HOME!, 'demo-agents');
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(path.join(agents, 'search-ready'), '');
  const settings = await openExperiment(page);
  await settings.getByRole('switch', { name: 'Your own connections' }).click();
  const section = settings.getByRole('region', { name: 'Let your agents search' });
  await expect(section.getByRole('group', { name: 'Beluga’s proposal' })).toBeVisible();
  await section.scrollIntoViewIfNeeded();
  await shoot(page, '2-proposal');
  await settings.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('button', { name: /^Notifications/ }).first().click();
  const bell = page.getByRole('dialog', { name: 'Notifications' });
  await shoot(page, '3-bell');
  await bell.getByRole('button', { name: 'Switch', exact: true }).click();
  await expect(bell.getByRole('button', { name: 'Switch', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await openExperiment(page);
  await expect(section.getByRole('switch', { name: 'Let your agents search' })).toHaveAttribute('aria-checked', 'true');
  await expect(section.getByRole('group', { name: 'Beluga’s proposal' })).toHaveCount(0);
  await section.scrollIntoViewIfNeeded();
  await shoot(page, '4-on');
  await section.getByRole('switch', { name: 'Let your agents search' }).click();
  await expect(section.getByRole('switch', { name: 'Let your agents search' })).toHaveAttribute('aria-checked', 'false');
  await expect(section.getByRole('group', { name: 'Beluga’s proposal' })).toHaveCount(0);
  await shoot(page, '5-back');
});
