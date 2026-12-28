import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { tarCommand } from '../src/shared/tar.js';

const INSTALL = path.resolve('scripts/install.sh');
const LAUNCHER = path.resolve('scripts/server-launcher.sh');

/** A bundle shaped like build-server.mjs's, whose "Node" is a shell script: installs in a blink. */
function fakeBundle(version: string): string {
  const stage = mkdtempSync(path.join(os.tmpdir(), 'beluga-fake-bundle-'));
  const top = path.join(stage, 'beluga');
  for (const dir of ['bin', 'node', 'daemon/dist']) mkdirSync(path.join(top, dir), { recursive: true });
  writeFileSync(path.join(top, 'bin/beluga'), readFileSync(LAUNCHER));
  // "node cli.js <command>": version says which bundle this is; status says nothing runs.
  writeFileSync(path.join(top, 'node/node'), `#!/bin/sh\n[ "$1" = --version ] && exit 0\ncase $2 in version) echo "Beluga ${version} from $BELUGA_SERVER_ROOT" ;; status) exit 1 ;; esac\n`);
  writeFileSync(path.join(top, 'daemon/dist/cli.js'), '');
  chmodSync(path.join(top, 'bin/beluga'), 0o755);
  chmodSync(path.join(top, 'node/node'), 0o755);
  const tarball = path.join(stage, 'beluga-server.tar.gz');
  execFileSync(tarCommand(), ['-czf', tarball, '-C', stage, 'beluga']);
  return tarball;
}

const install = (home: string, tarball: string): string =>
  execFileSync('sh', [INSTALL], { env: { PATH: process.env.PATH, HOME: home, BELUGA_DOWNLOAD_URL: `file://${tarball}` }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

describe.skipIf(process.platform === 'win32')('the install script', () => {
  it('installs to ~/.beluga/server and links beluga into ~/.local/bin, no sudo; running it again updates in place', () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'beluga-install-home-'));
    const first = install(home, fakeBundle('1.0.0'));
    const server = path.join(home, '.beluga', 'server');
    expect(first).toContain(`Installed Beluga 1.0.0 from ${server}`);
    expect(first).toContain("isn't on your PATH yet");
    expect(first).toContain('Next: `beluga setup`');
    const link = path.join(home, '.local', 'bin', 'beluga');
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toBe(path.join(server, 'bin', 'beluga'));
    // Through the link, the launcher finds its own folder.
    expect(execFileSync(link, ['version'], { encoding: 'utf8' }).trim()).toBe(`Beluga 1.0.0 from ${server}`);

    const second = install(home, fakeBundle('1.1.0'));
    expect(second).toContain('Installed Beluga 1.1.0');
    expect(execFileSync(link, ['version'], { encoding: 'utf8' })).toContain('1.1.0');
    expect(existsSync(`${server}.old`)).toBe(false);
  });
});

/**
 * A bundle whose Beluga runs, as far as the installer sees: the file `running` holds the version that's
 * up. `stop` first runs `onStop`; a version named in `broken` never starts.
 */
function runningBundle(home: string, version: string, opts: { readonly onStop?: string; readonly broken?: boolean } = {}): string {
  const tarball = fakeBundle(version);
  const stage = path.dirname(tarball);
  const state = path.join(home, 'running');
  writeFileSync(
    path.join(stage, 'beluga/node/node'),
    `#!/bin/sh
[ "$1" = --version ] && exit 0
case $2 in
  version) echo "Beluga ${version}" ;;
  status) [ -f '${state}' ] ;;
  stop) rm -f '${state}'; ${opts.onStop ?? ':'} ;;
  up) ${opts.broken ? 'exit 1' : `echo '${version}' > '${state}'`} ;;
esac
`,
  );
  execFileSync(tarCommand(), ['-czf', tarball, '-C', stage, 'beluga']);
  return tarball;
}

describe.skipIf(process.platform === 'win32')('an update of a Beluga that runs', () => {
  const setUp = (onStop?: string): { home: string; server: string; up: () => string; version: () => string } => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'beluga-update-home-'));
    install(home, runningBundle(home, '1.0.0', onStop ? { onStop } : {}));
    writeFileSync(path.join(home, 'running'), '1.0.0\n');
    const server = path.join(home, '.beluga/server');
    return {
      home,
      server,
      up: () => (existsSync(path.join(home, 'running')) ? readFileSync(path.join(home, 'running'), 'utf8').trim() : ''),
      version: () => execFileSync(path.join(server, 'bin/beluga'), ['version'], { encoding: 'utf8' }).trim(),
    };
  };

  it.each(['TERM', 'KILL'])('goes on to the new version when stopping Beluga ends the installer with it (SIG%s)', async (sig) => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'beluga-pid-'));
    const pidFile = path.join(home, 'pid');
    // As when an agent or a terminal inside Beluga runs the update: its whole process group goes.
    const b = setUp(`kill -${sig} -"$(cat '${pidFile}')"; sleep 0.3`);
    const child = spawn('sh', ['-c', `echo $$ > '${pidFile}'; exec sh '${INSTALL}'`], {
      detached: true,
      stdio: 'ignore',
      env: { PATH: process.env.PATH, HOME: b.home, BELUGA_DOWNLOAD_URL: `file://${runningBundle(b.home, '1.1.0')}` },
    });
    await new Promise((r) => child.once('exit', r));
    await vi.waitFor(() => expect(b.up()).toBe('1.1.0'), { timeout: 10_000, interval: 50 });
    expect(b.version()).toBe('Beluga 1.1.0');
    await vi.waitFor(() => expect(readdirSync(path.join(b.home, '.beluga'))).toEqual(['server']), { timeout: 5_000, interval: 50 });
  });

  it('puts the old version back, running, when the new one doesn’t start', () => {
    const b = setUp();
    let said = '';
    try {
      install(b.home, runningBundle(b.home, '1.1.0', { broken: true }));
    } catch (err) {
      said = String((err as { stderr?: string }).stderr);
    }
    expect(said).toContain('the version from before is back');
    expect(b.version()).toBe('Beluga 1.0.0');
    expect(b.up()).toBe('1.0.0');
    expect(readdirSync(path.join(b.home, '.beluga'))).toEqual(['server']);
  });
});
