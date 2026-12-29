import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SIGN_IN_FILE, SignInFile } from '../src/capabilities/adapters/sign-in-file.js';
import { DeviceSync } from '../src/capabilities/device-sync.js';
import type { McpServer } from '../src/capabilities/domain/server.js';
import { SharedServers, toShare } from '../src/capabilities/elsewhere.js';
import { SignIns } from '../src/capabilities/sign-ins.js';
import { type OAuthFixture, oauthFixture } from './mcp-oauth-fixture.js';

/** One sign-in on all your computers, against a server that takes each refresh token once. */

const closing: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

const web = (name: string, url: string, extra: Partial<McpServer> = {}): McpServer => ({ runtime: 'claude', name, label: name, from: 'user', except: [], reach: { kind: 'http', url, headers: {} }, ...extra });

/** Your computers, by id. `asleep` ones hear nothing. The clock is one for all. */
function computers(...ids: string[]) {
  const asleep = new Set<string>();
  const clock = { now: Date.now() };
  const say = { on: true };
  const all = new Map(
    ids.map((id) => {
      const file = new SignInFile(path.join(realpathSync(mkdtempSync(path.join(os.tmpdir(), `sync-${id}-`))), SIGN_IN_FILE));
      const signIns: SignIns = new SignIns(file, { now: () => clock.now, shared: { self: () => id, turn: (a) => sync.turn(a), tell: () => sync.tell() } });
      const exchange = async (): Promise<void> => {
        if (asleep.has(id)) return;
        await Promise.all([...all].filter(([other]) => other !== id && !asleep.has(other)).map(async ([other, there]) => {
          // As a device sync does: the asker's news is taken before the answer is made.
          there.sync.merge({ id, name: id }, JSON.parse(JSON.stringify(sync.frame(other) ?? null)));
          sync.merge({ id: other, name: other }, JSON.parse(JSON.stringify(there.sync.frame(id) ?? null)));
        }));
      };
      const sync: DeviceSync = new DeviceSync({ file, self: () => id, on: () => say.on, exchange, arrived: (urls) => signIns.arrived(urls), servers: () => [], elsewhere: new SharedServers(), lookMs: 5 });
      closing.push(() => signIns.close());
      return [id, { file, signIns, sync, exchange }] as const;
    }),
  );
  return { all, asleep, clock, say, at: (id: string) => all.get(id)! };
}
type Computers = ReturnType<typeof computers>;

async function signIn(at: { signIns: SignIns }, server: McpServer, url: string): Promise<void> {
  const started = await at.signIns.start(server);
  const done = at.signIns.done(url);
  await fetch((started as { url: string }).url);
  expect(await done).toBe(true);
}

/** Whether this computer gets in with the sign-in it has. */
async function getsIn(c: Computers, id: string, server: McpServer, url: string): Promise<boolean> {
  const [account] = c.at(id).signIns.accounts(url);
  if (!account) return false;
  const send = c.at(id).signIns.fetchFor({ ...server, account })!;
  const init = { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } }) };
  return send(url, init).then((r) => (void r.body?.cancel(), r.ok), () => false);
}

async function served(): Promise<OAuthFixture> {
  const server = await oauthFixture();
  closing.push(server.close);
  return server;
}

describe('one sign-in on all your computers', () => {
  it('works on each of them, and renews once when all need it at the same moment', async () => {
    const service = await served();
    const c = computers('a', 'b', 'c');
    const notes = web('notes', service.url);
    await signIn(c.at('b'), notes, service.url);
    await c.at('b').exchange();
    const each = (): Promise<boolean[]> => Promise.all(['a', 'b', 'c'].map((id) => getsIn(c, id, notes, service.url)));
    expect(await each()).toEqual([true, true, true]);
    for (let day = 1; day <= 3; day++) {
      c.clock.now += 86_400_000;
      service.endTokens();
      expect(await each()).toEqual([true, true, true]);
      expect(service.refreshes()).toBe(day);
    }
  });

  it('one that slept takes the newer token before it spends its old one', async () => {
    const service = await served();
    const c = computers('a', 'b');
    const notes = web('notes', service.url);
    await signIn(c.at('a'), notes, service.url);
    await c.at('a').exchange();
    c.asleep.add('b');
    service.endTokens();
    expect(await getsIn(c, 'a', notes, service.url)).toBe(true);
    c.asleep.delete('b');
    expect(await getsIn(c, 'b', notes, service.url)).toBe(true);
    expect(service.refreshes()).toBe(1);
  });

  it('one whose token is dead is good again once a computer with the newer one is back', async () => {
    const service = await served();
    const c = computers('a', 'b');
    const notes = web('notes', service.url);
    await signIn(c.at('a'), notes, service.url);
    await c.at('a').exchange();
    // The only one that heard of the new token sleeps.
    c.asleep.add('b');
    service.endTokens();
    await getsIn(c, 'a', notes, service.url);
    c.asleep.add('a').delete('b');
    expect(await getsIn(c, 'b', notes, service.url)).toBe(false);
    expect(c.at('b').signIns.accounts(service.url)).toMatchObject([{ expired: true }]);
    c.asleep.clear();
    await c.at('b').exchange();
    expect(await getsIn(c, 'b', notes, service.url)).toBe(true);
  });

  it('signed out on one, it is out on all, also on one that was off; turned off, each keeps its own', async () => {
    const service = await served();
    const c = computers('a', 'b');
    const notes = web('notes', service.url);
    await signIn(c.at('a'), notes, service.url);
    await signIn(c.at('b'), notes, service.url);
    await c.at('a').exchange();
    await c.at('a').exchange();
    const at = (id: string) => c.at(id).signIns.accounts(service.url);
    expect([at('a').map((x) => x.here).sort(), at('b').map((x) => x.here).sort()]).toEqual([[false, true], [false, true]]);
    const mine = at('a').find((x) => x.here)!;
    // With one made on each, each goes on with its own.
    expect(['a', 'b'].map((id) => c.at(id).signIns.account(service.url)?.here)).toEqual([true, true]);
    c.asleep.add('b');
    c.at('a').signIns.remove(mine.id);
    c.asleep.clear();
    await c.at('b').exchange();
    expect([at('a'), at('b')].map((l) => l.some((x) => x.id === mine.id))).toEqual([false, false]);
    c.say.on = false;
    for (const id of ['a', 'b']) c.at(id).signIns.keepOwnOnly();
    expect([at('a').length, at('b').length]).toEqual([0, 1]);
  });
});

describe('servers that only another computer of yours has', () => {
  it('only an address and a name travel, and what this computer has or refuses comes first', () => {
    const at = (url: string): string => `https://${url}`;
    const shared = toShare([
      web('linear', at('mcp.linear.app/mcp'), { except: ['delete_*'] }),
      web('keyed', at('x.example/mcp'), { reach: { kind: 'http', url: at('x.example/mcp'), headers: { Authorization: 'Bearer v' } } }),
      web('inUrl', at('x.example/mcp?api_key=v-secret-3')),
      web('local', 'http://localhost:3000/mcp'),
      web('project', at('p.example/mcp'), { from: 'project' }),
      web('off', at('o.example/mcp'), { off: true }),
      web('program', '', { reach: { kind: 'stdio', command: 'npx', args: [], env: { KEY: 'v' }, inherits: 'all' } }),
      web('sentry', at('mcp.sentry.dev/mcp')),
    ]);
    expect(shared.map((s) => s.name)).toEqual(['linear', 'sentry']);
    const there = new SharedServers();
    // A computer can say anything: a name of Beluga's, or an address in this network, is left out.
    there.take({ id: 'pc', name: 'PC' }, [...shared, { ...shared[0], name: 'beluga_board' }, { ...shared[0], name: 'near', url: 'https://192.168.1.2/mcp' }]);
    expect(there.missing('claude', [web('errors', at('mcp.sentry.dev/mcp'), { off: true })])).toMatchObject([{ name: 'linear', from: 'computer', where: 'PC', except: ['delete_*'] }]);
    expect(there.missing('claude', [web('Linear', at('other.example/mcp'))]).map((s) => s.name)).toEqual(['sentry']);
    expect(there.missing('codex', [])).toEqual([]);
  });
});
