// How fast the window answers you while a lot happens: key to screen, and click to page.
//   node scripts/input-bench.mjs [label] [--rate=12] [--issues=1500] [--rows=150] [--port=1492]
// Starts the demo daemon and a dev server of its own and opens the app in Playwright's WebKit. The board and
// the sidebar are made as big as a busy person's, and the daemon's updates come `rate` times a second
// (a team's state and a tracker's, and the projects now and then), all through the app's own socket.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';

const args = process.argv.slice(2);
const flag = (name, fallback) => args.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const label = args.find((a) => !a.startsWith('--')) ?? 'run';
const size = { rate: Number(flag('rate', 12)), issues: Number(flag('issues', 1500)), rows: Number(flag('rows', 150)) };
/** Which updates come: team, sync, projects. */
const only = flag('only', 'team,sync,projects').split(',');
const port = Number(flag('port', 1492));
const repo = path.resolve(import.meta.dirname, '../../..');
const home = mkdtempSync(path.join(os.tmpdir(), 'beluga-input-bench-'));
const children = [];
const start = (cmd, argv, opts) => children.push(spawn(cmd, argv, { stdio: 'ignore', detached: true, ...opts }));
process.on('exit', () => {
  for (const c of children) {
    try {
      process.kill(-c.pid, 'SIGTERM');
    } catch {
      // It had ended.
    }
  }
});
process.on('SIGINT', () => process.exit(1));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, BELUGA_HOME: home, KLAUD_HOME: home, BELUGA_CLAUDE_HOME: path.join(home, 'claude') };
start('npx', ['tsx', 'src/cli.ts', 'daemon', '--keep-alive', 'demo'], { cwd: repo, env: { ...env, BELUGA_ALLOW_ORIGINS: `http://localhost:${port}` } });
for (let i = 0; i < 160 && !existsSync(path.join(home, 'daemon.json')); i++) await wait(250);
start('npx', ['vite', '--port', String(port), '--strictPort'], { cwd: path.resolve(import.meta.dirname, '..'), env });
for (let i = 0; i < 160 && !(await fetch(`http://localhost:${port}`).then((r) => r.ok, () => false)); i++) await wait(250);

const browser = await webkit.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, storageState: { cookies: [], origins: [{ origin: `http://localhost:${port}`, localStorage: [{ name: 'beluga.onboarding.v1', value: JSON.stringify({ version: 'bench', at: 0, how: 'finished' }) }] }] } });
// --board=<a board.json>: its tasks, as big as they are, in the demo's project (it is only read, and stays in this run).
const board = flag('board') ? JSON.stringify(JSON.parse(readFileSync(flag('board'), 'utf8')).issues) : undefined;
const boards = createServer((_req, res) => res.setHeader('access-control-allow-origin', '*').end(board)).listen(0, '127.0.0.1');
await once(boards, 'listening');
const page = await context.newPage();
const said = [];
page.on('pageerror', (e) => said.push(String(e)));
page.on('response', async (r) => r.status() >= 500 && said.push(`${r.url()} ${(await r.text().catch(() => '')).slice(0, 300)}`));
await page.addInitScript((size) => {
  const w = window;
  document.hasFocus = () => true;
  const Real = WebSocket;
  /** A snapshot as big as a busy person's. */
  const grow = (s) => {
    const issue = s.board?.issues?.[0];
    if (size.real && issue) {
      const ask = new XMLHttpRequest();
      ask.open('GET', size.real, false);
      ask.send();
      s.board.issues.push(...JSON.parse(ask.responseText).map((i) => ({ ...i, projectId: issue.projectId, worktrees: [] })));
    } else if (issue) s.board.issues.push(...Array.from({ length: size.issues }, (_, i) => ({ ...structuredClone(issue), id: `bench-${i}`, key: `BEN-${i}`, number: 10_000 + i, title: `Bench task ${i}`, status: i % 9 ? 'done' : 'ready', worktrees: [], blockedBy: [], related: [] })));
    const project = s.projects?.find((p) => p.root && p.workspaces.some((x) => x.kind === 'worktree'));
    const row = project?.workspaces.find((x) => x.kind === 'worktree');
    if (row) project.workspaces.push(...Array.from({ length: size.rows }, (_, i) => ({ ...structuredClone(row), id: `bench-ws-${i}`, name: `bench-${i}`, path: `${row.path}-${i}`, branch: `bench/${i}` })));
    return s;
  };
  w.WebSocket = class extends Real {
    // Kept over the handlers the app sets one after the other on a socket. Another computer's has its own count.
    shift = 0;
    last = 0;
    set onmessage(fn) {
      const give = (frame) => fn.call(this, { data: JSON.stringify(frame) });
      super.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return fn.call(this, ev);
        const frame = JSON.parse(ev.data);
        if (frame.snapshot) {
          grow(frame.snapshot);
          w.__snapshots = (w.__snapshots ?? 0) + 1;
        }
        if (typeof frame.seq === 'number') this.last = frame.seq += this.shift;
        give(frame);
      };
      if (this.url.includes('/machine/')) return;
      w.__push = (action) => {
        this.shift++;
        give({ t: 'action', seq: ++this.last, action });
      };
    }
  };
}, { ...size, real: board ? `http://127.0.0.1:${boards.address().port}/` : undefined });
await page.goto(`http://localhost:${port}/`);
const sidebar = page.getByRole('navigation', { name: 'Sidebar' });
await sidebar.waitFor({ timeout: 12_000 }).catch(async (err) => {
  const shot = path.join(home, 'failed.png');
  await page.screenshot({ path: shot });
  console.error(said.slice(0, 8).join('\n'), `\nSee ${shot}`);
  throw err;
});
await wait(2500);
const box = page.locator('main textarea').first();
const home1 = await page.evaluate(() => window.__belugaState().projects.flatMap((p) => p.workspaces).find((x) => x.id.startsWith('bench-ws-')).id);
const goHome = () => page.evaluate((id) => window.__belugaGo({ kind: 'workspace', id, tab: 'chat' }), home1);
await goHome();
await box.waitFor();

const storm = (on) => page.evaluate(({ on, rate, only }) => {
  clearInterval(window.__storm);
  if (!on) return;
  let n = 0;
  window.__storm = setInterval(() => {
    const s = window.__belugaState();
    n++;
    if (only.includes('team')) window.__push({ type: 'team_state', state: { ...structuredClone(s.team), waiting: { x: [{ peerId: 'p', name: 'P', since: n, mailed: false }] } } });
    if (only.includes('sync')) window.__push({ type: 'board_sync', projectId: 'bench', sync: { provider: 'linear', team: 'T', teamKey: 'T', auto: true, linked: n } });
    if (only.includes('projects') && n % rate === 0) window.__push({ type: 'projects', projects: structuredClone(s.projects) });
  }, 1000 / rate);
}, { on, rate: size.rate, only });
const stats = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const at = (q) => Math.round(s[Math.min(s.length - 1, Math.floor(s.length * q))]);
  return { n: s.length, p50: at(0.5), p95: at(0.95), max: at(1) };
};
/** Each key, from its event to the frame that shows it. */
async function typing() {
  await goHome();
  await box.click({ timeout: 8_000 });
  await box.fill('');
  await page.evaluate(() => {
    window.__keys = [];
    window.__onKey ??= document.addEventListener('keydown', (e) => {
      const from = e.timeStamp;
      requestAnimationFrame(() => setTimeout(() => window.__keys.push(performance.now() - from)));
    }, true) ?? true;
  });
  const words = 'the quick brown fox jumps over the lazy dog while many agents work';
  for (const key of words) {
    void page.keyboard.press(key === ' ' ? 'Space' : key);
    await wait(45);
  }
  await wait(600);
  const right = (await box.inputValue()) === words;
  await box.fill('');
  return { ...stats(await page.evaluate(() => window.__keys)), right };
}
/** Going from chat to chat: from asking to the frame that shows the other page. */
const pages = async () => stats(await page.evaluate(async () => {
  const ids = window.__belugaState().projects.flatMap((p) => p.workspaces).filter((x) => x.kind === 'worktree').slice(0, 6).map((x) => x.id);
  const took = [];
  for (let i = 0; i < 18; i++) {
    const from = performance.now();
    window.__belugaGo({ kind: 'workspace', id: ids[i % ids.length], tab: 'chat' });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    took.push(performance.now() - from);
    await new Promise((r) => setTimeout(r, 150));
  }
  return took;
}));
for (const on of args.includes('--storm-only') ? [true] : [false, true]) {
  await storm(on);
  await wait(700);
  await page.evaluate(() => {
    window.__late = [];
    clearInterval(window.__beat);
    let last = performance.now();
    window.__beat = setInterval(() => {
      const now = performance.now();
      window.__late.push(now - last - 10);
      last = now;
    }, 10);
  });
  console.log(JSON.stringify({ label, updates: on ? `${size.rate * 2}/s` : 'none', key: await typing(), page: await pages(), longest: await page.evaluate(() => Math.round(Math.max(...window.__late))), busy: await page.evaluate(() => Math.round((100 * window.__late.reduce((a, b) => a + Math.max(0, b), 0)) / (window.__late.length * 10 + window.__late.reduce((a, b) => a + Math.max(0, b), 0)))), snapshots: await page.evaluate(() => window.__snapshots), updatesSeen: await page.evaluate(() => window.__belugaState().team.waiting?.x?.[0]?.since ?? 0), tasks: await page.evaluate(() => window.__belugaState().board.issues.length) }));
}
await browser.close();
process.exit(0);
