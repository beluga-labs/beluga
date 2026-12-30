// A Beluga of its own to take pictures of: a demo daemon and a vite in an empty home, with nothing of yours in it.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const mac = path.resolve(import.meta.dirname, '..');
const repo = path.resolve(mac, '../..');

const freePort = () =>
  new Promise((done) => {
    const s = createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });

/** An app of its own, with nothing of yours in it. → its address, and how to stop it. */
export async function app() {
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
