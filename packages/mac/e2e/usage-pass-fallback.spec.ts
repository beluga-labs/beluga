import { expect, test, type Page } from './fixtures.js';

/**
 * Your pass on the Usage tab where the 3D one can't be drawn (BLG-1048): a webview without WebGL
 * (Windows with no GPU it may use, a remote desktop, a virtual machine) shows the pass flat instead
 * of an empty place, with no errors. (A context the GPU takes back: e2e/usage.spec.ts.)
 */

const SHOTS = process.env.BLG_SHOTS;

async function openUsage(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Sidebar' }).getByRole('button', { name: 'Usage', exact: true }).click();
  await expect(page.getByText('in worktrees')).toBeVisible();
}

/** What the console and the page complained about (errors only). */
function errorsOf(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

// A webview without WebGL, for the whole file (launch options can't be set for a group).
test.use({ launchOptions: { args: ['--disable-webgl', '--disable-webgl2'] } });

test('your pass hangs flat in its place, flips when pressed, and nothing errors', async ({ page }) => {
  const errors = errorsOf(page);
  await openUsage(page);
  const card = page.getByRole('region', { name: 'Your card' });
  const pass = card.getByRole('button', { name: 'Your pass' });
  await expect(pass).toBeVisible();
  await expect(card.locator('canvas')).toHaveCount(0);
  // Both faces are the drawn ones, and it hangs over the left column, past the box's bottom.
  await expect(pass.locator('img')).toHaveCount(2);
  const [box, hero] = [await pass.boundingBox(), await card.boundingBox()];
  expect(box!.height).toBeGreaterThan(400);
  expect(box!.x + box!.width / 2).toBeLessThan(hero!.x + hero!.width / 2);
  expect(box!.y + box!.height).toBeGreaterThan(hero!.y + hero!.height);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/flat-pass-front.png` });
  await pass.click();
  await expect(pass).toHaveAttribute('aria-pressed', 'true');
  if (SHOTS) await page.waitForTimeout(800).then(() => page.screenshot({ path: `${SHOTS}/flat-pass-back.png` }));
  // Sharing still has its picture, and the recap's last slide its pass.
  await expect(card.getByRole('button', { name: 'Share…' })).toBeEnabled();
  await page.getByRole('button', { name: 'Play Your Recap' }).click();
  const recap = page.getByRole('dialog', { name: 'Your recap' });
  await recap.getByRole('tablist', { name: 'Slides' }).getByRole('tab').last().click();
  await expect(recap.getByText('All of which makes you')).toBeVisible();
  await expect(recap.getByRole('button', { name: 'Your pass' })).toBeVisible();
  if (SHOTS) await page.waitForTimeout(1500).then(() => page.screenshot({ path: `${SHOTS}/flat-pass-recap.png` }));
  expect(errors).toEqual([]);
});
