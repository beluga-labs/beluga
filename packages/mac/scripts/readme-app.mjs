// The README's screenshots of the app itself, in dark and light.
//   node scripts/readme-app.mjs [name…]   → assets/mac/<name>-<dark|light>.png
// Needs ffmpeg. Every take has a demo daemon and a vite of its own, in an empty home, so it starts in a
// conversation nobody used yet. The moving pictures are readme-pictures.mjs and readme-scenes.mjs.
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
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

/**
 * The parts of the window the README's map numbers. The words for them are in the README, under it.
 * Each is where its number goes: an element, and how far into it (px from its left and top).
 */
const MAP = [
  { at: (page) => side(page).getByText('Projects', { exact: true }), x: 130, y: 8 },
  { at: (page) => page.getByRole('figure', { name: 'Stats: Payments this week' }).last(), x: 190, y: 22 },
  { at: (page) => panelOf(page).getByText('2 files changed'), x: 205, y: 8 },
  { at: (page) => panelOf(page).getByRole('region', { name: 'Terminal' }).last(), x: 340, y: 110 },
  { at: (page) => page.getByRole('button', { name: /^Merge/ }).first(), x: -24, y: 14 },
  { at: (page) => page.locator('main').getByText('This Mac').first(), x: 92, y: 7 },
  { at: (page) => side(page).getByRole('button', { name: 'Work', exact: true }), x: 54, y: -2 },
];
const panelOf = (page) => page.getByRole('complementary', { name: 'Panel' });

async function number(page) {
  const spots = [];
  for (const { at, x, y } of MAP) {
    const box = await at(page).boundingBox();
    spots.push({ x: box.x + x, y: box.y + y });
  }
  await page.evaluate((all) => {
    all.forEach(({ x, y }, i) => {
      const pin = document.createElement('b');
      pin.textContent = String(i + 1);
      pin.style.cssText = `position:fixed;left:${x - 15}px;top:${y - 15}px;width:30px;height:30px;border-radius:50%;display:grid;place-items:center;z-index:99998;font:700 17px -apple-system,sans-serif;color:#17202a;background:#ffd166;box-shadow:0 0 0 3px rgb(0 0 0 / .35)`;
      document.body.append(pin);
    });
  }, spots);
}

/** Each takes the app to what it shows. → the part of the window to keep, when not all of it. */
const SHOTS = {
  map: async (page) => {
    await openWorkspace(page, 'add-auth');
    await say(page, 'show me the payments dashboard');
    const stats = page.getByRole('figure', { name: 'Stats: Payments this week' }).last();
    await stats.waitFor({ timeout: 60_000 });
    await untilIdle(page);
    await panelOf(page).getByRole('tab', { name: 'Changes', exact: true }).click();
    await panelOf(page).getByText('auth.ts').first().click();
    await page.getByRole('button', { name: 'Start Shell' }).click();
    await page.locator('.xterm').first().waitFor();
    await page.waitForTimeout(1500);
    await page.locator('.xterm').first().click();
    // Nobody's name or computer in the prompt.
    await page.keyboard.type("PROMPT='%1~ $ '; clear\n");
    await page.waitForTimeout(500);
    await page.keyboard.type('git log --oneline --no-decorate -4\n');
    await page.waitForTimeout(1200);
    await stats.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(1500);
    await number(page);
  },
  whales: async (page) => {
    await place(page, 'Pod');
    await page.getByRole('tab', { name: 'Whales' }).click();
    await page.waitForTimeout(2500);
    return { x: 264, y: 106, width: 1012, height: 490 };
  },
};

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

/** What is kept, as a card on GitHub's page: rounded corners and a hairline. */
const card = (page, theme, { x, y, width, height }) =>
  page.evaluate(
    ([css]) => {
      const edge = document.createElement('div');
      edge.style.cssText = css;
      document.body.append(edge);
    },
    [`position:fixed;left:${x}px;top:${y}px;width:${width}px;height:${height}px;z-index:99999;pointer-events:none;border-radius:14px;box-shadow:0 0 0 30px ${THEMES[theme]},inset 0 0 0 1px ${theme === 'dark' ? 'rgb(255 255 255 / 0.14)' : 'rgb(0 0 0 / 0.14)'}`],
  );

async function open(browser, url, theme) {
  const context = await browser.newContext({ viewport: SIZE, colorScheme: theme, deviceScaleFactor: 2 });
  // Past the first-run welcome.
  await context.addInitScript(() => localStorage.setItem('beluga.onboarding.v1', JSON.stringify({ version: 'readme', at: 0, how: 'finished' })));
  const page = await context.newPage();
  await page.goto(url);
  await side(page).waitFor();
  // A whale that comes by waits until later.
  await page.addStyleTag({ content: "[data-testid='sentinel-visit'] { display: none !important; }" });
  await page.waitForTimeout(1000);
  return { context, page };
}

const ffmpeg = (...args) => run('ffmpeg', ['-y', '-loglevel', 'error', ...args]);
/** A picture in its own 256 colours. */
const still = (from, to) => ffmpeg('-i', from, '-lavfi', 'split[a][b];[a]palettegen=max_colors=256:stats_mode=single[p];[b][p]paletteuse=dither=none', '-frames:v', '1', to);

async function shot(browser, url, name, theme) {
  const { context, page } = await open(browser, url, theme);
  const clip = (await SHOTS[name](page)) ?? { x: 0, y: 0, ...SIZE };
  await card(page, theme, clip);
  await page.waitForTimeout(500);
  const raw = path.join(tmp, `${name}-${theme}.png`);
  await page.screenshot({ path: raw, clip });
  await context.close();
  await still(raw, path.join(out, `${name}-${theme}.png`));
  console.log(`assets/mac/${name}-${theme}.png`);
}

const all = Object.keys(SHOTS);
const unknown = only.filter((name) => !all.includes(name));
if (unknown.length) throw new Error(`No such picture: ${unknown.join(', ')}. There are ${all.join(', ')}.`);
mkdirSync(out, { recursive: true });
mkdirSync(tmp, { recursive: true });
const browser = await chromium.launch({ args: ['--disable-webgl', '--disable-webgl2'] });
const jobs = (only.length ? only : all).flatMap((name) => Object.keys(THEMES).map((theme) => ({ name, theme })));
const failed = [];
const worker = async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const { url, stop } = await app();
    try {
      await shot(browser, url, job.name, job.theme);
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
