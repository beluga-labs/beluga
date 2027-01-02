#!/usr/bin/env node
// Companion for a browser (BLG-2004): the app's web build as the computer's web port serves it at /companion/
// (src/daemon/web-companion.ts, docs/web.md). The engine's builds run it (scripts/build-sidecar.mjs, build-server.mjs):
//
//   node scripts/build-web.mjs <folder>      for a checkout: ../mac/dist/companion, beside the whole Beluga's page
//
// No demo and no source maps in it, and only the code it uses (Expo's tree shaking). The page is made here, not by Expo.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const out = process.argv[2] && path.resolve(process.argv[2]);
if (!out) {
  console.error('Usage: node scripts/build-web.mjs <folder>');
  process.exit(1);
}
const shell = process.platform === 'win32';
const run = (cmd, args, env = {}) => execFileSync(cmd, args, { cwd: root, stdio: ['ignore', 'inherit', 'inherit'], shell, env: { ...process.env, ...env } });
if (!existsSync(path.join(root, 'node_modules/expo'))) run('npm', ['ci', '--no-audit', '--no-fund']);

const made = mkdtempSync(path.join(os.tmpdir(), 'beluga-companion-web-'));
try {
  run('npx', ['expo', 'export', '--platform', 'web', '--output-dir', made], { BELUGA_COMPANION_WEB: '1', EXPO_NO_TELEMETRY: '1', CI: '1', NODE_ENV: 'production', EXPO_UNSTABLE_TREE_SHAKING: '1', EXPO_UNSTABLE_METRO_OPTIMIZE_GRAPH: '1' });
  const scripts = [...readFileSync(path.join(made, 'index.html'), 'utf8').matchAll(/<script src="(\/companion\/[^"]+)"/g)].map((m) => m[1]);
  if (!scripts.length) throw new Error('build-web: the export names no scripts');
  const page = readFileSync(path.join(root, 'scripts/web-page.html'), 'utf8');
  writeFileSync(path.join(made, 'index.html'), page.replace('<!--scripts-->', scripts.map((src) => `<script src="${src}" defer></script>`).join('\n    ')));
  // The terminal's own page, whose code can't be written in it (lib/terminal/served.ts).
  const source = (name) => readFileSync(path.join(root, 'lib/terminal', name), 'utf8');
  const constant = (name, text) => JSON.parse(new RegExp(`export const ${name} = (".*");`).exec(text)[1]);
  const xterm = source('xterm.generated.ts');
  const own = /const PAGE_JS = String\.raw`([\s\S]*?)`;/.exec(source('page.ts'))[1];
  writeFileSync(path.join(made, 'terminal.js'), `${constant('XTERM_JS', xterm)}\n${own}(JSON.parse(document.getElementById('boot').textContent));\n`);
  writeFileSync(path.join(made, 'terminal.css'), constant('TERM_FONT_CSS', source('font.generated.ts')) + constant('XTERM_CSS', xterm));
  for (const extra of ['metadata.json', 'favicon.ico']) rmSync(path.join(made, extra), { force: true });
  rmSync(out, { recursive: true, force: true });
  mkdirSync(path.dirname(out), { recursive: true });
  cpSync(made, out, { recursive: true, filter: (src) => !src.endsWith('.map') });
  console.log(`✓ Companion for a browser in ${path.relative(process.cwd(), out) || out}`);
} finally {
  rmSync(made, { recursive: true, force: true });
}
