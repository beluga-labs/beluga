#!/usr/bin/env node
// Release Beluga for Mac by hand: build it, sign the update, and put it on GitHub so every
// installed copy finds it (they read releases/latest/download/latest.json).
//
//   node scripts/release-mac.mjs --notes notes.md            build, then create the release
//   node scripts/release-mac.mjs --notes-text "Faster" --dry-run   build only; print what it would upload
//   node scripts/release-mac.mjs --set-version 0.5.0          set the app's version (then commit it)
//
// Options:
//   --notes <file> | --notes-text <text>   release notes (markdown; shown in the app's update sheet)
//   --tag <tag>        default v<version>-mac (CI's npm releases use v<version>)
//   --skip-build       reuse what the last `npm run app:build` made
//   --dry-run          build and write latest.json, but don't touch GitHub
//   --force            release even if GitHub's latest release isn't older
//   --no-start-page    release without putting this version on the start page (beluga-labs.github.io): phones then
//                      open it over the public link (docs/web.md, "Publishing the start page")
//   --no-telemetry     release without usage statistics (otherwise it needs BELUGA_TELEMETRY_URL/KEY/PRODUCT_KEY or ~/.tauri/beluga-telemetry.json)
//   --ad-hoc           sign the app ad hoc instead of with the "Beluga Self-Signed" certificate
//                      ($APPLE_SIGNING_IDENTITY picks another); updates then lose Screen Recording
//   --key <file>       the updater's private key (default ~/.tauri/beluga-updater.key, else
//                      ~/.tauri/klaud-updater.key from before the rename, or $TAURI_SIGNING_PRIVATE_KEY); its password, if any, from
//                      $TAURI_SIGNING_PRIVATE_KEY_PASSWORD or <key>.password
//
// A maintainer's tool: nothing runs it automatically. Needs macOS, gh (logged in) and the key.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const REPO = 'beluga-labs/beluga';
/** What people download is named for the app, whatever the build's productName still says. */
export const APP = 'Beluga';
const root = path.resolve(import.meta.dirname, '..');
const mac = path.join(root, 'packages/mac');
const confFile = path.join(mac, 'src-tauri/tauri.conf.json');
const pkgFile = path.join(mac, 'package.json');

/** The app protocol this checkout speaks (src/ipc/protocol.ts IPC_VERSION), for latest.json's `ipc`. */
export function ipcVersion() {
  const m = /export const IPC_VERSION = (\d+);/.exec(readFileSync(path.join(root, 'src/ipc/protocol.ts'), 'utf8'));
  return m ? Number(m[1]) : undefined;
}

/** "1.2.3" or "v1.2.3-mac" → [1, 2, 3]; undefined when it isn't a version. */
export function versionParts(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(v ?? ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

/** Whether `next` is a newer release than `prev` (a prerelease of the same numbers isn't). */
export function isNewer(next, prev) {
  const a = versionParts(next);
  const b = versionParts(prev);
  if (!a) return false;
  if (!b) return true;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

export const archOf = (nodeArch = process.arch) => (nodeArch === 'arm64' ? 'aarch64' : 'x64');
export const updateAsset = (version, arch) => `${APP}_${version}_${arch}.app.tar.gz`;
export const dmgAsset = (version, arch) => `${APP}_${version}_${arch}.dmg`;
export const assetUrl = (tag, name) => `https://github.com/${REPO}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`;

/** The file every installed copy reads to learn about this release (tauri-plugin-updater's format). */
export function latestJson({ version, notes, pubDate, signature, url, arch, ipc = ipcVersion() }) {
  // `ipc` (BLG-777): the app protocol this release speaks, so an installed app can warn before it
  // updates past what your computers speak.
  return { version, notes, pub_date: pubDate, ...(ipc ? { ipc } : {}), platforms: { [`darwin-${arch}`]: { signature: signature.trim(), url } } };
}

/**
 * One latest.json for every platform: the Mac's (here) and Linux's and Windows' (CI's
 * release-desktop.yml) land on the same release, so each adds its own and keeps the others of the
 * same version. A different version's are dropped: they'd offer an older build.
 */
export function mergeLatest(existing, next) {
  const kept = existing && existing.version === next.version && existing.platforms && typeof existing.platforms === 'object' ? existing.platforms : {};
  return { ...next, platforms: { ...kept, ...next.platforms } };
}

/** The latest.json already on this release, if there is one. */
export function releasedLatest(tag) {
  try {
    return JSON.parse(execFileSync('gh', ['release', 'download', tag, '--repo', REPO, '--pattern', 'latest.json', '--output', '-'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString());
  } catch {
    return undefined;
  }
}

function args(argv) {
  const out = { flags: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (['--notes', '--notes-text', '--tag', '--key', '--set-version'].includes(a)) out[a.slice(2)] = argv[++i];
    else if (a.startsWith('--')) out.flags.add(a.slice(2));
    else throw new Error(`Unknown argument: ${a}`);
  }
  return out;
}

const run = (cmd, argv, opts = {}) => execFileSync(cmd, argv, { stdio: 'inherit', ...opts });
const read = (cmd, argv) => execFileSync(cmd, argv, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

/** Set the app's version in both places it's written (the window reads tauri.conf.json's). */
function setVersion(version) {
  if (!versionParts(version)) throw new Error(`Not a version: ${version}`);
  for (const file of [confFile, pkgFile]) {
    const text = readFileSync(file, 'utf8');
    writeFileSync(file, text.replace(/("version":\s*")[^"]+(")/, `$1${version}$2`));
  }
  console.log(`${APP} for Mac is now ${version} (tauri.conf.json, package.json). Commit it, then release.`);
}

/** The updater's key: its name since the rename, else the one it had before (the same key). */
function defaultKey() {
  const dir = path.join(os.homedir(), '.tauri');
  const named = path.join(dir, 'beluga-updater.key');
  return existsSync(named) ? named : path.join(dir, 'klaud-updater.key');
}

function signingEnv(opts) {
  if (process.env.TAURI_SIGNING_PRIVATE_KEY) return {};
  const key = opts.key ?? defaultKey();
  if (!existsSync(key)) throw new Error(`No updater key at ${key}. See docs/updates.md (or pass --key).`);
  const passFile = `${key}.password`;
  const password = process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? (existsSync(passFile) ? readFileSync(passFile, 'utf8').trim() : '');
  return { TAURI_SIGNING_PRIVATE_KEY: readFileSync(key, 'utf8').trim(), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password };
}

/** Where the maintainer keeps the release's usage-statistics config (beside the updater key): { "url", "key", "productKey" }. */
export const telemetryFile = () => path.join(os.homedir(), '.tauri/beluga-telemetry.json');

/**
 * Usage statistics for the release: BELUGA_TELEMETRY_URL, BELUGA_TELEMETRY_KEY (the agents project)
 * and BELUGA_TELEMETRY_PRODUCT_KEY (Beluga's own project), else the file above. A release without a
 * url and key would quietly stop asking and sending, so it stops here instead, unless
 * --no-telemetry says that's meant. Without a product key, everything goes to the one project.
 */
export function telemetryEnv(opts, file = telemetryFile()) {
  if (opts.flags.has('no-telemetry')) return { BELUGA_TELEMETRY_URL: '', BELUGA_TELEMETRY_KEY: '', BELUGA_TELEMETRY_PRODUCT_KEY: '' };
  if (process.env.BELUGA_TELEMETRY_URL && process.env.BELUGA_TELEMETRY_KEY) return {};
  if (!existsSync(file)) throw new Error(`No usage-statistics config: set BELUGA_TELEMETRY_URL, BELUGA_TELEMETRY_KEY and BELUGA_TELEMETRY_PRODUCT_KEY, or put { "url", "key", "productKey" } in ${file} (Ratel ingest-only keys). --no-telemetry releases without it.`);
  const { url, key, productKey } = JSON.parse(readFileSync(file, 'utf8'));
  if (!url || !key) throw new Error(`${file} needs "url" and "key".`);
  for (const [name, k] of [['key', key], ['productKey', productKey]])
    if (k && !/^rtl_pub_/.test(k)) console.warn(`Warning: "${name}" in ${file} doesn't look like an ingest-only key (rtl_pub_…). Only ship one that can't read anything.`);
  if (!productKey) console.warn(`Warning: no "productKey" in ${file}: Beluga's own statistics go to the agents project too.`);
  return { BELUGA_TELEMETRY_URL: url, BELUGA_TELEMETRY_KEY: key, BELUGA_TELEMETRY_PRODUCT_KEY: productKey ?? '' };
}

/** The certificate releases are signed with when $APPLE_SIGNING_IDENTITY doesn't name another. */
export const CODE_SIGN_IDENTITY = 'Beluga Self-Signed';

/**
 * Whether a designated requirement (`codesign -d -r-`) pins one exact build. An ad-hoc signature's
 * does (`cdhash H"…"`), so macOS forgets Screen Recording and the other privacy grants on every
 * update; a certificate's names the identifier and the certificate, which stay the same.
 */
export const pinsOneBuild = (requirement) => /designated\s*=>\s*cdhash\b/.test(requirement);

/** Sign the app with the same certificate every release, so the permissions people gave it survive updates. */
function codeSignEnv(opts) {
  if (process.env.APPLE_SIGNING_IDENTITY || opts.flags.has('ad-hoc')) return {};
  if (!read('security', ['find-identity', '-v', '-p', 'codesigning']).includes(`"${CODE_SIGN_IDENTITY}"`)) {
    throw new Error(`No "${CODE_SIGN_IDENTITY}" code-signing certificate in the keychain. See docs/updates.md, or pass --ad-hoc (every update then loses its Screen Recording permission).`);
  }
  return { APPLE_SIGNING_IDENTITY: CODE_SIGN_IDENTITY };
}

/** The version GitHub's latest release offers, if there is one with a latest.json. */
function publishedVersion() {
  try {
    return JSON.parse(read('gh', ['release', 'download', '--repo', REPO, '--pattern', 'latest.json', '--output', '-'])).version;
  } catch {
    return undefined;
  }
}

function notesOf(opts) {
  if (opts.notes) return readFileSync(opts.notes, 'utf8').trim();
  return (opts['notes-text'] ?? '').trim();
}

/** The web page as this build made it, with Companion: what the app serves, and what the start page gets a copy of. */
const builtWeb = path.join(mac, 'src-tauri/resources/daemon/web');
/** It goes on the release too: the Linux, Windows and server builds take it from there, so that all have the same. */
export const WEB_ASSET = 'Beluga-web.tar.gz';
const startPage = (...argv) => run(process.execPath, [path.join(root, 'scripts/publish-start-page.mjs'), ...argv, '--root', builtWeb]);

/** The start page's repository is made once, by hand (packages/start/repo/LOCKDOWN.md). Until then there is no page to keep. */
function hasStartPage() {
  try {
    return Boolean(read('gh', ['api', 'repos/beluga-labs/beluga-labs.github.io', '--jq', '.id']));
  } catch (err) {
    if (!/404|Not Found/i.test(`${err.stderr ?? ''}`)) throw err;
    console.log('The start page isn’t online yet: phones open this version over the public link.');
    return false;
  }
}

/** The release's tag on GitHub, at this commit: the start page is published from it, and gh then releases it. */
function pushTag(tag) {
  const head = read('git', ['-C', root, 'rev-parse', 'HEAD']);
  const there = read('git', ['-C', root, 'ls-remote', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`]).split('\n').filter(Boolean).pop()?.split('\t')[0];
  if (there === head) return;
  if (there) throw new Error(`${tag} is on GitHub at ${there.slice(0, 9)}, and this checkout is at ${head.slice(0, 9)}.`);
  read('git', ['-C', root, 'fetch', 'origin', 'main']);
  try {
    read('git', ['-C', root, 'merge-base', '--is-ancestor', head, 'FETCH_HEAD']);
  } catch {
    throw new Error(`This commit (${head.slice(0, 9)}) isn't on GitHub's main: release from an up-to-date main.`);
  }
  read('git', ['-C', root, 'push', 'origin', `${head}:refs/tags/${tag}`]);
}

/**
 * This version's page, online and checked, before anyone is offered the version: a phone takes Beluga's code only from
 * the start page, so an app that came first would send its phones the slow way round.
 */
function publishStartPage(version, tag) {
  try {
    pushTag(tag);
    startPage('--version', version, '--push', '--yes');
  } catch (err) {
    throw new Error(`The start page doesn't have ${APP} ${version}, so nothing was released.\n${err.stderr?.toString().trim() || err.message}\nWhat was pushed can stay. Fix it and run this again with --skip-build, or pass --no-start-page: phones then open this version over the public link.`);
  }
}

function main() {
  const opts = args(process.argv.slice(2));
  if (opts['set-version']) return setVersion(opts['set-version']);
  const version = readJson(confFile).version;
  const pkgVersion = readJson(pkgFile).version;
  if (version !== pkgVersion) throw new Error(`tauri.conf.json says ${version} but packages/mac/package.json says ${pkgVersion}: run --set-version first.`);
  const notes = notesOf(opts);
  if (!notes) throw new Error('Say what changed: --notes <file.md> or --notes-text "…"');
  const tag = opts.tag ?? `v${version}-mac`;
  const dry = opts.flags.has('dry-run');

  if (!dry) {
    const published = publishedVersion();
    if (published && !isNewer(version, published) && !opts.flags.has('force')) {
      throw new Error(`GitHub's latest release is ${published}; ${version} isn't newer, so no installed copy would update. Bump it: --set-version.`);
    }
  }

  const arch = archOf();
  if (!opts.flags.has('skip-build')) {
    console.log(`Building ${APP} ${version} (${arch}) with update signing…`);
    run('npm', ['run', 'app:build'], { cwd: mac, env: { ...process.env, ...signingEnv(opts), ...codeSignEnv(opts), ...telemetryEnv(opts) } });
  }

  // The build names its files for tauri.conf.json's productName; the release names them for the app.
  const built = readJson(confFile).productName;
  const bundle = path.join(mac, 'src-tauri/target/release/bundle');
  const app = path.join(bundle, `macos/${built}.app.tar.gz`);
  const dmg = path.join(bundle, `dmg/${built}_${version}_${arch}.dmg`);
  for (const f of [app, `${app}.sig`, dmg]) if (!existsSync(f)) throw new Error(`Missing ${f}: did the build sign the update? (createUpdaterArtifacts, the key)`);
  // A bundle whose signature doesn't seal its resources opens here but is "damaged" once downloaded.
  try {
    read('codesign', ['--verify', '--deep', '--strict', path.join(bundle, `macos/${built}.app`)]);
  } catch (e) {
    throw new Error(`${built}.app's code signature doesn't verify, so downloaded copies would say "damaged" (signingIdentity in tauri.conf.json):\n${e.stderr ?? e.message}`);
  }
  // The desktop widgets (BLG-309) keep their own sandbox: signing the app with --deep would take it
  // away, and macOS then drops the widgets without a word.
  const widgets = path.join(bundle, `macos/${built}.app/Contents/PlugIns/BelugaWidgets.appex`);
  if (!existsSync(widgets)) throw new Error(`${built}.app has no desktop widgets (Contents/PlugIns/BelugaWidgets.appex): did scripts/build-widgets.mjs run?`);
  const widgetRights = execFileSync('codesign', ['-d', '--entitlements', '-', '--xml', widgets], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  if (!widgetRights.includes('com.apple.security.app-sandbox')) throw new Error(`${built}.app's widgets lost their sandbox entitlement (was the app signed with --deep?), so macOS would drop them`);
  if (!opts.flags.has('ad-hoc')) {
    const requirement = execFileSync('codesign', ['-d', '-r-', path.join(bundle, `macos/${built}.app`)], { stdio: ['ignore', 'pipe', 'pipe'] });
    if (pinsOneBuild(requirement.toString())) {
      throw new Error(`${built}.app is ad-hoc signed, so updating to it would take away Screen Recording and the other permissions. Build it again without --skip-build (it signs with "${CODE_SIGN_IDENTITY}"), or pass --ad-hoc.`);
    }
  }

  const out = path.join(bundle, 'release');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const name = updateAsset(version, arch);
  copyFileSync(app, path.join(out, name));
  copyFileSync(`${app}.sig`, path.join(out, `${name}.sig`));
  copyFileSync(dmg, path.join(out, dmgAsset(version, arch)));
  const signature = readFileSync(`${app}.sig`, 'utf8');
  const latest = mergeLatest(dry ? undefined : releasedLatest(tag), latestJson({ version, notes, pubDate: new Date().toISOString(), signature, url: assetUrl(tag, name), arch }));
  writeFileSync(path.join(out, 'latest.json'), `${JSON.stringify(latest, null, 2)}\n`);
  writeFileSync(path.join(out, 'notes.md'), `${notes}\n`);
  const withPage = !opts.flags.has('no-start-page') && (dry || hasStartPage());
  if (withPage) {
    if (!existsSync(path.join(builtWeb, 'companion/index.html'))) throw new Error(`No built web page in ${builtWeb}: build again without --skip-build`);
    run('tar', ['-czf', path.join(out, WEB_ASSET), '-C', builtWeb, '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  }
  const files = ['latest.json', name, `${name}.sig`, dmgAsset(version, arch), ...(withPage ? [WEB_ASSET] : [])].map((f) => path.join(out, f));
  console.log(`\nReady in ${out}:\n${files.map((f) => `  ${path.basename(f)}`).join('\n')}`);
  if (dry && withPage) startPage('--version', version, '--out', path.join(out, 'start-page'));
  if (dry) return console.log(`\nDry run: nothing uploaded. The release would be ${tag} on ${REPO}, marked latest.`);

  if (withPage) publishStartPage(version, tag);

  let exists = true;
  try {
    read('gh', ['release', 'view', tag, '--repo', REPO]);
  } catch {
    exists = false;
  }
  if (exists) {
    run('gh', ['release', 'upload', tag, ...files, '--repo', REPO, '--clobber']);
    run('gh', ['release', 'edit', tag, '--repo', REPO, '--latest', '--notes-file', path.join(out, 'notes.md')]);
  } else {
    run('gh', ['release', 'create', tag, ...files, '--repo', REPO, '--latest', '--title', `${APP} ${version}`, '--notes-file', path.join(out, 'notes.md')]);
  }
  console.log(`\nReleased ${APP} ${version}: https://github.com/${REPO}/releases/tag/${tag}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main();
  } catch (err) {
    console.error(`release-mac: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
