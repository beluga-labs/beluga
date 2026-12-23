import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CodexServerEntry } from '../src/capabilities/adapters/codex-servers.js';
import { ownerSources } from '../src/capabilities/adapters/owner-sources.js';
import { ServerCatalog } from '../src/capabilities/catalog.js';
import { ServerConnections } from '../src/capabilities/connections.js';
import { type KnownAccount, mergeServers } from '../src/capabilities/domain/catalog.js';
import type { McpServer } from '../src/capabilities/domain/server.js';

const closing: Array<() => unknown> = [];
afterEach(() => {
  for (const close of closing.splice(0)) close();
});

const web = (name: string, extra: Partial<McpServer> = {}, url = `https://${name}/mcp`, headers: Record<string, string> = {}): McpServer => ({ runtime: 'claude', name, label: name, from: 'user', except: [], reach: { kind: 'http', url, headers }, ...extra });
const codex = { runtime: 'codex' as const };
const nobody = (): readonly KnownAccount[] => [];

/** Connections whose servers have one tool each, named after the server, and answer with who called. */
function connections(): ServerConnections {
  const c = new ServerConnections(async (s) => ({
    instructions: `About ${s.label}`,
    tools: async () => [{ name: `${s.label}-tool`, description: 'd', inputSchema: { type: 'object' } }, { name: 'shared', description: 'in each' }],
    call: async (tool) => ({ content: [{ type: 'text', text: `${s.account?.name ?? 'none'}:${tool}` }] }),
    close: async () => undefined,
    kill: () => undefined,
  }));
  closing.push(() => c.closeAll());
  return c;
}

describe('one server, one entry', () => {
  it('the same server in Claude and Codex is one, with what either excludes left out', () => {
    const [one, ...more] = mergeServers([web('linear', { except: ['a'] }, 'https://l/mcp/'), web('linear', { ...codex, except: ['b'] }, 'https://l/mcp')], nobody);
    expect(more).toEqual([]);
    expect(one).toMatchObject({ name: 'linear', sources: [{ runtime: 'claude' }, { runtime: 'codex' }], server: { except: ['a', 'b'] } });
    // Turned off in one agent only (as the usage report suggests for a double): still on.
    const half = mergeServers([web('x'), web('x', { ...codex, off: true, except: ['b'] })], nobody);
    expect(half).toMatchObject([{ server: { except: ['b'] }, sources: [{}, { off: true }] }]);
    expect(half[0]!.server.off).toBeUndefined();
    expect(mergeServers([web('x', { off: true }), web('x', { ...codex, off: true })], nobody)[0]!.server.off).toBe(true);
  });

  it('denied or left out in one agent, it is in no copy of the server, whoever is signed in there', () => {
    const denied = { off: true as const, denied: true as const };
    const all = mergeServers([web('x', denied), web('other-name', { ...codex }, 'https://x/mcp'), web('keyed', codex, 'https://x/mcp', { Authorization: 'Bearer a' }), web('y')], () => [{ id: '1', name: 'Work' }]);
    expect(all.map((s) => [s.server.name, s.server.off])).toEqual([['keyed', true], ['other-name', true], ['y', undefined]]);
    const [limited] = mergeServers([web('x'), web('x', { ...codex, off: true, only: ['a', 'b'], except: ['b'] })], nobody);
    expect([limited!.server.off, limited!.server.only, limited!.server.except]).toEqual([undefined, ['a', 'b'], ['b']]);
  });

  it('one command in two projects is two servers, each in its folder', () => {
    const inProject = (folder: string): McpServer => ({ ...web('db'), from: 'project', where: path.basename(folder), project: folder, reach: { kind: 'stdio', command: 'db', args: [], env: {}, inherits: 'all', cwd: folder } });
    const two = mergeServers([inProject('/one'), inProject('/two'), inProject('/one')], nobody);
    expect(two.map((s) => [s.name, (s.server.reach as { cwd?: string }).cwd])).toEqual([['db (one)', '/one'], ['db (two)', '/two']]);
    expect(two[0]!.id).not.toBe(two[1]!.id);
  });

  it('another account, argument or variable is another server, and its name says which', () => {
    const accounts = [{ id: '1', name: 'ann@x.com' }, { id: '2', name: 'Work' }];
    const two = mergeServers([web('linear'), web('linear', codex)], () => accounts);
    expect(two.map((s) => [s.name, s.server.account?.id])).toEqual([['linear (ann@x.com)', '1'], ['linear (Work)', '2']]);
    expect(new Set(two.map((s) => s.id)).size).toBe(2);
    const keyed = mergeServers([web('linear', {}, 'https://l', { Authorization: 'Bearer a' }), web('linear', codex, 'https://l', { authorization: 'Bearer b' })], () => accounts);
    expect(keyed.map((s) => [s.name, s.server.account])).toEqual([['linear (Claude)', undefined], ['linear (Codex)', undefined]]);
    const local = (args: string[], env: Record<string, string>): McpServer => ({ ...web('db'), reach: { kind: 'stdio', command: 'db', args, env, inherits: 'all' } });
    expect(mergeServers([local(['a'], {}), local(['b'], {}), local(['a'], { K: '1' }), local(['a'], {})], nobody)).toHaveLength(3);
  });

  it('never connects Beluga to itself or to your Chrome', () => {
    expect(mergeServers([web('beluga'), web('claude-in-chrome'), web('belugas')], nobody).map((s) => s.name)).toEqual(['belugas']);
  });
});

describe('what your agents have', () => {
  const listed = async (home: string, entries: (folder: string) => CodexServerEntry[], folders: readonly string[] = []) => {
    const asked: string[] = [];
    const sources = ownerSources({ agent: () => ({ mcpEntries: async (folder) => (asked.push(folder), entries(folder)) }), vars: () => ({}), home, managed: path.join(home, 'none'), accounts: nobody });
    return { sources, asked, servers: await new ServerCatalog(sources, connections()).servers(folders) };
  };

  it('what Claude’s rules refuse is off, also where only Codex has it, and a tool either leaves out is out', async () => {
    const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'catalog-rules-')));
    mkdirSync(path.join(home, '.claude'));
    writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { linear: { type: 'http', url: 'https://linear/mcp' }, both: { command: 'both' } } }));
    writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['mcp__linear', 'mcp__both__both-tool'] }, deniedMcpServers: [{ serverUrl: 'https://notes.example/*' }] }));
    const { servers } = await listed(home, () => [{ name: 'tickets', config: { url: 'https://linear/mcp' } }, { name: 'notes', config: { url: 'https://notes.example/mcp' } }, { name: 'both', config: { command: 'both', disabled_tools: ['shared'], enabled: false } }, { name: 'mine', config: { command: 'mine' } }]);
    expect(servers.map((s) => [s.name, s.server.denied, s.server.except])).toEqual([
      ['both', undefined, ['both-tool', 'shared']],
      ['mine', undefined, []],
      ['notes', true, []],
      ['tickets', true, []],
    ]);
  });

  it('a project’s own servers come with that project only, and Codex is asked once while its answer is kept', async () => {
    const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'catalog-')));
    const [one, two] = ['one', 'two'].map((p) => path.join(home, p)) as [string, string];
    writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { mine: { command: 'm' } }, projects: { [one]: { mcpServers: { db1: { command: 'db' } } }, [two]: { mcpServers: { db2: { command: 'db2' } } } } }));
    const { sources, asked, servers } = await listed(home, (folder) => (folder === one ? [{ name: 'c1', config: { command: 'c1' }, project: one }] : []), [one]);
    expect(servers.map((s) => s.name)).toEqual(['c1', 'db1', 'mine']);
    await sources.servers(one);
    expect(asked).toEqual([home, one]);
  });
});
