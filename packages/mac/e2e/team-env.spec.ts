import { expect, test, type Page } from './fixtures.js';

/**
 * A teamed project's env (BLG-1071), against the demo's team scene (BELUGA_DEMO_SCENE=team,
 * core/team/demo.ts): bob's Mac lacks keys your bob-api has and asks for them by name (a row in
 * the project's Environment, the bell), and yours asks his for the SENTRY_DSN it lacks (he sends
 * it). SHOTS=<folder>: screenshots there.
 */

test.describe.configure({ mode: 'serial' });
test.skip(process.env.BELUGA_DEMO_SCENE !== 'team', 'needs BELUGA_DEMO_SCENE=team');
test.use(process.env.SHOTS ? { deviceScaleFactor: 2 } : {});

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const shot = async (page: Page, name: string, el?: ReturnType<Page['locator']>): Promise<void> => {
  if (!process.env.SHOTS) return;
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  await (el ?? page).screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

/** A second connection to the demo daemon from the page, for reading where bob-api lives. */
async function daemon<T>(page: Page, fn: string): Promise<T> {
  return page.evaluate(async (fn) => {
    const w = window as unknown as { __teamEnv?: Promise<unknown> };
    w.__teamEnv ??= import('/src/lib/boot.ts').then((m) => m.connect(m.capabilities(() => ({ ok: true, message: '' }))));
    return new Function('c', `return (${fn})(c)`)(await w.__teamEnv);
  }, fn) as Promise<T>;
}

test('a teammate asks for the keys their Mac lacks; yours asks for what it lacks', async ({ page }) => {
  test.setTimeout(150_000);
  const { readFileSync, writeFileSync } = await import('node:fs');
  const path = await import('node:path');
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  const root = await daemon<string>(page, `(c) => c.store.getState().projects.find((p) => p.name === 'bob-api').root`);
  writeFileSync(path.join(root, '.env'), 'STRIPE_KEY=sk_test_demo_123\nDATABASE_URL=postgres://localhost/api\nOPENAI_API_KEY=sk-demo\n');
  const card = sidebar(page).getByRole('group', { name: 'Talk with friends' });
  if (await card.isVisible()) await card.getByRole('button', { name: 'Turn On' }).click();
  await sidebar(page).getByRole('button', { name: 'bob-api', exact: true }).first().click();
  await page.getByRole('button', { name: 'Team Up' }).first().click({ timeout: 60_000 });

  // bob's ask, names only, and yours waiting on him.
  const ask = page.getByRole('status', { name: /bob asks for 3 keys from \.env/ });
  await expect(ask).toBeVisible({ timeout: 40_000 });
  const env = page.locator('section').filter({ has: ask }).first();
  await shot(page, '01-project-page');
  await expect(page.getByRole('status', { name: 'Asked bob for env keys' })).toBeVisible();
  await shot(page, '02-environment-section', env);
  await ask.getByRole('button', { name: 'More for sending env keys' }).click();
  await shot(page, '03-more-menu', env);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /Notifications|Bell/i }).first().click();
  await shot(page, '04-bell');
  await page.keyboard.press('Escape');

  // bob sends the DSN: it's in your .env, and the waiting line goes.
  await expect(page.getByRole('status', { name: 'Asked bob for env keys' })).toBeHidden({ timeout: 20_000 });
  expect(readFileSync(path.join(root, '.env'), 'utf8')).toContain('SENTRY_DSN=https://demo@o1.ingest.sentry.io/42');

  // Always for This Team: sent, and the line to take it back.
  await ask.getByRole('button', { name: 'More for sending env keys' }).click();
  await page.getByRole('menuitem', { name: /Always for This Team/ }).click();
  await expect(page.getByText('Sent 3 keys to bob')).toBeVisible();
  const always = page.getByRole('status', { name: 'Env keys go to teammates without asking' });
  await expect(always).toBeVisible();
  await shot(page, '05-always-on', page.locator('section').filter({ has: always }).first());
  await always.getByRole('button', { name: 'Ask Each Time' }).click();
  await expect(always).toBeHidden();
});
