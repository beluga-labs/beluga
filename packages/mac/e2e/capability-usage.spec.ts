import { expect, test, type Page } from './fixtures.js';

/**
 * The report on MCP servers, tools and skills in the Usage tab (BLG-3), on the demo's made-up uses
 * (src/capabilities/demo.ts) and its Claude's and scripted Codex's servers: sorted, filtered, and a
 * Codex server turned off from its suggestion. Screenshots go to $BELUGA_SHOTS_DIR when it's set.
 */

const shots = process.env.BELUGA_SHOTS_DIR;
const section = (page: Page) => page.getByRole('region', { name: 'Your tools and skills' });
/** The whole report in one picture: it's taller than the window. */
const shoot = async (page: Page, name: string): Promise<void> => {
  if (!shots) return;
  const size = page.viewportSize()!;
  await page.setViewportSize({ ...size, height: 1_900 });
  // What's above is still drawn as it comes by, so the first scroll can miss.
  await expect(async () => {
    await section(page).evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await expect(section(page)).toBeInViewport({ ratio: 1, timeout: 500 });
  }).toPass();
  await section(page).screenshot({ path: `${shots}/${name}.png` });
};
const table = (page: Page) => section(page).getByRole('table', { name: 'MCP servers, tools and skills by use' });

test('lists what your agents use, and turns a Codex server off from a suggestion', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Sidebar' }).getByRole('button', { name: 'Usage', exact: true }).click();
  const list = section(page);
  const row = (name: RegExp) => table(page).getByRole('row', { name });
  // Below the rest of the tab, it asks for nothing (asking starts your MCP servers) until it's on the screen.
  await expect(page.getByRole('region', { name: 'Your card' })).toBeVisible();
  await expect(list).not.toBeInViewport();
  await expect(list).toContainText('Counting…');
  await list.getByRole('searchbox', { name: 'Find a server, tool or skill' }).scrollIntoViewIfNeeded();
  await expect(row(/^context7.*Claude/)).toBeVisible();

  // Sorted by calls; the context estimate says it is one, and what it counts.
  await expect(list.getByRole('columnheader', { name: 'Calls' })).toHaveAttribute('aria-sort', 'descending');
  await expect(row(/^Gmail.*Claude.*≈/)).toBeVisible();
  await expect(row(/^Gmail/).getByTitle(/^An estimate: its tools’ names/)).toBeVisible();
  await expect(list).toContainText(/Claude is counted since \w+ \d+/);
  await list.getByRole('button', { name: 'Last used' }).click();
  await expect(list.getByRole('columnheader', { name: 'Last used' })).toHaveAttribute('aria-sort', 'descending');

  // Tools and skills, one agent's, and by words.
  await list.getByRole('tab', { name: 'Tools' }).click();
  await list.getByRole('searchbox', { name: 'Find a server, tool or skill' }).fill('query-docs');
  await expect(row(/^query-docs.*Claude/)).toBeVisible();
  await expect(row(/Codex/)).toHaveCount(0);
  await list.getByRole('searchbox', { name: 'Find a server, tool or skill' }).fill('');
  await list.getByRole('tab', { name: 'Skills' }).click();
  await expect(row(/^code-review.*Codex/)).toBeVisible();
  await list.getByRole('tab', { name: 'Servers' }).click();

  // What to turn off: Gmail (Claude's, so where to do it) and github (Codex's, so a button). sentry won't start, so it takes no context: no suggestion.
  const advice = list.getByRole('region', { name: 'What to turn off' });
  await expect(advice.getByRole('listitem', { name: 'Gmail, Claude' })).toContainText('disconnect it on claude.ai');
  await expect(advice.getByRole('listitem', { name: /^sentry/ })).toHaveCount(0);
  await expect(advice.getByRole('listitem', { name: 'github, Codex' })).toBeVisible({ timeout: 15_000 });
  await shoot(page, '01-capability-usage');
  await advice.getByRole('button', { name: 'Turn off github for Codex' }).click();
  await expect(advice.getByRole('listitem', { name: 'github, Codex' })).toHaveCount(0);
  await expect(row(/^github.*Turned off/)).toBeVisible({ timeout: 15_000 });
  await shoot(page, '02-capability-turned-off');
  // Three months is longer than the record: it says so, and gives no advice.
  await list.getByRole('tab', { name: '3 Months' }).click();
  await expect(list).toContainText('less than 90 days: no advice on what to turn off');
  await expect(advice).toHaveCount(0);
  await shoot(page, '03-capability-period-too-long');
});
