import { expect, test, type Page } from './fixtures.js';
import { openWork } from './helpers.js';

/** Sync with Linear (BLG-74): connect a key and a team in the demo's pretend Linear, its issues come over, and the sheet says how it syncs. */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const SHOTS = process.env.TASK_SYNC_SHOTS;
const KEY = `lin_api_${'d'.repeat(40)}`;

test('connects a project to Linear and brings its issues over', async ({ page }) => {
  await page.goto('/');
  await openWork(page, 'Tasks');
  await expect(page.getByRole('tablist', { name: 'Show' })).toBeVisible();
  await page.getByRole('button', { name: 'Tasks Options' }).click();
  await page.getByRole('menuitem', { name: 'Sync with Linear or Jira…' }).click();

  const sheet = page.getByRole('dialog', { name: /^Sync .+ with Linear$/ });
  await expect(sheet).toBeVisible();
  // A key of the wrong shape is caught before anything goes out.
  await sheet.getByLabel('API key').fill('lin_oauth_nope');
  await sheet.getByLabel('API key').blur();
  await expect(sheet.getByText('That’s an OAuth token')).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Check Key' })).toBeDisabled();

  await sheet.getByLabel('API key').fill(KEY);
  if (SHOTS) await sheet.screenshot({ path: `${SHOTS}/01-sync-sheet-key.png` });
  await sheet.getByRole('button', { name: 'Check Key' }).click();
  await expect(sheet.getByText('Checked: Acme.')).toBeVisible();
  await expect(sheet.getByRole('checkbox', { name: /Autosync/ })).toBeChecked();
  if (SHOTS) await sheet.screenshot({ path: `${SHOTS}/02-sync-sheet-team.png` });
  await sheet.getByRole('button', { name: 'Connect' }).click();

  const connected = page.getByRole('dialog', { name: /syncs with Linear$/ });
  await expect(connected).toContainText('Engineering');
  await expect(connected).toContainText('2 tasks linked');
  await expect(connected).toContainText(/Synced just now/);
  if (SHOTS) await connected.screenshot({ path: `${SHOTS}/03-sync-sheet-connected.png` });
  await connected.getByRole('button', { name: 'Done' }).click();

  // Its issues are tasks now, and the bar says how it syncs.
  await page.getByRole('tablist', { name: 'Show' }).getByRole('tab', { name: /^All/ }).click();
  const list = page.getByRole('grid', { name: 'Tasks' });
  await expect(list.getByRole('row', { name: /Rate-limit the public API/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Linear · / })).toBeVisible();
  if (SHOTS) {
    await page.mouse.move(0, 0);
    await page.screenshot({ path: `${SHOTS}/04-tasks-with-linear.png` });
  }

  // A task's page links to its issue there.
  await list.getByRole('row', { name: /Rate-limit the public API/ }).click();
  const props = page.getByRole('complementary', { name: 'Properties' });
  await expect(props.getByRole('button', { name: /ENG-\d+/ })).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/05-task-page-link.png` });
});

test('connects a project to Jira with a site, email and token, and brings its issues over (BLG-1059)', async ({ page }) => {
  await page.goto('/');
  await openWork(page, 'Tasks');
  await page.getByRole('button', { name: 'Tasks Options' }).click();
  // Connected to Linear already (the test before): switching to Jira is Change Team or Key….
  await page.getByRole('menuitem', { name: /^(Sync with Linear or Jira…|Linear Sync…)$/ }).click();
  const change = page.getByRole('dialog').getByRole('button', { name: 'Change Team or Key…' });
  if (await change.isVisible()) await change.click();

  const sheet = page.getByRole('dialog', { name: /^(Sync .+ with Linear|Change how .+ syncs)$/ });
  await sheet.getByRole('radio', { name: 'Jira' }).click();
  const jira = page.getByRole('dialog', { name: /^(Sync .+ with Jira|Change how .+ syncs)$/ });
  await jira.getByLabel('Site').fill('acme');
  await jira.getByLabel('Email').fill('kay@acme.com');
  await jira.getByLabel('API token').fill('short');
  await jira.getByLabel('API token').blur();
  await expect(jira.getByText('That doesn’t look like a whole token')).toBeVisible();
  await expect(jira.getByRole('button', { name: 'Check Token' })).toBeDisabled();

  await jira.getByLabel('API token').fill(`ATATT3xFfGF0${'d'.repeat(160)}`);
  if (SHOTS) await jira.screenshot({ path: `${SHOTS}/06-sync-sheet-jira.png` });
  await jira.getByRole('button', { name: 'Check Token' }).click();
  await expect(jira.getByText('Checked: acme.atlassian.net.')).toBeVisible();
  await jira.getByRole('button', { name: 'Connect' }).click();

  const connected = page.getByRole('dialog', { name: /syncs with Jira$/ });
  await expect(connected).toContainText('Platform');
  // Its two issues, at least (a demo reused from an earlier run may have more).
  await expect(connected).toContainText(/[2-9]\d* tasks linked/);
  if (SHOTS) await connected.screenshot({ path: `${SHOTS}/07-sync-sheet-jira-connected.png` });
  await connected.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('button', { name: /^Jira · / })).toBeVisible();
});
