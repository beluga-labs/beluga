#!/usr/bin/env node
// Publish Beluga's start page (docs/web.md, "Publishing the start page"): https://beluga-labs.github.io/, which opens
// Beluga on every phone. A phone takes Beluga's code only from there, so each released version's page has a copy in it.
//
//   node scripts/publish-start-page.mjs --out <folder> [--root <web root>]     make the site (or add this version to one)
//   node scripts/publish-start-page.mjs --check <address or folder> [--against <folder>]
//                                                                              every file is what its list says (and the
//                                                                              same as in a site you made yourself)
//   node scripts/publish-start-page.mjs --push [--root <web root>] [--yes]     add this version to the real one; without
//                                                                              --yes it only says what would change
// Options:
//   --root <folder>     the built web page with companion/ in it (default packages/mac/dist)
//   --version <x.y.z>   default: the app's (packages/mac/package.json)
//   --wait <minutes>    --check tries again until then: GitHub takes some minutes to show a push
//
// A maintainer's tool: only scripts/release-mac.mjs runs it, before it offers the version as an update. It needs gh
// (logged in) for --push, and no key or password of its own.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildStart, fromEngine } from '../packages/start/build.mjs';

export const PAGES_REPO = 'beluga-labs/beluga-labs.github.io';
export const PAGES_URL = 'https://beluga-labs.github.io/';
/** A phone whose computer runs an older version than these opens Beluga over the public link instead. */
export const KEEP_VERSIONS = 30;
/** GitHub Pages serves no site over 1 GB. */
const MOST_BYTES = 950 * 1024 * 1024;
const root = path.resolve(import.meta.dirname, '..');

const sha256 = (body) => createHash('sha256').update(body).digest('hex');
const json = (value) => `${JSON.stringify(value)}\n`;
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
const isVersion = (v) => /^\d+\.\d+\.\d+$/.test(v ?? '');
const newestFirst = (a, b) => b.split('.').map(Number).reduce((d, n, i) => d || n - Number(a.split('.')[i]), 0);
/** Every file under a folder but git's own, with / between the parts. */
const walk = (dir) =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
        .filter((f) => !f.startsWith('.git/') && path.basename(f) !== '.DS_Store')
    : [];
/** An address on the site → its file. */
const fileOf = (url) => decodeURIComponent(url).replace(/^\//, '');

/**
 * The two pages as a phone gets them: what connects it to the computer first, and the small files with no hash in their
 * name from this build's own folder, so that two versions never mix. Their rules stand in them as well as in what the
 * worker sends along.
 */
export function shellOf(html, moved, rules) {
  if (!/<head>/.test(html)) throw new Error('The built page has no <head>');
  return html.replace(/<head>/, `<head>\n    <meta http-equiv="Content-Security-Policy" content="${rules}" />\n    <script src="/link.js"></script>`).replace(/(src|href)="(\/[^"?#]+)"/g, (whole, attr, url) => (moved.has(url) ? `${attr}="${moved.get(url)}"` : whole));
}

const asked = (html) => [...html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="(\/[^"]+)"/g)].map((m) => m[1]);

/** What one build of Beluga's page is on the site: its list, and the contents of each file by address. */
export async function packBuild(webRoot, version) {
  const { webBuildOf, webFiles } = await fromEngine('src/daemon/web-build.ts');
  const { StaticFiles } = await fromEngine('src/daemon/web-static.ts');
  const build = webBuildOf(webRoot);
  if (!build) throw new Error(`No built page in ${webRoot} (npm run build in packages/mac, then npm run build:web in packages/companion)`);
  if (!existsSync(path.join(webRoot, 'companion/index.html'))) throw new Error(`${webRoot} has no companion/ (npm run build:web in packages/companion)`);
  const served = new StaticFiles(webRoot);
  const all = webFiles(webRoot).map((f) => ({ ...f, body: readFileSync(path.join(webRoot, f.file)) }));
  const own = `/v/${build}`;
  // Not .html: opened by its own address it's a text, and no code runs without the worker that gives it its data.
  const PAGES = { '/': `${own}/full.txt`, '/companion/': `${own}/companion.txt` };
  const { publishedCsp } = await fromEngine('src/shared/app-csp.ts');
  const { KNOWN_POINTS } = await fromEngine('src/direct/meeting.ts');
  const rules = publishedCsp(new URL(PAGES_URL).host, KNOWN_POINTS).replace(/; frame-ancestors [^;]+/, '');
  const urlOf = (f) => {
    if (PAGES[f.path]) return PAGES[f.path];
    if (f.hashed) return f.path;
    // The page's small scripts and styles: in this build's folder.
    if (/^\/(?:companion\/)?[\w-]+\.(?:js|css)$/.test(f.path)) return `${own}${f.path}`;
    // Everything else (the PDF reader's, the icons) hardly ever changes: one copy for all builds, named by what's in it.
    return `/files/${sha256(f.body).slice(0, 32)}${path.extname(f.path).toLowerCase()}`;
  };
  const moved = new Map(all.filter((f) => !PAGES[f.path]).map((f) => [f.path, urlOf(f)]));
  for (const f of all) if (PAGES[f.path]) f.body = Buffer.from(shellOf(f.body.toString('utf8'), new Map([...moved].filter(([, url]) => url.startsWith(own))), rules));
  const startOf = (page) => new Set([page, ...asked(readFileSync(path.join(webRoot, page === '/' ? 'index.html' : 'companion/index.html'), 'utf8'))]);
  const [full, companion] = [startOf('/'), startOf('/companion/')];
  const files = all.map((f) => ({
    path: f.path,
    url: urlOf(f),
    size: f.body.length,
    sha256: sha256(f.body),
    type: f.path in PAGES ? 'text/html; charset=utf-8' : served.serve(`/${f.file.split('/').map(encodeURIComponent).join('/')}`, {})?.headers['content-type'] ?? 'application/octet-stream',
    // What has to be there to open: the whole Beluga's page, and Companion's.
    start: full.has(f.path),
    ...(companion.has(f.path) ? { companion: true } : {}),
  }));
  return { build, list: { build, version, files }, bodies: new Map(all.map((f) => [urlOf(f), f.body])) };
}

/** Put a file where nothing may ever change under its address: phones keep it for good. */
function settle(out, url, body) {
  const file = path.join(out, fileOf(url));
  if (existsSync(file)) {
    if (!readFileSync(file).equals(body)) throw new Error(`${url} is on the site already with other contents. Nothing may change under that address; was a published version built again in another way? Raise the version.`);
    return false;
  }
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body);
  return true;
}

/** Add a build to the site in `out`. → its name and how many bytes are new */
export async function addBuild(out, webRoot, version) {
  if (!isVersion(version)) throw new Error(`Not a version: ${version}`);
  const { build, list, bodies } = await packBuild(webRoot, version);
  const named = path.join(out, 'v', `${version}.json`);
  if (existsSync(named) && readJson(named).build !== build) throw new Error(`Beluga ${version} is on the site already as build ${readJson(named).build}, and this is ${build}. A published version never changes: raise the version.`);
  let added = 0;
  for (const [url, body] of bodies) if (settle(out, url, body)) added += body.length;
  // The same page in two versions: its list stays the first one's.
  const listed = path.join(out, `v/${build}/files.json`);
  const before = existsSync(listed) ? readJson(listed) : undefined;
  settle(out, `/v/${build}/files.json`, before ? Buffer.from(json({ ...list, version: before.version })) : Buffer.from(json(list)));
  writeFileSync(named, json({ build }));
  return { build, list, added };
}

const versionsOf = (out) =>
  walk(path.join(out, 'v'))
    .filter((f) => isVersion(f.replace(/\.json$/, '')))
    .map((f) => f.replace(/\.json$/, ''))
    .sort(newestFirst);

/** Remove what no kept version needs. `page`: the start page's own files. → what went */
export function prune(out, page, keep = KEEP_VERSIONS) {
  const live = new Set(page);
  for (const version of versionsOf(out).slice(0, keep)) {
    const { build } = readJson(path.join(out, 'v', `${version}.json`));
    live.add(`v/${version}.json`).add(`v/${build}/files.json`);
    for (const f of readJson(path.join(out, `v/${build}/files.json`)).files) live.add(fileOf(f.url));
  }
  const gone = walk(out).filter((f) => !live.has(f));
  for (const f of gone) rmSync(path.join(out, f));
  return gone;
}

/** The whole site: the start page as it is in this checkout, this build, and the versions that were there. */
export async function makeSite(out, webRoot, version) {
  const had = walk(out);
  if (had.length && !had.some((f) => f === '.nojekyll' || f.startsWith('v/'))) throw new Error(`${out} has files in it and isn't the start page's site: pick an empty folder`);
  // Phones may hold the page from before for some minutes: its code stays for one more round.
  const before = existsSync(path.join(out, 'index.html')) ? asked(readFileSync(path.join(out, 'index.html'), 'utf8')).map(fileOf).filter((f) => /^start-\w+\.(?:js|css)$/.test(f)) : [];
  mkdirSync(out, { recursive: true });
  // The build first: when it can't go in, the page stays as it was.
  const added = await addBuild(out, webRoot, version);
  const page = await buildStart(out);
  const gone = prune(out, [...page, ...before]);
  const all = walk(out).map((f) => ({ f, size: readFileSync(path.join(out, f)).length }));
  const size = all.reduce((n, f) => n + f.size, 0);
  if (size > MOST_BYTES) throw new Error(`The site would be ${mb(size)}, and GitHub Pages shows none over 1 GB: lower KEEP_VERSIONS`);
  return { ...added, gone, size, files: all.length, versions: versionsOf(out) };
}

// ---- looking at a site

/** Read a site's files: a folder, or an address. */
function siteAt(where) {
  if (!/^https?:/.test(where)) {
    const dir = path.resolve(where);
    return async (url) => {
      const file = path.join(dir, fileOf(url));
      return existsSync(file) ? readFileSync(file) : undefined;
    };
  }
  return async (url) => {
    for (let tries = 1; ; tries++) {
      try {
        const res = await fetch(new URL(url, where), { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(60_000) });
        if (res.status === 404) return undefined;
        // Too many at once for GitHub: it says so, and wants a pause.
        if (res.status === 429) await new Promise((r) => setTimeout(r, 15_000));
        if (!res.ok) throw new Error(`${url}: ${res.status}`);
        return Buffer.from(await res.arrayBuffer());
      } catch (err) {
        if (tries === 3) throw err;
        await new Promise((r) => setTimeout(r, tries * 1_000));
      }
    }
  };
}

async function each(list, work) {
  const next = list.values();
  await Promise.all(Array.from({ length: 12 }, async () => {
    for (const item of next) await work(item);
  }));
}

/**
 * Everything wrong with a site, in words: this version's files against its list, and the files of `against` (a site made
 * here; `only` some of them) against the same ones there.
 */
export async function problemsOf(where, version, against, only) {
  const site = siteAt(where);
  const got = new Map();
  const read = (url) => got.get(url) ?? got.set(url, site(url)).get(url);
  const named = await read(`/v/${version}.json`);
  if (!named) return [`It has no Beluga ${version} yet`];
  const wrong = [];
  const compare = async (f) => {
    const url = `/${f.replace(/[%?#]/g, encodeURIComponent)}`;
    const theirs = await read(url);
    if (!theirs) wrong.push(`${url} is only in ${against}`);
    else if (!theirs.equals(readFileSync(path.join(against, f)))) wrong.push(`${url} isn't the same as in ${against}`);
  };
  // The page itself is the last to change, as GitHub keeps it for ten minutes: no use in looking further before it has.
  const front = await read('/index.html');
  if (!front) return ['/index.html is missing'];
  if (against) await compare('index.html');
  if (wrong.length) return wrong;
  const { build } = JSON.parse(named.toString());
  const list = await read(`/v/${build}/files.json`);
  if (!list) return [`Build ${build} has no list of files`];
  await each(JSON.parse(list.toString()).files, async (f) => {
    const body = await read(f.url);
    if (!body) wrong.push(`${f.url} is missing`);
    else if (body.length !== f.size || sha256(body) !== f.sha256) wrong.push(`${f.url} isn't what the list says`);
  });
  for (const url of ['/404.html', '/sw.js', '/link.js', ...asked(front.toString())]) if (!(await read(url))) wrong.push(`${url} is missing`);
  // GitHub reads .github and .nojekyll itself and may not show them.
  if (against) await each((only ?? walk(path.resolve(against))).filter((f) => !f.startsWith('.')), compare);
  return [...new Set(wrong)].sort();
}

async function check(where, version, { against, only, wait = 0 } = {}) {
  const until = Date.now() + wait * 60_000;
  for (;;) {
    const wrong = await problemsOf(where, version, against, only).catch((err) => [err.message]);
    if (!wrong.length) return console.log(`${where}: Beluga ${version} is there, and every file is what it should be.`);
    if (Date.now() >= until) throw new Error(`${where} isn't right:\n${wrong.slice(0, 20).map((w) => `  ${w}`).join('\n')}${wrong.length > 20 ? `\n  and ${wrong.length - 20} more` : ''}`);
    console.log(`Not there yet (${wrong[0]}). Looking again in 20 seconds…`);
    await new Promise((r) => setTimeout(r, 20_000));
  }
}

// ---- the real one

const read = (cmd, argv, cwd = root) => execFileSync(cmd, argv, { cwd, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).toString().trim();

/** What's published must be what anyone can build from the repository: a release's own commit, with nothing changed. */
function releasedTree(version) {
  const dirty = read('git', ['status', '--porcelain', '--', 'src', 'packages', 'scripts', 'native', 'package.json', 'package-lock.json']);
  if (dirty) throw new Error(`This checkout has changes that aren't in the release:\n${dirty}`);
  const tag = `v${version}-mac`;
  const at = read('git', ['ls-remote', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`]).split('\n').filter(Boolean).pop()?.split('\t')[0];
  if (!at) throw new Error(`${tag} isn't on GitHub: the page of a version is published from its tag`);
  if (at !== read('git', ['rev-parse', 'HEAD'])) throw new Error(`This checkout isn't ${tag} (${at.slice(0, 9)}): check that one out`);
}

/** Every repository of the organisation with a page of its own is at the same address, and could read what phones keep there. */
async function onlyPage() {
  const all = JSON.parse(read('gh', ['api', `orgs/${PAGES_REPO.split('/')[0]}/repos?per_page=100`, '--paginate', '--slurp'])).flat();
  const others = all.filter((r) => r.has_pages && r.full_name.toLowerCase() !== PAGES_REPO.toLowerCase()).map((r) => r.full_name);
  if (others.length) throw new Error(`${others.join(', ')} has a GitHub page too, at the start page's address. Turn it off first: its code could open everyone's computers.`);
}

async function push(webRoot, version, yes) {
  await onlyPage();
  releasedTree(version);
  try {
    read('gh', ['api', `repos/${PAGES_REPO}`, '--jq', '.full_name']);
  } catch (err) {
    throw new Error(`Can't see ${PAGES_REPO} on GitHub (packages/start/repo/LOCKDOWN.md says how it's made): ${String(err.stderr ?? err.message).trim()}`);
  }
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-start-'));
  try {
    execFileSync('gh', ['repo', 'clone', PAGES_REPO, dir, '--', '--depth', '1'], { stdio: 'inherit' });
    if (!walk(dir).includes('.nojekyll')) {
      // The first time: nothing in it but what GitHub may have put there.
      for (const f of walk(dir)) rmSync(path.join(dir, f));
    }
    const site = await makeSite(dir, webRoot, version);
    say(site, version);
    read('git', ['add', '-A'], dir);
    const changed = read('git', ['diff', '--cached', '--name-only', '-z'], dir).split('\0').filter(Boolean);
    if (!changed.length) console.log(`${PAGES_REPO} has Beluga ${version} already.`);
    else if (!yes) return console.log(`\n${changed.length} files would change on ${PAGES_REPO}. Nothing was pushed: add --yes to publish.`);
    else {
      read('git', ['commit', '-m', `Beluga ${version}`], dir);
      execFileSync('git', ['push', 'origin', 'HEAD:main'], { cwd: dir, stdio: 'inherit' });
    }
    await check(PAGES_URL, version, { against: dir, only: changed.filter((f) => existsSync(path.join(dir, f))), wait: 15 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function say(site, version) {
  const size = (pick) => site.list.files.filter(pick).reduce((n, f) => n + f.size, 0);
  console.log(`Beluga ${version} is build ${site.build}: ${site.list.files.length} files, ${mb(site.added)} of them new.`);
  console.log(`To open, a phone gets ${mb(size((f) => f.start))} (Companion: ${mb(size((f) => f.companion))}), before compression.`);
  console.log(`The site: ${site.files} files, ${mb(site.size)}, ${site.versions.length} version${site.versions.length === 1 ? '' : 's'} (${site.versions.at(-1)} to ${site.versions[0]})${site.gone.length ? `; ${site.gone.length} files no version needs are gone` : ''}.`);
}

function args(argv) {
  const out = { flags: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (['--out', '--check', '--against', '--root', '--version', '--wait'].includes(a)) {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new Error(`${a} needs a value`);
      out[a.slice(2)] = value;
    } else if (['--push', '--yes'].includes(a)) out.flags.add(a.slice(2));
    else throw new Error(`Unknown argument: ${a}`);
  }
  return out;
}

async function main() {
  const opts = args(process.argv.slice(2));
  const version = opts.version ?? readJson(path.join(root, 'packages/mac/package.json')).version;
  const webRoot = path.resolve(opts.root ?? path.join(root, 'packages/mac/dist'));
  if ([opts.out, opts.check, opts.flags.has('push')].filter(Boolean).length !== 1) throw new Error('Say one of --out <folder>, --check <address or folder>, --push');
  if (opts.check) return check(opts.check, version, { against: opts.against && path.resolve(opts.against), wait: Number(opts.wait ?? 0) });
  if (opts.flags.has('push')) return push(webRoot, version, opts.flags.has('yes'));
  const out = path.resolve(opts.out);
  say(await makeSite(out, webRoot, version), version);
  await check(out, version);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((err) => {
    console.error(`publish-start-page: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
