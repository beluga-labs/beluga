import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type Locator, type Page } from './fixtures.js';

/**
 * How well a search would do (Settings › Experimental › Your own connections, BLG-14), on the demo's
 * made-up messages and calls (src/capabilities/demo-comparison.ts): each method's numbers, the way to the
 * bar, the missed calls, and a local decision model (a fixture server) picked and compared. Screenshots go
 * to $BELUGA_SHOTS_DIR when it's set.
 */

const shots = process.env.BELUGA_SHOTS_DIR;
let model: http.Server;
let address: string;

test.beforeAll(async () => {
  // llama-server's decision endpoint, which keeps the order it is given.
  model = http.createServer((req, res) => {
    if (req.url === '/v1/models') return void res.end(JSON.stringify({ data: [{ id: 'd3-lite' }] }));
    if (req.url !== '/v1/systemone') return void res.writeHead(404).end();
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const { criteria } = (JSON.parse(body) as { questions: { tool: { criteria: Record<string, string> } } }).questions.tool;
      res.end(JSON.stringify({ answers: { tool: { probabilities: Object.fromEntries(Object.keys(criteria).map((id, i) => [id, 1 / (i + 1)])) } } }));
    });
  });
  await new Promise<void>((r) => model.listen(0, '127.0.0.1', r));
  address = `http://127.0.0.1:${(model.address() as AddressInfo).port}`;
});
test.afterAll(() => {
  model.closeAllConnections();
  model.close();
});

const settingsOf = (page: Page): Locator => page.getByRole('dialog', { name: 'Settings' });

async function search(page: Page, words: string): Promise<void> {
  await settingsOf(page).getByRole('combobox', { name: 'Search settings' }).fill(words);
  await page.keyboard.press('Enter');
}

test('shows how each method did, how far the bar is, and what was missed', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Sidebar' }).waitFor();
  await page.keyboard.press('Meta+,');
  const settings = settingsOf(page);
  const comparison = settings.getByRole('region', { name: 'How well a search would do' });
  await search(page, 'your own connections');
  await expect(comparison).toHaveCount(0);
  await settings.getByRole('switch', { name: 'Your own connections' }).click();

  const table = comparison.getByRole('table', { name: 'Search methods compared' });
  const row = (name: RegExp): Locator => table.getByRole('row', { name });
  // Method, first, in the first 5, time per search, calls.
  await expect(row(/^Words \(BM25\) \d+% \d+% .*ms 54$/)).toBeVisible();
  await expect(row(/^Meaning \d+% \d+% .*ms 54$/)).toBeVisible();
  await expect(row(/^Words and meaning \d+% \d+% .*ms 54$/)).toBeVisible();
  await expect(table.getByText('Best')).toHaveCount(1);

  const bar = comparison.getByRole('group', { name: 'Ready to search' });
  await expect(bar.getByRole('meter', { name: 'Calls' })).toHaveAttribute('aria-valuetext', '54 of 100 calls');
  await expect(bar.getByRole('meter', { name: 'Days' })).toHaveAttribute('aria-valuetext', '5 of 7 days');
  await expect(bar).toContainText('These numbers use your messages');

  const missed = comparison.getByRole('list', { name: 'Missed calls' }).getByRole('listitem');
  await expect(missed.first()).toContainText(/\d+ of \d+|Not found/);
  await expect(missed.first()).toContainText('Above it:');
  await expect(comparison).toContainText('6 calls can’t be compared');
  await expect(comparison).toContainText('sentry 6');

  // What agents searched with is counted apart.
  await comparison.getByRole('tab', { name: 'Agents’ searches' }).click();
  await expect(row(/^Words \(BM25\) .* 3$/)).toBeVisible();
  if (shots) await comparison.screenshot({ path: `${shots}/capability-compare.png` });
});

test('compares a local decision model too, and forgets everything when it is turned off', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Sidebar' }).waitFor();
  await page.keyboard.press('Meta+,');
  const settings = settingsOf(page);
  await search(page, 'run on your own models');
  await settings.getByRole('button', { name: 'Add Endpoint' }).click();
  await settings.getByRole('textbox', { name: 'Name', exact: true }).fill('llama');
  await settings.getByRole('textbox', { name: 'Address' }).fill(address);
  await settings.getByRole('button', { name: 'Save', exact: true }).click();

  await search(page, 'local decision model');
  const comparison = settings.getByRole('region', { name: 'How well a search would do' });
  const pick = comparison.getByRole('combobox', { name: 'Local decision model' });
  await pick.click();
  await page.getByRole('option', { name: 'd3-lite (llama)' }).click();
  const table = comparison.getByRole('table', { name: 'Search methods compared' });
  await expect(table.getByRole('row', { name: /^Local model: d3-lite/ })).toBeVisible();

  const toggle = settings.getByRole('switch', { name: 'Your own connections' });
  await toggle.click();
  await expect(comparison).toHaveCount(0);
  await toggle.click();
  await expect(table.getByRole('row', { name: /^Words \(BM25\)/ })).toBeVisible();
});
