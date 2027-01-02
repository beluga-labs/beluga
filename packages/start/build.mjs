#!/usr/bin/env node
// Beluga's start page (docs/web.md, "Publishing the start page"): the one page that opens Beluga on a phone.
//
//   node packages/start/build.mjs <folder>      the page alone, without any published Beluga
//
// scripts/publish-start-page.mjs adds the published builds of Beluga to it. The same source makes the same bytes, so
// anyone can build it and compare (packages/start/repo/README.md).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const here = import.meta.dirname;
const repo = path.resolve(here, '../..');
const alias = { '@beluga': path.join(repo, 'src') };

/** What a TypeScript file of the engine exports, for a script that plain Node runs. */
export async function fromEngine(file) {
  const { outputFiles } = await build({ entryPoints: [path.join(repo, file)], bundle: true, write: false, format: 'esm', platform: 'node', target: 'node20', logLevel: 'error' });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
}

/** The page's rules. It has no server of its own, so they stand in the page: code only from its own address. */
export const policy = (points) =>
  Object.entries({
    'default-src': "'none'",
    'script-src': "'self' 'wasm-unsafe-eval'",
    'style-src': "'self'",
    'img-src': "'self' data:",
    'font-src': "'self'",
    'manifest-src': "'self'",
    'worker-src': "'self'",
    // The open relays where it finds a computer, and a computer's public link when nothing goes straight.
    'connect-src': ["'self'", ...points, 'wss://*.trycloudflare.com'].join(' '),
    'frame-src': 'https://*.trycloudflare.com',
    'object-src': "'none'",
    'base-uri': "'none'",
    'form-action': "'none'",
  })
    .map(([name, value]) => `${name} ${value}`)
    .join('; ');

/** index.html with its rules, and its code and style under the names they are published as. */
export function pageOf(html, { script, style, points }) {
  const bare = html.replace(/[ \t]*<meta http-equiv="Content-Security-Policy"[^>]*>\r?\n?/gi, '');
  const put = (text, from, to) => {
    if (!from.test(text)) throw new Error(`packages/start/index.html has no ${from.source}`);
    return text.replace(from, to);
  };
  const ruled = put(bare, /<meta charset="utf-8"\s*\/?>/i, (m) => `${m}\n    <meta http-equiv="Content-Security-Policy" content="${policy(points)}" />`);
  return put(put(ruled, /(?<=<link rel="stylesheet" href=")\/style\.css(?=")/, `/${style}`), /(?<=<script[^>]* src=")\/main\.js(?=")/, `/${script}`);
}

const named = (body, ext) => `start-${createHash('sha256').update(body).digest('hex').slice(0, 16)}.${ext}`;

/** Write the page into `out`; → the names of everything it wrote. */
export async function buildStart(out) {
  const style = ['src/style.css', 'style.css'].map((f) => path.join(here, f)).find((f) => existsSync(f));
  const need = ['index.html', 'src/main.ts', 'src/sw.ts', 'src/link.ts'].filter((f) => !existsSync(path.join(here, f)));
  if (!style) need.push('src/style.css');
  if (need.length) throw new Error(`The start page can't be built: packages/start has no ${need.join(', ')}`);

  const bundle = async (file, more = {}) => {
    const { outputFiles } = await build({ entryPoints: [file], bundle: true, write: false, minify: true, format: 'iife', target: ['es2022', 'safari16'], alias, legalComments: 'none', charset: 'utf8', logLevel: 'error', ...more });
    return Buffer.from(outputFiles[0].contents);
  };
  const src = (name) => path.join(here, 'src', name);
  const main = await bundle(src('main.ts'));
  // What the style asks for by address (/icons/…, a font in static/) stays as it's written.
  const css = await bundle(style, { external: ['/*'] });
  const { KNOWN_POINTS } = await fromEngine('src/direct/meeting.ts');
  const names = { script: named(main, 'js'), style: named(css, 'css') };
  const html = pageOf(readFileSync(path.join(here, 'index.html'), 'utf8'), { ...names, points: KNOWN_POINTS });

  const wrote = new Set();
  const write = (name, body) => {
    mkdirSync(path.dirname(path.join(out, name)), { recursive: true });
    writeFileSync(path.join(out, name), body);
    wrote.add(name);
  };
  const copy = (from, under = '') => {
    if (!existsSync(from)) return;
    for (const e of readdirSync(from, { recursive: true, withFileTypes: true })) {
      const file = path.join(e.parentPath, e.name);
      // LOCKDOWN.md is for whoever looks after the page, not a part of it.
      if (e.isFile() && !['.DS_Store', 'LOCKDOWN.md'].includes(e.name)) write(path.posix.join(under, path.relative(from, file).split(path.sep).join('/')), readFileSync(file));
    }
  };
  // Beluga's own icons first: its page asks for all of them, and static/ has those the start page draws itself.
  copy(path.join(repo, 'packages/mac/public/icons'), 'icons');
  copy(path.join(here, 'static'));
  copy(path.join(here, 'repo'));
  write('LICENSE', readFileSync(path.join(repo, 'LICENSE')));
  write(names.script, main);
  write(names.style, css);
  write('sw.js', await bundle(src('sw.ts')));
  write('link.js', await bundle(src('link.ts')));
  write('index.html', html);
  // Any other address opens it too: a phone that lost its worker may come back at /companion/.
  write('404.html', html);
  // Served as it is, folders with a _ in front too.
  write('.nojekyll', '');
  write('robots.txt', 'User-agent: *\nDisallow: /v/\nDisallow: /files/\n');
  return [...wrote].sort();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const out = process.argv[2];
  if (!out) {
    console.error('Usage: node packages/start/build.mjs <folder>');
    process.exit(1);
  }
  buildStart(path.resolve(out)).then(
    (files) => console.log(files.map((f) => `  ${f}`).join('\n')),
    (err) => {
      console.error(`start: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    },
  );
}
