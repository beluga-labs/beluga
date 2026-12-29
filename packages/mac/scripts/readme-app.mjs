// The README's pictures of the app itself: three GIFs and the screenshots, in dark and light.
//   node scripts/readme-app.mjs [name…]
//     → assets/mac/<name>-<dark|light>.gif with a -still.png of each, and assets/mac/<name>-<dark|light>.png
// Needs ffmpeg. Every take has a demo daemon and a vite of its own, in an empty home, so it starts in a
// conversation nobody used yet. The onboarding's scenes are readme-scenes.mjs.
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { chromium } from 'playwright';

const repo = path.resolve(import.meta.dirname, '../../..');
const out = path.join(repo, 'assets/mac');
const tmp = path.join(repo, '.context/app');
const mac = path.join(repo, 'packages/mac');
const only = process.argv.slice(2);

const run = promisify(execFile);

const SIZE = { width: 1280, height: 800 };
/** So many are taken at a time: each has a whole app of its own. */
const AT_ONCE = 3;
/** GitHub's own page colours: the window's corners are cut out on them. */
const THEMES = { dark: '#0d1117', light: '#ffffff' };
const GIF = { fps: 12, width: 960, colors: 160 };

const side = (page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page) => page.locator('textarea:not(.xterm-helper-textarea)');
const place = (page, name) => side(page).getByRole('button', { name: new RegExp(`^${name}(,|$)`) }).click();
const untilIdle = (page) => page.getByRole('button', { name: 'Stop Claude' }).waitFor({ state: 'detached', timeout: 90_000 });

async function openWorkspace(page, name) {
  const row = side(page).getByRole('button', { name, exact: true });
  if (!(await row.isVisible())) await side(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await row.click();
  await untilIdle(page);
  await page.waitForTimeout(800);
}

async function say(page, text) {
  await composer(page).click();
  await page.keyboard.type(text, { delay: 45 });
  await page.waitForTimeout(400);
  await page.keyboard.press('Enter');
}

/** The panel on the right is out of the way: the page is the story. */
async function hidePanel(page) {
  await page.getByRole('button', { name: 'Hide the panel' }).click();
  await page.waitForTimeout(500);
}

/** A GIF: how far into it its still is (0 to 1), and what happens. `run` calls `start` where the GIF begins. */
const GIFS = {
  /** Stats, a chart and a table, live in the answer (docs/views.md). */
  views: {
    still: 0.6,
    async run(page, start) {
      await openWorkspace(page, 'webhook-retries');
      await hidePanel(page);
      start();
      await say(page, 'show me the payments dashboard');
      const chart = page.getByRole('figure', { name: 'Chart: Payments per day' }).last();
      await chart.waitFor({ timeout: 60_000 });
      await untilIdle(page);
      await page.getByRole('figure', { name: 'Stats: Payments this week' }).last().evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'smooth' }));
      await page.waitForTimeout(2200);
      // The legend turns a series off and on.
      await chart.getByRole('button', { name: 'Wallet' }).click();
      await page.waitForTimeout(1200);
      await chart.getByRole('button', { name: 'Wallet' }).click();
      await page.waitForTimeout(1000);
      const orders = page.getByRole('figure', { name: 'Table: Latest orders' }).last();
      await orders.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'smooth' }));
      await page.waitForTimeout(1000);
      const load = orders.getByRole('button', { name: 'Load' });
      if (await load.isVisible()) await load.click();
      await page.waitForTimeout(3000);
    },
  },
  /** An interactive diagram your agent draws, with a walkthrough (docs/graphs.md). */
  graph: {
    still: 0.7,
    async run(page, start) {
      await openWorkspace(page, 'webhook-retries');
      await hidePanel(page);
      start();
      await say(page, 'visualize how a payment flows through the code');
      const graph = page.getByRole('figure', { name: /^Graph: / }).last();
      await graph.waitFor({ timeout: 60_000 });
      await untilIdle(page);
      await graph.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'smooth' }));
      await page.waitForTimeout(2200);
      // Point at a part to see what it touches, then step through the walkthrough.
      const box = await graph.locator('.react-flow__node').nth(2).boundingBox();
      if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
      await page.waitForTimeout(1800);
      await graph.getByRole('button', { name: 'Walk Me Through It' }).click();
      const walk = graph.getByRole('region', { name: 'Walkthrough' });
      for (let i = 0; i < 3; i++) {
        await page.waitForTimeout(1800);
        await walk.getByRole('button', { name: 'Next' }).click();
      }
      await page.waitForTimeout(2200);
    },
  },
  /** Tasks in the answer, live, then the project's board (docs/tasks-and-plans.md). */
  tasks: {
    still: 0.6,
    async run(page, start) {
      await openWorkspace(page, 'webhook-retries');
      await hidePanel(page);
      start();
      await say(page, 'where do my tasks stand?');
      await page.getByRole('list', { name: '5 tasks' }).last().waitFor({ timeout: 60_000 });
      await untilIdle(page);
      await page.mouse.move(640, 400);
      await page.mouse.wheel(0, 2000);
      await page.waitForTimeout(2600);
      await place(page, 'Work');
      await page.getByRole('tablist', { name: 'Work' }).getByRole('tab', { name: 'Tasks' }).click();
      const display = page.getByRole('tablist', { name: 'Display' });
      await display.waitFor();
      await page.waitForTimeout(1600);
      await display.getByRole('tab', { name: 'Board' }).click();
      await page.waitForTimeout(2600);
      await display.getByRole('tab', { name: 'What Waits on What' }).click();
      await page.waitForTimeout(3000);
    },
  },
};

/** The screenshots, at 2x. */
const SHOTS = {
  worktree: async (page) => {
    await openWorkspace(page, 'add-auth');
    await say(page, 'Add auth to the payment routes and write tests');
    await page.waitForTimeout(2500);
    await untilIdle(page);
    const panel = page.getByRole('complementary', { name: 'Panel' });
    await panel.getByRole('tab', { name: 'Changes', exact: true }).click();
    await panel.getByRole('button', { name: 'Hide the terminal dock' }).click();
    await panel.getByText('auth.ts').first().click();
  },
  pod: (page) => place(page, 'Pod'),
  overview: async (page) => {
    await side(page).getByRole('button', { name: 'Overview' }).click();
    await hidePanel(page);
  },
  usage: async (page) => {
    await side(page).getByRole('button', { name: 'Usage', exact: true }).click();
    // Your pass swings in on its lanyard.
    await page.waitForTimeout(6000);
  },
  project: async (page) => {
    await side(page).getByRole('button', { name: 'bob-api', exact: true }).first().click();
    await hidePanel(page);
  },
  model: async (page) => {
    await openWorkspace(page, 'webhook-retries');
    await hidePanel(page);
    await page.getByRole('button', { name: 'Agent, model and effort' }).first().click();
  },
};

/** The window as a card on GitHub's page: rounded corners and a hairline. A whale that comes by waits until later. */
const card = (theme) => `
  html::after { content: ''; position: fixed; inset: 0; z-index: 99999; pointer-events: none; border-radius: 14px; box-shadow: 0 0 0 30px ${THEMES[theme]}, inset 0 0 0 1px ${theme === 'dark' ? 'rgb(255 255 255 / 0.12)' : 'rgb(0 0 0 / 0.12)'}; }
  [data-testid='sentinel-visit'] { display: none !important; }
  /* The key in the answer that is no task. */
  [aria-label='5 tasks'] > :last-child { display: none !important; }`;

const freePort = () =>
  new Promise((done) => {
    const s = createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });

/** An app of its own, with nothing of yours in it. → its address, and how to stop it. */
async function app() {
  const home = mkdtempSync(path.join(tmpdir(), 'beluga-readme-'));
  const port = await freePort();
  const url = `http://localhost:${port}`;
  const env = { ...process.env, BELUGA_HOME: home, KLAUD_HOME: home, BELUGA_CLAUDE_HOME: path.join(home, 'claude'), KLAUD_CLAUDE_HOME: path.join(home, 'claude'), BELUGA_ALLOW_ORIGINS: url };
  const start = (bin, args, cwd) => spawn(process.execPath, [path.join(cwd, 'node_modules', bin), ...args], { cwd, env, stdio: 'ignore' });
  const children = [start('tsx/dist/cli.mjs', ['src/cli.ts', 'daemon', '--keep-alive', 'demo', '--name', 'kay'], repo), start('vite/bin/vite.js', ['--port', String(port), '--strictPort'], mac)];
  const stop = async () => {
    await Promise.all(children.map((c) => c.exitCode !== null || new Promise((done) => (c.once('exit', done), c.kill()))));
    rmSync(home, { recursive: true, force: true });
  };
  const up = async () => existsSync(path.join(home, 'daemon.json')) && (await fetch(url).then((r) => r.ok, () => false));
  for (let i = 0; i < 120; i++) {
    if (await up()) return { url, stop };
    await wait(250);
  }
  await stop();
  throw new Error('The app did not start');
}

async function open(browser, url, theme, options) {
  const context = await browser.newContext({ viewport: SIZE, colorScheme: theme, ...options });
  // Past the first-run welcome.
  await context.addInitScript(() => localStorage.setItem('beluga.onboarding.v1', JSON.stringify({ version: 'readme', at: 0, how: 'finished' })));
  const page = await context.newPage();
  const born = Date.now();
  await page.goto(url);
  await side(page).waitFor();
  await page.addStyleTag({ content: card(theme) });
  await page.waitForTimeout(1000);
  return { context, page, born };
}

const ffmpeg = (...args) => run('ffmpeg', ['-y', '-loglevel', 'error', ...args]);
/** A picture in its own 256 colours. */
const still = (from, to, ...seek) => ffmpeg(...seek, '-i', from, '-lavfi', 'split[a][b];[a]palettegen=max_colors=256:stats_mode=single[p];[b][p]paletteuse=dither=none', '-frames:v', '1', to);

async function gif(browser, url, name, theme) {
  const dir = path.join(tmp, `${name}-${theme}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const { context, page, born } = await open(browser, url, theme, { recordVideo: { dir, size: SIZE } });
  let from = 0;
  await GIFS[name].run(page, () => (from = (Date.now() - born) / 1000));
  const long = (Date.now() - born) / 1000 - from;
  const video = await page.video().path();
  await context.close();
  const webm = path.join(dir, 'scene.webm');
  renameSync(video, webm);
  const file = path.join(out, `${name}-${theme}`);
  await ffmpeg('-ss', String(from), '-i', webm, '-vf', `fps=${GIF.fps},scale=${GIF.width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=${GIF.colors}:stats_mode=full[p];[b][p]paletteuse=dither=none:diff_mode=rectangle`, '-loop', '0', `${file}.gif`);
  await still(`${file}.gif`, `${file}-still.png`, '-ss', String(long * GIFS[name].still));
  console.log(`${path.relative(repo, file)}.gif: ${(statSync(`${file}.gif`).size / 1e6).toFixed(1)} MB`);
}

async function shot(browser, url, name, theme) {
  const { context, page } = await open(browser, url, theme, { deviceScaleFactor: 2 });
  await SHOTS[name](page);
  await page.waitForTimeout(1500);
  const raw = path.join(tmp, `${name}-${theme}.png`);
  await page.screenshot({ path: raw });
  await context.close();
  await still(raw, path.join(out, `${name}-${theme}.png`));
  console.log(`assets/mac/${name}-${theme}.png`);
}

const all = [...Object.keys(GIFS), ...Object.keys(SHOTS)];
const unknown = only.filter((name) => !all.includes(name));
if (unknown.length) throw new Error(`No such picture: ${unknown.join(', ')}. There are ${all.join(', ')}.`);
mkdirSync(out, { recursive: true });
mkdirSync(tmp, { recursive: true });
const browser = await chromium.launch();
const jobs = (only.length ? only : all).flatMap((name) => Object.keys(THEMES).map((theme) => ({ name, theme })));
const failed = [];
const worker = async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const { url, stop } = await app();
    try {
      await (job.name in GIFS ? gif : shot)(browser, url, job.name, job.theme);
    } catch (err) {
      failed.push(`${job.name} (${job.theme}): ${err.message}`);
    } finally {
      await stop();
    }
  }
};
try {
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
} finally {
  await browser.close();
}
if (failed.length) throw new Error(`Not taken:\n${failed.join('\n')}`);
