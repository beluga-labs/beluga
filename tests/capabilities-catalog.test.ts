import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runToolSuites } from '../src/agent/run-tools.js';
import type { AgentRunInput } from '../src/agent/types.js';
import { ViewShelf } from '../src/agent/view-tools.js';
import { claudeSkills } from '../src/capabilities/adapters/skill-files.js';
import type { CodexServerEntry } from '../src/capabilities/adapters/codex-servers.js';
import { ownerSources } from '../src/capabilities/adapters/owner-sources.js';
import { CapabilityCatalog, type CatalogRun } from '../src/capabilities/catalog.js';
import { ServerConnections } from '../src/capabilities/connections.js';
import { type KnownAccount, mergeServers } from '../src/capabilities/domain/catalog.js';
import type { McpServer } from '../src/capabilities/domain/server.js';
import type { SkillSetup } from '../src/capabilities/domain/setup.js';
import { room } from './runtime-conformance.js';

const closing: Array<() => unknown> = [];
afterEach(() => {
  for (const close of closing.splice(0)) close();
});

const web = (name: string, extra: Partial<McpServer> = {}, url = `https://${name}/mcp`, headers: Record<string, string> = {}): McpServer => ({ runtime: 'claude', name, label: name, from: 'user', except: [], reach: { kind: 'http', url, headers }, ...extra });
const codex = { runtime: 'codex' as const };
const you: CatalogRun = { requester: 'me', self: 'me' };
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
    expect(mergeServers([web('beluga'), web('beluga_board'), web('beluga board'), web('claude-in-chrome'), web('belugas'), web('beluga_db2')], nobody).map((s) => s.name)).toEqual(['beluga_db2', 'belugas']);
  });
});

describe('the catalog of a run', () => {
  const skill = (name: string, extra: Partial<SkillSetup> = {}): SkillSetup => ({ runtime: 'claude', name, from: 'user', chars: 1, description: `About ${name}`, ...extra });
  const catalog = (servers: readonly McpServer[], skills: readonly SkillSetup[] = [], accounts: readonly KnownAccount[] = []): CapabilityCatalog => new CapabilityCatalog({ servers: async () => servers, skills: async () => skills, accounts: () => accounts }, connections());

  it('joins servers, skills and the run’s Beluga tools, and says what a server says about itself', async () => {
    const run = await catalog([web('linear')], [skill('deploy', { file: '/s/SKILL.md' })]).forRun(you, runToolSuites({} as AgentRunInput, room, new ViewShelf(), '/w'));
    expect(run.entry('mcp:linear/linear_tool')).toEqual({ id: 'mcp:linear/linear_tool', kind: 'mcp', name: 'linear-tool', description: 'd', server: 'linear', inputSchema: { type: 'object' } });
    expect(run.entry('skill:deploy')).toMatchObject({ kind: 'skill', description: 'About deploy', file: '/s/SKILL.md' });
    expect(run.entry('beluga:beluga/list_peers')).toMatchObject({ kind: 'beluga', server: 'beluga', inputSchema: { type: 'object' } });
    expect(run.servers()).toEqual([{ name: 'linear', instructions: 'About linear' }]);
    const ids = run.entries().map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('has only the Beluga tools this run has', async () => {
    const of = async (input: Partial<AgentRunInput>): Promise<string[]> => (await catalog([]).forRun(you, runToolSuites(input as AgentRunInput, room, new ViewShelf(), '/w'))).entries().map((e) => e.server!);
    expect(await of({})).not.toContain('beluga_mcp');
    expect(await of({ mcpTools: { servers: async () => '', signIn: async () => ({ ok: true, text: '' }) } })).toContain('beluga_mcp');
  });

  it('calls each account as itself', async () => {
    const run = await catalog([web('linear')], [], [{ id: '1', name: 'Home' }, { id: '2', name: 'Work' }]).forRun(you, {});
    const said = async (id: string): Promise<unknown> => (await run.call(id, {})).content[0]?.text;
    expect([await said('mcp:linear_Home_/shared'), await said('mcp:linear_Work_/shared')]).toEqual(['Home:shared', 'Work:shared']);
    await expect(run.call('mcp:linear/shared', {})).rejects.toThrow();
  });

  it('is refused to a friend with Full trust, a guest and an external agent', async () => {
    const c = catalog([web('linear')]);
    for (const run of [{ requester: 'bob', self: 'me', trust: 'full' }, { requester: 'bob', self: 'me', guest: true }, { requester: 'me', self: 'me', guest: true }, { requester: 'me', self: 'me', external: 'ext:1' }]) await expect(c.forRun(run, {})).rejects.toThrow('Only your own runs');
  });

  it('offers a skill once, and never one that is off, yours alone to start, or with hooks', async () => {
    const run = await catalog([], [skill('a'), skill('a', { runtime: 'codex', from: 'system' }), skill('mine', { from: 'project' }), skill('mine'), skill('off', { off: true }), skill('manual', { manual: true }), skill('manual', { runtime: 'codex' })]).forRun(you, {});
    expect(run.entries().map((e) => e.name)).toEqual(['mine', 'a']);
  });
});

describe('what your agents have', () => {
  it('what Claude’s rules refuse, or Codex leaves out, is in no catalog, also where only the other agent has it', async () => {
    const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'catalog-rules-')));
    mkdirSync(path.join(home, '.claude'));
    writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { linear: { type: 'http', url: 'https://linear/mcp' }, both: { command: 'both' } } }));
    writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['mcp__linear', 'mcp__both__both-tool'] }, deniedMcpServers: [{ serverUrl: 'https://notes.example/*' }] }));
    const entries: CodexServerEntry[] = [{ name: 'tickets', config: { url: 'https://linear/mcp' } }, { name: 'notes', config: { url: 'https://notes.example/mcp' } }, { name: 'both', config: { command: 'both', disabled_tools: ['shared'], enabled: false } }, { name: 'mine', config: { command: 'mine' } }];
    const sources = ownerSources({ agent: () => ({ mcpEntries: async () => entries }), vars: () => ({}), home, managed: path.join(home, 'none'), accounts: nobody, claudeSkills: async () => [], codexSkills: async () => [] });
    const run = await new CapabilityCatalog(sources, connections()).forRun(you, {});
    expect(run.entries().map((e) => e.id)).toEqual(['mcp:mine/mine_tool', 'mcp:mine/shared']);
  });

  it('a project gets its own servers and skills, whole, and none of another project’s', async () => {
    const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'catalog-')));
    const [one, two] = ['one', 'two'].map((p) => path.join(home, p)) as [string, string];
    const long = 'Use it when '.repeat(40).trim();
    const skillAt = (dir: string, name: string, head: string): void => {
      mkdirSync(path.join(dir, 'skills', name), { recursive: true });
      writeFileSync(path.join(dir, 'skills', name, 'SKILL.md'), `---\nname: ${name}\n${head}\n---\nBody`);
    };
    skillAt(path.join(one, '.claude'), 'ship', `description: ${long}`);
    skillAt(path.join(two, '.claude'), 'other', 'description: x');
    skillAt(path.join(home, '.claude'), 'hidden', 'description: x');
    skillAt(path.join(home, '.claude'), 'hooked', 'description: x\nhooks:\n  Stop: []');
    writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { mine: { command: 'm' } }, projects: { [one]: { mcpServers: { db1: { command: 'db' } } }, [two]: { mcpServers: { db2: { command: 'db2' } } } } }));
    writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ skillOverrides: { hidden: 'off' } }));
    const asked: string[] = [];
    const entries: Record<string, CodexServerEntry[]> = { [one]: [{ name: 'c1', config: { command: 'c1' }, project: one }], [two]: [{ name: 'c2', config: { command: 'c2' }, project: two }] };
    const sources = ownerSources({
      agent: () => ({ mcpEntries: async (folder) => (asked.push(folder), entries[folder] ?? []), mcpConnectors: () => Promise.reject(new Error('no Claude')) }),
      vars: () => ({}), home, managed: path.join(home, 'none'), accounts: nobody,
      claudeSkills: (folder) => claudeSkills(path.join(home, '.claude'), folder ? [{ name: path.basename(folder), root: folder }] : []),
      codexSkills: async () => [],
    });
    const run = await new CapabilityCatalog(sources, connections()).forRun({ ...you, folder: one }, {});
    expect(run.servers().map((s) => s.name)).toEqual(['c1', 'db1', 'mine']);
    expect(run.entries().filter((e) => e.kind === 'skill').map((e) => [e.name, e.description])).toEqual([['ship', long]]);
    // Codex is asked once while its answer is kept.
    await sources.servers(one);
    expect(asked).toEqual([one]);
  });
});
