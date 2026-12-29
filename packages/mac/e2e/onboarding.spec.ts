import { expect, test } from './fixtures.js';

/** The first-run welcome (src/onboarding): it shows once, its settings apply, and it stays gone. */

test.use({ storageState: { cookies: [], origins: [] } });

test('a fresh install walks through the welcome once, and what it picks applies', async ({ page }) => {
  await page.goto('/');
  const welcome = page.getByRole('dialog', { name: 'Welcome to Beluga' });
  const on = (): Promise<void> => welcome.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(welcome).toBeVisible();
  // At launch it covers the window from its first frame: no fade-in for the app to show through.
  expect(await welcome.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
  await welcome.getByRole('button', { name: /Get Started/ }).click();

  // How it works: a part clicked shows that part of the task, and its Merge works.
  await welcome.getByRole('button', { name: /You check it, then merge/ }).click();
  await welcome.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(welcome.getByText('Merged into your project')).toBeVisible();
  await on();

  // Your agent (BLG-507): the first ready one is picked.
  await expect(welcome.getByRole('radio', { name: 'Claude' })).toBeChecked();
  await on();

  // How it works for you: on its own, until you say otherwise.
  await expect(welcome.getByRole('radio', { name: 'Work on its own' })).toBeChecked();
  await welcome.getByRole('radio', { name: 'Ask me first' }).click();
  await expect(welcome.getByRole('radio', { name: 'Ask me first' })).toBeChecked();
  await welcome.getByRole('radio', { name: 'Work on its own' }).click();
  await on();

  // Usage statistics (BLG-922), with a privacy notice. It shows the level chosen before, and none
  // for an install that never chose (going on with none is Off). The demo has chosen Essential unless BELUGA_DEMO_ASKS=telemetry.
  await expect(welcome.getByRole('heading', { name: 'Help make Beluga better.' })).toBeVisible();
  const unchosen = process.env.BELUGA_DEMO_ASKS === 'telemetry';
  for (const level of [/^Off/, /^On/]) await expect(welcome.getByRole('radio', { name: level })).not.toBeChecked();
  await expect(welcome.getByRole('radio', { name: /Essential/ })).toBeChecked({ checked: !unchosen });
  await expect(welcome.getByRole('button', { name: 'Privacy notice' })).toBeVisible();
  await welcome.getByRole('radio', { name: /^On/ }).check();
  await expect(welcome.getByRole('radio', { name: /^On/ })).toBeChecked();
  await welcome.getByRole('radio', { name: /Essential/ }).check();
  await on();

  await welcome.getByRole('button', { name: /Open Beluga|Look Around First/ }).click();
  await expect(welcome).toHaveCount(0);
  const mark = await page.evaluate(() => JSON.parse(localStorage.getItem('beluga.onboarding.v1') ?? '{}').how);
  expect(mark).toBe('finished');

  await page.reload();
  await expect(page.getByRole('navigation').first()).toBeVisible();
  await expect(welcome).toHaveCount(0);

  // The level picked in the welcome stands after it closes: closing sends Off only when nothing was picked here.
  await page.keyboard.press('ControlOrMeta+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('combobox', { name: 'Search settings' }).fill('usage statistics');
  await page.keyboard.press('Enter');
  await expect(settings.getByRole('combobox', { name: 'Share usage statistics' })).toContainText('Essential');
});

test('Settings › Agent offers the macOS permissions, each with its way to System Settings', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('beluga.onboarding.v1', JSON.stringify({ version: 'e2e', at: 0, how: 'finished' }));
    window.__BELUGA_PRIVACY__ = { accessibility: 'granted' };
  });
  await page.goto('/');
  test.skip(!(await page.evaluate(() => /Mac/.test(navigator.platform))), 'macOS permissions show on a Mac only');
  await page.keyboard.press('ControlOrMeta+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('combobox', { name: 'Search settings' }).fill('screen recording');
  await page.keyboard.press('Enter');
  await expect(settings.getByRole('button', { name: 'Change…' })).toHaveCount(1);
  await settings.getByRole('button', { name: 'Allow…' }).first().click();
  await expect.poll(() => page.evaluate(() => window.__BELUGA_PRIVACY_CALLS__ ?? [])).toEqual(['screen']);
});
