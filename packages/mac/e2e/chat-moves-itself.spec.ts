import { SocketClient } from '../../../src/ipc/socket-client.js';
import { expect, test, type Page } from './fixtures.js';
import { showChats } from './helpers.js';

/**
 * A chat with no project moves itself into a worktree of the project it needs to change: the same
 * chat (its history stays), now listed under that project, with one line that says so. Asking where
 * when the project isn't clear is a Beluga card. BELUGA_SHOTS_DIR=<folder> saves screenshots.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });

/** The chat a message of yours went to (startChat answers nothing over the socket). */
async function chatOf(client: SocketClient, text: string): Promise<string> {
  let id = '';
  await expect.poll(() => (id = client.store.getState().log.find((l) => l.type === 'chat' && l.text === text)?.channel.replace(/^ws:/, '') ?? ''), { timeout: 15_000 }).not.toBe('');
  return id;
}
const shots = process.env.BELUGA_SHOTS_DIR;

async function shot(page: Page, name: string): Promise<void> {
  if (!shots) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${shots}/${name}.png` });
}

test('a chat with no project moves into the project it names, and stays the same chat', async ({ page, demo }) => {
  test.setTimeout(90_000);
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await showChats(page);
  await client.api.workspaces.startChat('chats', 'Fix the typo in the README of bob-api');
  const id = await chatOf(client, 'Fix the typo in the README of bob-api');
  await sidebar(page).getByRole('button', { name: 'Fix the typo in the README of bob-api', exact: true }).first().click();
  await expect(page.getByRole('main').getByText(/Moved into worktree .* in bob-api/)).toBeVisible({ timeout: 30_000 });
  // The same chat: what you asked is still there, and it is bob-api's now.
  await expect(page.getByRole('main').getByText('Fix the typo in the README of bob-api').first()).toBeVisible();
  await expect.poll(() => client.store.getState().projects.find((p) => p.name === 'bob-api')?.workspaces.some((w) => w.id === id), { timeout: 15_000 }).toBe(true);
  await shot(page, '01-moved-into-bob-api');
  client.close();
});

test('when the project isn’t clear, Beluga asks where, and your pick moves it', async ({ page, demo }) => {
  test.setTimeout(90_000);
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await showChats(page);
  await client.api.workspaces.startChat('chats', 'Fix the typo in the README');
  const id = await chatOf(client, 'Fix the typo in the README');
  await sidebar(page).getByRole('button', { name: 'Fix the typo in the README', exact: true }).first().click();
  await expect(page.getByText('Where do you want to work on this?')).toBeVisible({ timeout: 30_000 });
  await shot(page, '02-where-card');
  await page.getByRole('alertdialog', { name: 'Beluga asks' }).getByRole('button', { name: /^bob-api/ }).click();
  await expect(page.getByRole('main').getByText(/Moved into worktree .* in bob-api/)).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => client.store.getState().projects.find((p) => p.name === 'bob-api')?.workspaces.some((w) => w.id === id), { timeout: 15_000 }).toBe(true);
  client.close();
});
