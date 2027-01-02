// The verify skill's run: the app in a browser against a demo daemon, isolated, then cleaned up.
//   node scripts/e2e-lock.mjs node .claude/skills/verify/verify.mjs [spec…]     (from the repository root)
// The lock (scripts/e2e-lock.mjs) gives the port and the demo homes, and stops what is left if this is killed.
// It runs a failed playwright command again on a busy computer; it does not see one here, so a failure stays a failure.
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { homesFor, stopRun, worktreeOf } from '../../../scripts/e2e-lock.mjs';

const SECONDS_PER_PICTURE = 1.6;
const here = import.meta.dirname;
const repo = worktreeOf(here);
const mac = path.join(repo, 'packages/mac');
const out = path.join(repo, '.beluga/scratch/verify');
/** Everything the run writes outside `out`: the demo homes, the pretend ~/.claude, the pretend user home and its temp files. */
const temp = path.dirname(homesFor(repo).home);
const results = path.join(temp, 'results.json');

async function main(args) {
  const run = { id: process.env.BELUGA_E2E_RUN, worktree: repo };
  if (!run.id || path.dirname(process.env.BELUGA_HOME ?? '') !== temp) return refuse('run it through the lock: node scripts/e2e-lock.mjs node .claude/skills/verify/verify.mjs');
  const specs = [path.join(here, 'smoke.spec.ts'), ...args.map((spec) => path.resolve(repo, spec))];
  for (const spec of specs) {
    if (!existsSync(spec)) return refuse(`no such spec: ${spec}`);
    if (/packages\/mac\/e2e\/(web|remote)\//.test(spec)) return refuse(`${path.basename(spec)} needs its own playwright project: npm run e2e -- --project=${path.basename(path.dirname(spec))} (in packages/mac)`);
  }

  const began = Date.now();
  let stopped = false;
  let code = 1;
  let notRun = [];
  try {
    // What the last run left: its proof, and its temp files if it was killed outright.
    for (const dir of [out, temp]) rmSync(dir, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    const child = spawn(process.execPath, [path.join(mac, 'node_modules/@playwright/test/cli.js'), 'test', '--config', path.join(here, 'playwright.config.ts')], {
      cwd: mac,
      env: isolatedEnv(specs),
      stdio: 'inherit',
    });
    // The lock signals the whole group, playwright too: wait for it, then clean up.
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => void ((stopped = true), child.kill(sig)));
    code = await new Promise((resolve, reject) => child.once('error', reject).once('exit', (exit) => resolve(exit ?? 1)));
  } finally {
    await stopRun(run);
    if (code === 0) notRun = specs.filter((spec) => !ranATest(spec));
    if (code !== 0) keepDaemonLogs();
    rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }

  const passed = code === 0 && !stopped && !notRun.length;
  const gif = makeGif();
  for (const spec of notRun) console.error(`\nNo test ran in ${path.relative(repo, spec)}: all its tests were skipped.`);
  console.log(`\n${passed ? 'PASS' : 'FAIL'} in ${Math.round((Date.now() - began) / 1000)} s${stopped ? ' (stopped)' : ''}`);
  console.log(`Proof: ${gif}\nPictures: ${out}`);
  return passed ? 0 : 1;
}

function refuse(why) {
  console.error(`FAIL: ${why}`);
  return 2;
}

/** Only what the run needs: no token, no real home and no BELUGA_* of the Beluga that started this. */
function isolatedEnv(specs) {
  const user = path.join(temp, 'user');
  const tmp = path.join(temp, 'tmp');
  for (const dir of [user, tmp]) mkdirSync(dir, { recursive: true });
  // The compile cache of tsx is shared, as in e2e/daemon.ts: without it, each run compiles the daemon again.
  const cache = `tsx-${process.getuid()}`;
  mkdirSync(path.join(os.tmpdir(), cache), { recursive: true });
  symlinkSync(path.join(os.tmpdir(), cache), path.join(tmp, cache));
  // macOS gives the computer's name through this program: a stand-in, as neutral-names.cjs is for Node.
  const bin = path.join(temp, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, 'scutil'), '#!/bin/sh\necho demo-computer\n', { mode: 0o755 });
  // A prompt with no user name and no computer name, so the pictures show neither.
  writeFileSync(path.join(user, '.zshrc'), "PROMPT='$ '\n");
  writeFileSync(path.join(user, '.bashrc'), "PS1='$ '\n");
  const kept = ['LANG', 'TERM', 'SHELL', 'E2E_PORT', 'BELUGA_DEMO_SCENE', 'BELUGA_HOME', 'KLAUD_HOME', 'BELUGA_CLAUDE_HOME', 'KLAUD_CLAUDE_HOME', 'BELUGA_E2E_RUN', 'KLAUD_E2E_RUN'];
  return {
    ...Object.fromEntries(kept.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]]))),
    PATH: `${bin}:${process.env.PATH}`,
    HOME: user,
    TMPDIR: `${tmp}/`,
    USER: 'sam',
    LOGNAME: 'sam',
    NODE_OPTIONS: `--require ${JSON.stringify(path.join(here, 'neutral-names.cjs'))}`,
    // The lock knows a process of this run by its tag and this folder.
    PWD: mac,
    PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ?? path.join(os.homedir(), process.platform === 'darwin' ? 'Library/Caches' : '.cache', 'ms-playwright'),
    E2E_WORKERS: '1',
    // The specs save their pictures here (the repository's own convention).
    SHOTS: out,
    VERIFY_SPECS: JSON.stringify(specs),
    VERIFY_RESULTS: results,
  };
}

/** Playwright passes a spec whose tests were all skipped: here that proves nothing. */
function ranATest(spec) {
  const ran = (suite) => (suite.specs ?? []).some((test) => test.tests.some((t) => t.projectName === spec && t.status !== 'skipped')) || (suite.suites ?? []).some(ran);
  return ran(JSON.parse(readFileSync(results, 'utf8')));
}

/** What the demo daemons said, next to the failures: their homes are deleted. */
function keepDaemonLogs() {
  for (const home of existsSync(temp) ? readdirSync(temp) : []) {
    const log = path.join(temp, home, 'e2e-daemon.log');
    if (!existsSync(log)) continue;
    mkdirSync(path.join(out, 'failures'), { recursive: true });
    copyFileSync(log, path.join(out, 'failures', `daemon-${home}.log`));
  }
}

/** The pictures, in the order of their names, as one GIF: its path, or why there is none. */
function makeGif() {
  const pictures = readdirSync(out).filter((name) => name.endsWith('.png')).sort();
  if (!pictures.length) return 'no GIF: there are no pictures';
  const list = path.join(out, 'pictures.txt');
  const gif = path.join(out, 'verify.gif');
  const line = (name) => `file '${name.replaceAll("'", "'\\''")}'\n`;
  // The concat list ignores the last duration, so the last picture is there twice.
  writeFileSync(list, pictures.map((name) => `${line(name)}duration ${SECONDS_PER_PICTURE}\n`).join('') + line(pictures.at(-1)));
  const filter = 'fps=5,scale=1200:750:force_original_aspect_ratio=decrease,pad=1200:750:-1:-1,split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=none';
  const made = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-vf', filter, gif], { stdio: ['ignore', 'inherit', 'inherit'] });
  rmSync(list, { force: true });
  if (made.error) return `no GIF: ffmpeg did not start (${made.error.code})`;
  return made.status === 0 ? gif : 'no GIF: ffmpeg failed, see its error above';
}

process.exitCode = await main(process.argv.slice(2));
