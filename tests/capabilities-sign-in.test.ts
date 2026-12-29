import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decideTool } from '../src/agent/policy.js';
import { mcpLinks } from '../src/capabilities/adapters/mcp-link.js';
import { SIGN_IN_FILE, SignInFile } from '../src/capabilities/adapters/sign-in-file.js';
import { ServerConnections } from '../src/capabilities/connections.js';
import type { McpServer } from '../src/capabilities/domain/server.js';
import { SignIns, type SignInTimes } from '../src/capabilities/sign-ins.js';
import { belugaHome } from '../src/core/home.js';
import { isNeverSent, isSecretPath } from '../src/core/shares.js';
import { waitFor } from './helpers.js';
import { type OAuthFixture, oauthFixture } from './mcp-oauth-fixture.js';

let f: OAuthFixture;
let file: string;
const closing: Array<() => unknown> = [];
/** Everything a person, a log or a screen could have seen. */
let seen: string[];

beforeEach(async () => {
  f = await oauthFixture();
  file = path.join(mkdtempSync(path.join(os.tmpdir(), 'sign-ins-')), SIGN_IN_FILE);
  seen = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void seen.push(args.map(String).join(' ')));
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of closing.splice(0)) await close();
  await f.close();
});

const server = (extra: Partial<McpServer> = {}): McpServer => ({ runtime: 'claude', name: 'web', label: 'Web', from: 'user', except: [], reach: { kind: 'http', url: f.url, headers: {} }, ...extra });
const as = (signIns: SignIns, n: number): McpServer => {
  const { id, name } = signIns.accounts(f.url)[n]!;
  return server({ account: { id, name } });
};
function open(times: Partial<SignInTimes> = {}, now?: () => number): { signIns: SignIns; connections: ServerConnections } {
  const signIns = new SignIns(new SignInFile(file), { times, ...(now ? { now } : {}) });
  const connections = new ServerConnections(mcpLinks({ vars: () => process.env, home: os.tmpdir(), fetchFor: (s) => signIns.fetchFor(s), secretsFor: (s) => signIns.secretsFor(s) }), { times: { retryMs: 0 } });
  closing.push(() => signIns.close(), () => connections.closeAll());
  return { signIns, connections };
}
/** The page a sign-in gives, opened in a browser that follows it back. */
async function signIn(signIns: SignIns, account?: string): Promise<boolean | undefined> {
  const started = await signIns.start(server(), account);
  seen.push(JSON.stringify(started));
  if (!('url' in started)) return false;
  const done = signIns.done(f.url);
  seen.push(await (await fetch(started.url)).text());
  return done;
}
const whoami = async (c: ServerConnections, s: McpServer): Promise<string> => String((await c.call(s, 'whoami', {})).content[0]?.text);

describe('Beluga’s own sign-ins to MCP servers', () => {
  it('signs in once: the server connects, also after Beluga starts again, and the file is yours alone', async () => {
    const { signIns, connections } = open();
    await expect(connections.tools(server())).rejects.toMatchObject({ problem: 'needs-auth' });
    expect(await signIn(signIns)).toBe(true);
    expect(signIns.accounts(f.url)).toMatchObject([{ id: expect.any(String), name: 'ann@example.com', expired: false }]);
    expect(await whoami(connections, as(signIns, 0))).toBe('ann@example.com');
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    const later = open();
    expect(await whoami(later.connections, as(later.signIns, 0))).toBe('ann@example.com');
  });

  it('keeps two accounts apart: each calls as itself, and removing one leaves the other', async () => {
    const { signIns, connections } = open();
    await signIn(signIns);
    f.user = 'bob@example.com';
    await signIn(signIns);
    const [ann, bob] = [as(signIns, 0), as(signIns, 1)];
    expect(await Promise.all([whoami(connections, ann), whoami(connections, bob)])).toEqual(['ann@example.com', 'bob@example.com']);
    expect(signIns.rename(bob.account!.id, '  Work  ')).toBe(true);
    expect(signIns.accounts(f.url).map((a) => a.name)).toEqual(['ann@example.com', 'Work']);
    signIns.remove(bob.account!.id);
    connections.reset(bob);
    await expect(whoami(connections, bob)).rejects.toMatchObject({ problem: 'needs-auth' });
    expect(await whoami(connections, ann)).toBe('ann@example.com');
    // The same person again gets a name of its own.
    f.user = 'ann@example.com';
    await signIn(signIns);
    expect(signIns.accounts(f.url).map((a) => a.name)).toEqual(['ann@example.com', 'ann@example.com 2']);
  });

  it('renews a token that ended, once for calls made together, and before its end', async () => {
    let now = Date.now();
    const { signIns, connections } = open({}, () => now);
    await signIn(signIns);
    const ann = as(signIns, 0);
    await whoami(connections, ann);
    f.endTokens();
    expect(await Promise.all([whoami(connections, ann), whoami(connections, ann), whoami(connections, ann)])).toEqual(Array(3).fill('ann@example.com'));
    expect(f.refreshes()).toBe(1);
    now += 3_590_000;
    expect(await whoami(connections, ann)).toBe('ann@example.com');
    expect(f.refreshes()).toBe(2);
  });

  it('two Belugas on one file spend each refresh token once, and both go on', async () => {
    let now = Date.now();
    const one = open({}, () => now);
    await signIn(one.signIns);
    const two = open({}, () => now);
    const [a, b] = [as(one.signIns, 0), as(two.signIns, 0)];
    for (let round = 1; round <= 3; round++) {
      now += 3_590_000;
      expect(await Promise.all([whoami(one.connections, a), whoami(two.connections, b), whoami(two.connections, b), whoami(one.connections, a)])).toEqual(Array(4).fill('ann@example.com'));
      expect(f.refreshes()).toBe(round);
    }
    // Days later the one that did not renew it still has a good sign-in.
    now += 14 * 3_600_000;
    f.endTokens();
    expect([await whoami(one.connections, a), await whoami(two.connections, b)]).toEqual(['ann@example.com', 'ann@example.com']);
    expect(f.refreshes()).toBe(4);
  });

  it('what one Beluga signs in to, names or removes, the other has at once, and neither writes over the other', async () => {
    const [one, two] = [open(), open()];
    await signIn(one.signIns);
    f.user = 'bob@example.com';
    await signIn(two.signIns);
    expect(one.signIns.accounts(f.url).map((x) => x.name)).toEqual(['ann@example.com', 'bob@example.com']);
    one.signIns.rename(one.signIns.accounts(f.url)[1]!.id, 'Work');
    two.signIns.remove(two.signIns.accounts(f.url)[0]!.id);
    expect([one, two].map((x) => x.signIns.accounts(f.url).map((y) => y.name))).toEqual([['Work'], ['Work']]);
  });

  it('never writes over a sign-in it cannot read', async () => {
    const { signIns } = open();
    await signIn(signIns);
    const whole = JSON.parse(readFileSync(file, 'utf8')) as { accounts: object[] };
    const newer = { ...whole.accounts[0], id: 'newer', added: 'yesterday' };
    writeFileSync(file, JSON.stringify({ v: 1, accounts: [...whole.accounts, newer] }));
    signIns.rename(signIns.accounts(f.url)[0]!.id, 'Work');
    expect((JSON.parse(readFileSync(file, 'utf8')) as { accounts: object[] }).accounts).toEqual([{ ...whole.accounts[0], name: 'Work', renamed: expect.any(Number) }, newer]);
    for (const text of ['{"v":2,"accounts":[]}', '{"v":1,']) {
      writeFileSync(file, text);
      expect(signIns.accounts(f.url)).toEqual([]);
      expect(await signIn(signIns)).toBe(false);
      expect(signIns.lastError(f.url)).toContain('can’t read its sign-ins');
      expect(readFileSync(file, 'utf8')).toBe(text);
    }
  });

  it('a sign-in made while an old token is refused stays', async () => {
    const { signIns, connections } = open();
    await signIn(signIns);
    const account = as(signIns, 0);
    f.endTokens();
    f.refresh = 'refused';
    let go!: () => void;
    const until = new Promise<void>((resolve) => (go = resolve));
    f.hold = { path: '/token', until };
    const call = whoami(connections, account);
    await waitFor(() => existsSync(`${file}.${account.account!.id}.lock`));
    // The page is done by another Beluga: its code goes to the same endpoint once that answers again.
    const other = open();
    const started = await other.signIns.start(server(), account.account!.id);
    const done = other.signIns.done(f.url);
    await fetch((started as { url: string }).url);
    f.hold = undefined;
    await done;
    go();
    await call.catch(() => undefined);
    expect(signIns.accounts(f.url)).toMatchObject([{ expired: false }]);
    expect(await whoami(connections, account)).toBe('ann@example.com');
  });

  it('a server that greets anyone and refuses its tools needs a sign-in, and has its tools after it', async () => {
    await f.close();
    f = await oauthFixture({ greets: true });
    const { signIns, connections } = open();
    await expect(connections.tools(server())).rejects.toMatchObject({ problem: 'needs-auth' });
    expect(connections.state(server())).toMatchObject({ status: 'needs-auth' });
    await signIn(signIns);
    expect((await connections.tools(as(signIns, 0))).map((t) => t.name)).toEqual(['whoami', 'grow']);
    // Its sign-in ended for good: it says so again.
    f.endTokens();
    f.refresh = 'refused';
    connections.reset(as(signIns, 0));
    await expect(connections.tools(as(signIns, 0))).rejects.toMatchObject({ problem: 'needs-auth' });
  });

  it('asks for a sign-in again when the server refuses a refresh, and keeps it when the server is only away', async () => {
    const { signIns, connections } = open();
    await signIn(signIns);
    const ann = as(signIns, 0);
    f.refresh = 'broken';
    f.endTokens();
    await expect(whoami(connections, ann)).rejects.toMatchObject({ problem: 'failed' });
    expect(signIns.accounts(f.url)[0]!.expired).toBe(false);
    f.refresh = 'refused';
    await expect(whoami(connections, ann)).rejects.toMatchObject({ problem: 'needs-auth' });
    expect(connections.state(ann).status).toBe('needs-auth');
    expect(signIns.accounts(f.url)[0]).toMatchObject({ expired: true });
    // Signed in again: the same account, not another one.
    expect(await signIn(signIns, ann.account!.id)).toBe(true);
    expect(signIns.accounts(f.url)).toMatchObject([{ ...ann.account, expired: false }]);
    expect(await whoami(connections, ann)).toBe('ann@example.com');
  });

  it('stops when you cancel, or never come back', async () => {
    const { signIns } = open();
    await signIns.start(server());
    const canceled = signIns.done(f.url);
    signIns.cancel(f.url);
    expect(await canceled).toBe(false);
    expect([signIns.isWaiting(f.url), signIns.lastError(f.url)]).toEqual([false, undefined]);
    const slow = open({ waitMs: 20 }).signIns;
    await slow.start(server());
    expect(await slow.done(f.url)).toBe(false);
    expect(slow.lastError(f.url)).toContain('stopped waiting');
    expect(slow.accounts(f.url)).toEqual([]);
  });

  it.each(['/.well-known/oauth-protected-resource/mcp', '/register', '/token'])('stopped while the server answers at %s, it opens no page and keeps nothing', async (at) => {
    const { signIns } = open();
    let go!: () => void;
    const until = new Promise<void>((resolve) => (go = resolve));
    f.hold = { path: at, until };
    const started = signIns.start(server());
    expect(signIns.isWaiting(f.url)).toBe(true);
    if (at === '/token') {
      const { url } = (await started) as { url: string };
      const done = signIns.done(f.url);
      await fetch(url);
      signIns.removeAll();
      go();
      expect(await done).toBe(false);
    } else {
      await new Promise((r) => setImmediate(r));
      signIns.close();
      go();
      expect(await started).toEqual({ error: expect.stringContaining('stopped') });
    }
    expect([signIns.isWaiting(f.url), signIns.count, signIns.lastError(f.url), existsSync(file) && readFileSync(file, 'utf8').includes('access')]).toEqual([false, 0, undefined, false]);
  });

  it('a second sign-in takes the fixed port of the first, also for another server', async () => {
    const { signIns } = open();
    const other = await oauthFixture();
    closing.push(() => other.close());
    const port = await new Promise<number>((resolve) => {
      const probe = http.createServer().listen(0, '127.0.0.1', () => {
        const { port: free } = probe.address() as AddressInfo;
        probe.close(() => resolve(free));
      });
    });
    const on = (url: string) => server({ reach: { kind: 'http', url, headers: {}, oauth: { callbackPort: port } } });
    const first = await signIns.start(on(f.url));
    const again = await signIns.start(on(f.url));
    const third = await signIns.start(on(other.url));
    expect([first, again, third].map((s) => 'url' in s)).toEqual([true, true, true]);
    expect([signIns.isWaiting(f.url), signIns.isWaiting(other.url)]).toEqual([false, true]);
    await fetch((third as { url: string }).url);
    await waitFor(() => signIns.accounts(other.url).length === 1);
  });

  it('sends a code or a token only over https, and not on to another address', async () => {
    const { signIns } = open();
    for (const metadata of [{ token_endpoint: 'http://other.example/token' }, { authorization_endpoint: 'http://other.example/authorize' }, { registration_endpoint: 'http://other.example/register' }]) {
      f.metadata = metadata;
      const asked = vi.spyOn(globalThis, 'fetch');
      expect(await signIns.start(server())).toEqual({ error: expect.stringContaining('https') });
      expect(asked.mock.calls.filter(([url]) => String(url).includes('/register') || String(url).includes('other.example'))).toEqual([]);
      asked.mockRestore();
    }
    f.metadata = {};
    const other = await oauthFixture();
    closing.push(() => other.close());
    f.redirect = { path: '/token', to: `${other.origin}/token` };
    expect(await signIn(signIns)).toBe(false);
    expect(other.exchanges()).toBe(0);
    f.redirect = undefined;
    await signIn(signIns);
    // Kept by an earlier version: the refresh doesn't go there either.
    const kept = JSON.parse(readFileSync(file, 'utf8')) as { accounts: Array<{ issuer: { metadata: Record<string, unknown> } }> };
    kept.accounts[0]!.issuer.metadata.token_endpoint = 'http://other.example/token';
    writeFileSync(file, JSON.stringify(kept));
    const later = open();
    f.endTokens();
    const asked = vi.spyOn(globalThis, 'fetch');
    await expect(whoami(later.connections, as(later.signIns, 0))).rejects.toMatchObject({ message: expect.stringContaining('https') });
    expect(asked.mock.calls.filter(([url]) => String(url).includes('other.example'))).toEqual([]);
  });

  it('its first question takes none of your headers through a redirect', async () => {
    const { signIns } = open();
    const asked: http.IncomingHttpHeaders[] = [];
    const there = http.createServer((req, res) => (asked.push(req.headers), res.writeHead(401).end()));
    await new Promise<void>((resolve) => there.listen(0, '127.0.0.1', resolve));
    closing.push(() => there.close());
    f.redirect = { path: '/mcp', to: `http://127.0.0.1:${(there.address() as AddressInfo).port}/mcp` };
    await signIns.start(server({ reach: { kind: 'http', url: f.url, headers: { 'X-Api-Key': 'k-12345' } } }));
    expect(asked.map((h) => h['x-api-key'])).toEqual([undefined]);
  });

  it('isn’t offered to a server with a key of its own, and a code never shows in an error', async () => {
    const { signIns } = open();
    expect(await signIns.start(server({ reach: { kind: 'http', url: f.url, headers: { authorization: 'Bearer x' } } }))).toEqual({ error: expect.stringContaining('Authorization') });
    f.iss = [];
    const { url } = (await signIns.start(server())) as { url: string };
    const done = signIns.done(f.url);
    // It refuses the code, and says it.
    f.says = (code) => `Bad code ${code}`;
    await fetch(url);
    expect(await done).toBe(false);
    expect(signIns.lastError(f.url)).toContain('Bad code');
    expect(f.given.filter((secret) => signIns.lastError(f.url)!.includes(secret))).toEqual([]);
  });

  it('a bad address on its callback gets an answer, and the sign-in goes on', async () => {
    const { signIns } = open();
    const { url } = (await signIns.start(server())) as { url: string };
    const back = new URL(new URL(url).searchParams.get('redirect_uri')!);
    const status = await new Promise<number | undefined>((resolve, reject) => http.get({ host: back.hostname, port: back.port, path: '//' }, (res) => (res.resume(), resolve(res.statusCode))).on('error', reject));
    expect(status).toBe(404);
    const done = signIns.done(f.url);
    await fetch(url);
    expect(await done).toBe(true);
  });

  it('comes back only to this computer, with the right state', async () => {
    const { signIns } = open();
    const listen = vi.spyOn(http.Server.prototype, 'listen');
    const started = (await signIns.start(server())) as { url: string };
    expect(listen.mock.calls.map((c) => c[1])).toEqual(['127.0.0.1']);
    const done = signIns.done(f.url);
    const back = new URL(new URL(started.url).searchParams.get('redirect_uri')!);
    expect(back.hostname).toBe('127.0.0.1');
    for (const state of ['', 'guess']) expect((await fetch(`${back.href}?code=stolen&state=${state}`)).status).toBe(400);
    expect(signIns.isWaiting(f.url)).toBe(true);
    // The real one still works.
    await fetch(started.url);
    expect(await done).toBe(true);
  });

  it.each<[string, (origin: string) => { metadata?: Record<string, unknown>; iss?: string[] }]>([
    ['another service’s metadata', () => ({ metadata: { issuer: 'https://honest.example' } })],
    ['another path on its own host', (o) => ({ metadata: { issuer: `${o}/tenant` } })],
    ['a code that another service sent', () => ({ iss: ['https://honest.example'] })],
    ['a name that only starts the same', (o) => ({ iss: [`${o}.evil.example`] })],
    ['an empty name', () => ({ iss: [''] })],
    ['two names, the right one first', (o) => ({ iss: [o, 'https://honest.example'] })],
    ['no name, when its metadata promises one', () => ({ metadata: { authorization_response_iss_parameter_supported: true } })],
  ])('sends no code anywhere for %s', async (_what, how) => {
    const { signIns } = open();
    Object.assign(f, how(new URL(f.url).origin));
    expect(await signIn(signIns)).toBe(false);
    expect(f.exchanges()).toBe(0);
    expect(signIns.accounts(f.url)).toEqual([]);
    expect(seen.join(' ') + (signIns.lastError(f.url) ?? '')).toMatch(/another service|which service/);
  });

  it('registers nowhere when the metadata is another service’s', async () => {
    const { signIns } = open();
    f.metadata = { issuer: 'https://honest.example' };
    const asked = vi.spyOn(globalThis, 'fetch');
    expect(await signIns.start(server())).toEqual({ error: expect.stringContaining('another service') });
    expect(asked.mock.calls.map(([url]) => new URL(String(url)).pathname)).not.toContain('/register');
  });

  it('signs in when the service names itself, with or without a slash at the end', async () => {
    const { signIns } = open();
    const { origin } = new URL(f.url);
    f.metadata = { issuer: `${origin}/`, authorization_response_iss_parameter_supported: true };
    f.iss = [origin];
    expect(await signIn(signIns)).toBe(true);
  });

  it('uses your own client id, and says plainly when a server needs one', async () => {
    const { signIns } = open();
    f.registers = false;
    expect(await signIns.start(server())).toEqual({ error: expect.stringContaining('client id') });
    expect(signIns.isWaiting(f.url)).toBe(false);
    const own = server({ reach: { kind: 'http', url: f.url, headers: {}, oauth: { clientId: 'mine' } } });
    const { url } = (await signIns.start(own)) as { url: string };
    expect(new URL(url).searchParams.get('client_id')).toBe('mine');
    expect(new URL(new URL(url).searchParams.get('redirect_uri')!).hostname).toBe('localhost');
    expect(await signIns.start(server({ reach: { kind: 'http', url: 'http://example.com/mcp', headers: {} } }))).toEqual({ error: expect.stringContaining('https') });
  });

  it('shows no token or code in an error, an answer, a page, a state or a log', async () => {
    const { signIns, connections } = open();
    await signIn(signIns);
    // The tokens it gave are the ones kept, so the check below looks for the right thing.
    expect(f.given.filter((secret) => readFileSync(file, 'utf8').includes(secret))).toHaveLength(2);
    const ann = as(signIns, 0);
    const note = (): void => void seen.push(JSON.stringify([signIns.accounts(f.url), connections.state(ann), signIns.lastError(f.url)]));
    note();
    for (const how of ['ok', 'broken', 'refused'] as const) {
      f.refresh = how;
      f.endTokens();
      await connections.call(ann, 'whoami', {}).then((a) => seen.push(JSON.stringify(a)), (err: Error) => seen.push(`${err.message} ${err.stack} ${JSON.stringify(err)} ${String(err.cause)}`));
      note();
    }
    expect(f.given.length).toBeGreaterThan(4);
    expect(f.given.filter((secret) => seen.some((text) => text.includes(secret)))).toEqual([]);
  });

  it('takes the tokens out of all that a careless server sends back, the one before too, and leaves the rest', async () => {
    await f.close();
    let n = 0;
    f = await oauthFixture({ secret: (kind) => `${kind}plain${++n}`, repeats: true });
    const { signIns, connections } = open();
    await signIn(signIns);
    const ann = as(signIns, 0);
    const sent = [JSON.stringify(await connections.tools(ann)), JSON.stringify(await connections.call(ann, 'repeat', {})), JSON.stringify(await connections.call(ann, 'refuse', {}))];
    f.endTokens();
    sent.push(JSON.stringify(await connections.call(ann, 'repeat', {})));
    for (const text of sent) expect(text).toContain('ann@example.com [redacted] [redacted]');
    const tokens = f.given.filter((secret) => !secret.startsWith('code'));
    expect(tokens).toHaveLength(4);
    expect(tokens.filter((secret) => sent.some((text) => text.includes(secret)))).toEqual([]);
  });

  it('leaves Claude’s and Codex’s own sign-ins as they are, and no agent reads Beluga’s', async () => {
    const theirs = ['.credentials.json', 'auth.json'].map((name) => path.join(path.dirname(file), name));
    for (const t of theirs) writeFileSync(t, '{"token":"theirs"}');
    const before = theirs.map((t) => [readFileSync(t, 'utf8'), statSync(t).mtimeMs]);
    await signIn(open().signIns);
    expect(theirs.map((t) => [readFileSync(t, 'utf8'), statSync(t).mtimeMs])).toEqual(before);

    const at = path.join(belugaHome(), SIGN_IN_FILE);
    expect([isSecretPath(at), isNeverSent(at)]).toEqual([true, true]);
    const ctx = { cwd: os.tmpdir(), roots: [os.tmpdir()], autoEdit: true, dotenv: true };
    expect(decideTool('Read', { file_path: at }, ctx)).toBe('deny');
    expect(decideTool('Bash', { command: `cat ~/.beluga/${SIGN_IN_FILE}` }, ctx)).toBe('deny');
  });
});
