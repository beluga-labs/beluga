import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentRunInput } from '../src/agent/types.js';
import { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { FACTORY_GIT, GitOwnerBook, cloneGitEnv, credentialHelper, ownerGitEnv } from '../src/factory/git-owner.js';
import { type ReadyDeps, Readying } from '../src/machines/ready.js';
import { deriveKeys, generateSecret } from '../src/net/crypto.js';
import { type Hub, startHub } from '../src/net/hub.js';
import { PeerClient } from '../src/net/peer-client.js';
import { waitFor } from './helpers.js';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const TOKEN_A = 'ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const TOKEN_B = 'ghp_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const TOKEN_F = 'ghp_ffffffffffffffffffffffffffffffffffff';

const dirs: string[] = [];
const tmp = (): string => {
  const d = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-factory-git-')));
  dirs.push(d);
  return d;
};
let hub: Hub | undefined;
const sessions: Session[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.stop();
  await hub?.close();
  hub = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Git with only these variables (and none of the machine's own config). */
const git = (args: string[], env: Readonly<Record<string, string>>, cwd?: string, input?: string): string =>
  execFileSync('git', args, { cwd, input, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: cwd ?? os.tmpdir(), GIT_CONFIG_NOSYSTEM: '1', ...env } });

function book(): { book: GitOwnerBook; helper: string; dir: string } {
  const dir = tmp();
  const b = new GitOwnerBook(path.join(dir, 'git'));
  b.setIdentity(A, { name: 'Ada Lovelace', email: 'ada@example.com' });
  b.setIdentity(B, { name: 'Bo Diddley', email: 'bo@example.com' });
  b.setToken(A, TOKEN_A);
  b.setToken(B, TOKEN_B);
  return { book: b, helper: credentialHelper(path.join(dir, 'bin')), dir };
}

describe('git and GitHub as the work’s owner', () => {
  it('gives a run for A A’s author, committer and token, never B’s', () => {
    const { book: b, helper } = book();
    const a = ownerGitEnv(A, b, helper);
    expect(a.env).toMatchObject({ GIT_AUTHOR_NAME: 'Ada Lovelace', GIT_AUTHOR_EMAIL: 'ada@example.com', GIT_COMMITTER_NAME: 'Ada Lovelace', GIT_COMMITTER_EMAIL: 'ada@example.com', GH_TOKEN: TOKEN_A });
    expect(a.token).toBe('owner');
    expect(JSON.stringify(a.env)).not.toMatch(/Bo Diddley|bo@example|bbbbbbbb/);
    // The helper answers GitHub with the run's own token, and nothing else.
    const fill = (env: Readonly<Record<string, string>>, host: string): string => git(['credential', 'fill'], env, undefined, `protocol=https\nhost=${host}\n\n`);
    expect(fill(a.env, 'github.com')).toContain(`password=${TOKEN_A}`);
    expect(fill(ownerGitEnv(B, b, helper).env, 'github.com')).toContain(`password=${TOKEN_B}`);
    expect(() => fill(a.env, 'gitlab.com')).toThrow();
  });

  it('with no token of A’s the factory’s own is used, and the author is still A', () => {
    const { book: b, helper } = book();
    b.setToken(A, undefined);
    expect(ownerGitEnv(A, b, helper)).toMatchObject({ token: 'none' });
    b.setToken(FACTORY_GIT, TOKEN_F);
    const a = ownerGitEnv(A, b, helper);
    expect(a).toMatchObject({ token: 'factory', env: { GH_TOKEN: TOKEN_F, GIT_AUTHOR_NAME: 'Ada Lovelace' } });
    expect(() => b.setToken(A, 'not a token')).toThrow();
    expect(() => b.setIdentity('../x', { name: 'x', email: 'x@example.com' })).toThrow();
  });

  it('leaves no token in .git/config after a clone', async () => {
    const { book: b, helper } = book();
    const env = cloneGitEnv(A, b, helper)!;
    expect(env.GH_TOKEN).toBe(TOKEN_A);
    // A real clone with that environment: the remote written is the address as given.
    const src = tmp();
    git(['init', '-q', '-b', 'main', src], {});
    git(['-c', 'user.name=x', '-c', 'user.email=x@example.com', 'commit', '-q', '--allow-empty', '-m', 'one'], {}, src);
    const to = path.join(tmp(), 'clone');
    git(['clone', '-q', src, to], env);
    expect(readFileSync(path.join(to, '.git', 'config'), 'utf8')).not.toMatch(/ghp_|x-access-token/);

    // Getting a project ready on a factory: the asking member's token, through the helper, never in the command.
    const ran: Array<{ command: string; env?: Readonly<Record<string, string>> }> = [];
    const deps = {
      name: () => 'build-box',
      home: '/home/k',
      platform: 'linux',
      sh: async (command: string, opts?: { env?: Readonly<Record<string, string>> }) => (ran.push({ command, ...(opts?.env ? { env: opts.env } : {}) }), command.includes(' clone ') ? { code: 0, out: '' } : { code: 127, out: '' }),
      isDir: () => false,
      mkdir: () => undefined,
      readFile: () => undefined,
      projects: () => [],
      origin: async () => undefined,
      addProject: async () => ({ id: 'p' }),
      workOutSetup: async () => undefined,
      gh: async () => 'signed_in' as const,
      system: async () => ({ platform: 'linux' as const, pkg: 'apt' as const, sudo: false, nvm: false }),
      cloneEnv: (asker: string | undefined) => cloneGitEnv(asker, b, helper),
    } as unknown as ReadyDeps;
    const r = new Readying(deps);
    r.start('https://github.com/acme/api.git', undefined, undefined, B);
    await waitFor(() => ran.some((x) => x.command.includes(' clone ')));
    const clone = ran.find((x) => x.command.includes(' clone '))!;
    expect(clone.command).toBe("GIT_TERMINAL_PROMPT=0 git clone 'https://github.com/acme/api.git' '/home/k/projects/api'");
    expect(clone.env?.GH_TOKEN).toBe(TOKEN_B);
  });

  it('a commit made in a run on the daemon shows the owner as author', async () => {
    const { book: b, helper } = book();
    const keys = deriveKeys(generateSecret());
    hub = await startHub({ keys });
    const root = tmp();
    git(['init', '-q', '-b', 'main', root], {});
    const store = new Store(initialState('test', 'ask'));
    const authors: string[] = [];
    const session = new Session({
      zoom: async () => ({ ok: true, message: '' }),
      copy: async () => undefined,
      client: new PeerClient({ url: `ws://127.0.0.1:${hub.port}`, keys, profile: { name: 'build-box', shares: [], agent: true }, reconnect: false }),
      store,
      shares: new ShareService([{ name: 'proj', root, writable: true }]),
      agentCwd: root,
      requestTimeoutMs: 2000,
      agentTimeoutMs: 20_000,
      downloadDir: path.join(root, 'downloads'),
      createAgent: () => ({
        run: async (input: AgentRunInput) => {
          const env = { ...process.env, ...input.env, GIT_CONFIG_NOSYSTEM: '1', HOME: root };
          const made = spawnSync('git', ['commit', '-q', '--allow-empty', '-m', 'overnight work'], { cwd: root, env, encoding: 'utf8' });
          if (made.status !== 0) throw new Error(made.stderr);
          authors.push(execFileSync('git', ['log', '-1', '--format=%an <%ae> / %cn <%ce>'], { cwd: root, encoding: 'utf8' }).trim());
          return 'committed';
        },
      }),
    });
    session.start();
    sessions.push(session);
    await waitFor(() => Boolean(store.getState().self));
    (session.host as unknown as { deps: { workspaces: unknown } }).deps.workspaces = { place: () => ({ cwd: root, additionalDirectories: [], autoEdit: false, onSession: () => undefined }), refresh: async () => undefined };
    // The owner is the item's, whoever sends the message.
    const owners: Record<string, string> = { 'ws:ada': A, 'ws:bo': B };
    session.host.attachOwnerEnv((channel) => (owners[channel] ? ownerGitEnv(owners[channel]!, b, helper).env : undefined));
    session.submit('commit it', { channel: 'ws:ada' });
    await waitFor(() => authors.length === 1);
    session.submit('commit it', { channel: 'ws:bo' });
    await waitFor(() => authors.length === 2);
    expect(authors).toEqual(['Ada Lovelace <ada@example.com> / Ada Lovelace <ada@example.com>', 'Bo Diddley <bo@example.com> / Bo Diddley <bo@example.com>']);
  }, 20_000);
});
