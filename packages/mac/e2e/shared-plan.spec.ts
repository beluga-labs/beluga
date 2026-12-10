import { expect, test, type Page } from './fixtures.js';
import { openWork } from './helpers.js';

/**
 * A teammate's shared plan (BLG-225), against the demo's team-plan scene (BELUGA_DEMO_SCENE=team-plan,
 * demo.ts seedDemoTeamPlan): ata's plan in bob-api, read-only. Its owner approves it, so there is no
 * Approve here: the canvas (or the list), comments, and a change suggested to a picked task.
 * SHOTS=<folder>: screenshots there.
 */

test.skip(process.env.BELUGA_DEMO_SCENE !== 'team-plan', 'needs BELUGA_DEMO_SCENE=team-plan');
test.use(process.env.SHOTS ? { deviceScaleFactor: 2 } : {});

const main = (page: Page) => page.locator('main');
const shot = async (page: Page, name: string): Promise<void> => {
  if (!process.env.SHOTS) return;
  await page.mouse.move(0, 0);
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

test('a teammate’s plan: listed under your own, drawn as a canvas, read-only with no Approve', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 860 });
  await page.goto('/');
  await openWork(page, 'Plans');
  if (!(await page.getByRole('button', { name: 'Project: bob-api' }).isVisible())) {
    await page.getByRole('button', { name: /^Project: / }).click();
    await page.getByRole('menuitem', { name: /bob-api/ }).click();
  }
  const shared = page.getByRole('region', { name: 'Plans shared by your team' });
  await expect(shared.getByRole('button', { name: /Rate limits for the public API, shared by ata/ })).toBeVisible({ timeout: 20_000 });
  await expect(shared).toContainText('Running');
  await shot(page, '01-plans-list');

  await shared.getByRole('button', { name: /Rate limits for the public API/ }).click();
  await expect(main(page).getByRole('heading', { name: 'Rate limits for the public API' })).toBeVisible();
  await expect(main(page).getByText('Read-only')).toBeVisible();
  await expect(main(page).getByRole('button', { name: /^Approve/ })).toHaveCount(0);
  // The canvas, like your own plans: its milestones as boxes.
  await expect(page.locator('.react-flow')).toBeVisible();
  await expect(page.locator('.react-flow').getByText('Limit and tell')).toBeVisible();
  await shot(page, '02-shared-canvas');

  // Pick a task: it opens beside the plan, with Suggest a Change.
  await page.locator('.react-flow').getByText('Return 429').click();
  const side = page.getByRole('complementary', { name: 'About this plan' });
  await expect(side.getByRole('region', { name: 'Return 429' })).toBeVisible();
  await side.getByRole('button', { name: 'Suggest a Change' }).click();
  await expect(side.getByRole('textbox', { name: 'Title' })).toHaveValue('Return 429');
  await shot(page, '03-shared-task-picked');

  // The list, milestone by milestone.
  await main(page).getByRole('tablist', { name: 'Show' }).getByRole('tab', { name: 'List' }).click();
  await expect(main(page).getByRole('button', { name: /Usage page/ })).toBeVisible();
  await shot(page, '04-shared-list');
});
