import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { codexLoading } from '../src/capabilities/adapters/codex-loading.js';
import { LoadFile } from '../src/capabilities/adapters/load-file.js';
import { claudeSkills, headOf } from '../src/capabilities/adapters/skill-files.js';
import { UseFile } from '../src/capabilities/adapters/use-file.js';
import { capabilityOf, promptCapability, skillCapability } from '../src/capabilities/domain/capability.js';
import type { ServerSetup, SkillSetup, ToolLoading } from '../src/capabilities/domain/setup.js';
import { readClaudeLine } from '../src/capabilities/domain/transcript.js';
import { useOf } from '../src/capabilities/domain/use.js';
import { CapabilityReporter } from '../src/capabilities/reporter.js';
import { type CapabilityReport, type ReportDays, pickRows } from '../src/shared/capabilities.js';

/** The report on used MCP servers, tools and skills, and what it says to turn off (BLG-3). */

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-10T12:00:00Z');
const tools = (n: number, chars = 100) => Array.from({ length: n }, (_, i) => ({ name: `tool_${i}`, chars }));
const server = (name: string, over: Partial<Omit<ServerSetup, 'row'>> & { readonly row?: Partial<ServerSetup['row']> } = {}): ServerSetup => ({ tools: tools(3), ...over, row: { name, label: name, from: 'user', status: 'connected', canSignIn: false, ...over.row } });

interface World {
  readonly servers?: readonly ServerSetup[];
  readonly skills?: readonly SkillSetup[];
  /** [tool or skill:<name>, days ago, failed] */
  readonly uses?: ReadonlyArray<readonly [string, number, boolean?]>;
  /** Servers seen this many days ago (unset: 100 days). */
  readonly seen?: Readonly<Record<string, number>>;
  readonly runtime?: string;
  /** Its uses were another runtime's. */
  readonly ranOn?: string;
  readonly loading?: ToolLoading;
  readonly importing?: boolean;
  /** The record is whole since this many days ago (unset: always was). */
  readonly covers?: number;
}

async function reported(world: World, days: ReportDays = 30): Promise<CapabilityReport> {
  const { runtime = 'claude', servers = [], skills = [], uses = [], seen = {}, covers } = world;
  const log = new UseFile({ file: null });
  const loads = new LoadFile(null);
  uses.forEach(([what, ago, failed], i) => log.put(useOf((what.startsWith('skill:') ? skillCapability(what.slice(6)) : capabilityOf(what, undefined))!, `c${i}`, NOW - ago * DAY, { runtime: world.ranOn ?? runtime, run: '' }, { failed: failed ?? false })));
  for (const s of servers) loads.add(runtime, { at: NOW - (seen[s.row.name] ?? 100) * DAY, servers: [{ name: s.row.name }], skills: [] });
  const reporter = new CapabilityReporter({ log, loads, now: () => NOW, ...(covers === undefined ? {} : { coversFrom: () => NOW - covers * DAY }), importing: () => world.importing ?? false, agents: [{ runtime, loading: () => world.loading ?? 'names', servers: async () => servers, skills: async () => skills }] });
  await reporter.ask();
  return reporter.report(days);
}
const row = (r: CapabilityReport, level: string, label: string) => r.rows.find((x) => x.level === level && x.label === label);
const advice = (r: CapabilityReport) => r.suggestions.map((s) => `${s.kind} ${s.name}`);

describe('the rows', () => {
  it('count the period’s calls and errors per server, tool and skill, with the last use ever', async () => {
    const r = await reported({ servers: [server('a')], uses: [['mcp__a__tool_0', 1], ['mcp__a__tool_0', 2, true], ['mcp__a__tool_1', 40], ['skill:x', 3], ['mcp__gone__t', 5]] });
    expect(row(r, 'server', 'a')).toMatchObject({ calls: 2, errors: 1, tools: 3, usedTools: 1, lastUsed: NOW - DAY, setUp: true });
    expect(row(r, 'tool', 'tool_1')).toMatchObject({ calls: 0, server: 'a', lastUsed: NOW - 40 * DAY });
    expect(row(r, 'tool', 'tool_2')).toMatchObject({ calls: 0 });
    expect(row(r, 'skill', 'x')).toMatchObject({ calls: 1 });
    expect(row(r, 'server', 'gone')).toMatchObject({ calls: 1, setUp: false });
    expect(row(await reported({ servers: [server('a')], uses: [['mcp__a__tool_1', 40]] }, 90), 'server', 'a')?.calls).toBe(1);
  });

  it('sort and filter by level, agent and words', async () => {
    const r = await reported({ servers: [server('a'), server('b')], uses: [['mcp__b__tool_0', 1], ['mcp__b__tool_1', 1], ['mcp__a__tool_0', 1, true]] });
    expect(pickRows(r.rows, { level: 'server' }, 'calls').map((x) => x.label)).toEqual(['b', 'a']);
    expect(pickRows(r.rows, { level: 'server' }, 'errors').map((x) => x.label)).toEqual(['a', 'b']);
    expect(pickRows(r.rows, { level: 'tool', words: 'b TOOL_1' }, 'label').map((x) => [x.server, x.label])).toEqual([['b', 'tool_1']]);
    expect(pickRows(r.rows, { level: 'server', runtime: 'codex' }, 'calls')).toEqual([]);
  });
});

describe('the context estimate', () => {
  it('counts names and instructions for Claude, whole tools for Codex, and only a line with Codex’s tool search', async () => {
    const servers = [server('a', { tools: tools(10, 1_000), instructions: 400 })];
    const of = async (loading: ToolLoading) => row(await reported({ servers, loading }), 'server', 'a')!.context!;
    const names = 10 * 'mcp__a__tool_0\n'.length;
    expect(await of('names')).toEqual({ tokens: Math.ceil((names + 400) / 4), counts: 'names' });
    expect(await of('schemas')).toEqual({ tokens: Math.ceil((names + 10_000) / 4), counts: 'schemas' });
    expect((await of('search')).tokens).toBeLessThan(110);
  });

  it('takes a server’s instructions and the skills’ list from what Claude Code wrote it loaded', () => {
    const line = (attachment: object) => JSON.stringify({ type: 'attachment', timestamp: new Date(NOW).toISOString(), cwd: '/w', attachment });
    const read = (attachment: object) => readClaudeLine(line(attachment), {}, { servers: [], you: [], home: '/' }).events;
    expect(read({ type: 'mcp_instructions_delta', addedNames: ['claude.ai Gmail'], addedBlocks: ['x'.repeat(50)] })).toEqual([{ type: 'loaded', loaded: { at: NOW, servers: [{ name: 'claude.ai Gmail', instructions: 50 }], skills: [] } }]);
    expect(read({ type: 'deferred_tools_delta', addedNames: ['Bash', 'mcp__a__x', 'mcp__a__y'] })).toEqual([{ type: 'loaded', loaded: { at: NOW, servers: [{ name: 'a', tools: ['x', 'y'] }], skills: [] } }]);
    const first = '- one: does it\n- with a list\n';
    expect(read({ type: 'skill_listing', names: ['one', 'two'], content: `${first}- two: more` })).toEqual([{ type: 'loaded', loaded: { at: NOW, servers: [], skills: [{ name: 'one', chars: first.length }, { name: 'two', chars: '- two: more'.length }] } }]);
  });
});

describe('what to turn off', () => {
  it('a server or a skill with no calls, with what it saves; never one that came inside the period', async () => {
    const skill = (name: string, added: number): SkillSetup => ({ runtime: 'claude', name, from: 'user', chars: 800, added: NOW - added * DAY });
    const world: World = { servers: [server('idle', { tools: tools(40) }), server('busy'), server('fresh'), server('off', { row: { status: 'disabled' } })], seen: { fresh: 3 }, skills: [skill('old-one', 90), skill('new-one', 2), skill('used-one', 90)], uses: [['mcp__busy__tool_0', 1], ['skill:used-one', 1]] };
    const r = await reported(world);
    expect(advice(r)).toEqual(['unused-skill old-one', 'unused-server idle']);
    expect(r.suggestions[1]!.saves).toEqual(row(r, 'server', 'idle')!.context);
    expect(r.tooNew).toBe(2);
    // Not connected: it takes nothing, so there's nothing to save.
    expect(advice(await reported({ servers: [server('down', { tools: [], row: { status: 'failed' } })] }))).toEqual([]);
    // Their calls may still be in a conversation not read yet.
    expect(advice(await reported({ ...world, importing: true }))).toEqual([]);
  });

  it('a server seen for the first time now is too new, whatever the period', async () => {
    const log = new UseFile({ file: null });
    const reporter = new CapabilityReporter({ log, loads: new LoadFile(null), now: () => NOW, agents: [{ runtime: 'codex', loading: () => 'schemas', servers: async () => [server('a')], skills: async () => [] }] });
    await reporter.ask();
    expect(reporter.report(7)).toMatchObject({ suggestions: [], tooNew: 1 });
  });

  it('a Codex plugin’s server is too new when it’s first seen, however old Codex’s settings are', async () => {
    const reporter = new CapabilityReporter({ log: new UseFile({ file: null }), loads: new LoadFile(null), now: () => NOW, agents: [{ runtime: 'codex', loading: () => 'schemas', servers: async () => [server('mine'), server('new', { row: { from: 'plugin', where: 'p' } })], skills: async () => [], settledAt: () => NOW - 90 * DAY }] });
    await reporter.ask();
    expect(advice(reporter.report(30))).toEqual(['unused-server mine']);
  });

  it('never one that was used under another form of its name', async () => {
    const named = [server('claude.ai Acme (prod)'), server('Acme (prod)'), server('a.b'), server('my db'), server('x-y'), server('x_y')];
    const uses: World['uses'] = [['mcp__claude_ai_Acme_prod__tool_0', 1], ['mcp__Acme__prod___tool_0', 1], ['mcp__a_b__tool_0', 1], ['mcp__my_db__tool_0', 1], ['mcp__x-y__tool_0', 1], ['mcp__x_y__tool_0', 1], ['mcp__x_y__tool_0', 2]];
    const r = await reported({ servers: named.map((s, i) => ({ ...s, same: `s${i}` })), uses });
    expect(Object.fromEntries(r.rows.filter((x) => x.level === 'server').map((x) => [x.label, x.calls]))).toEqual({ 'claude.ai Acme (prod)': 1, 'Acme (prod)': 1, 'a.b': 1, 'my db': 1, 'x-y': 1, x_y: 2 });
    expect(row(r, 'tool', 'tool_0')?.calls).toBe(1);
    expect(advice(r)).toEqual([]);
  });

  it('never a server used by a local model in Claude Code, by its resources or by a prompt', async () => {
    const servers = [server('docs', { tools: tools(12) })];
    const idle = await reported({ servers });
    expect(advice(idle)).toEqual(['unused-server docs']);
    const local = await reported({ servers, uses: Array.from({ length: 4 }, (_, i) => [`mcp__docs__tool_${i}`, 1] as const), ranOn: 'local' });
    expect(advice(local)).toEqual([]);
    expect(row(local, 'server', 'docs')).toMatchObject({ runtime: 'claude', calls: 4 });
    const log = new UseFile({ file: null });
    for (const [i, c] of [capabilityOf('ReadMcpResourceTool', { server: 'docs' }), promptCapability('mcp__docs__sum_up')].entries()) {
      log.put(useOf(c!, `c${i}`, NOW - DAY, { runtime: 'claude', run: '' }, {}));
      const loads = new LoadFile(null);
      loads.add('claude', { at: 0, servers: [{ name: 'docs' }], skills: [] });
      const reporter = new CapabilityReporter({ log, loads, now: () => NOW, agents: [{ runtime: 'claude', loading: () => 'names', servers: async () => servers, skills: async () => [] }] });
      await reporter.ask();
      const r = reporter.report(30);
      expect(r.suggestions).toEqual([]);
      expect(row(r, 'server', 'docs')).toMatchObject({ calls: i + 1, usedTools: 0, tools: 12 });
      expect(r.rows.filter((x) => x.level === 'tool')).toHaveLength(12);
    }
  });

  it('never a skill used by its folder’s name or the one it gives itself, spaces in it too', async () => {
    const skill = (name: string, also?: string): SkillSetup => ({ runtime: 'claude', name, ...(also ? { also } : {}), from: 'user', chars: 800, added: 0 });
    const skills = [skill('my-folder', 'fancy'), skill('my skill'), skill('two', 'three'), skill('three'), skill('idle')];
    const r = await reported({ skills, uses: [['skill:fancy', 1], ['skill:my-folder', 2], ['skill:my skill', 1], ['skill:three', 1]] });
    expect(advice(r)).toEqual(['unused-skill idle']);
    expect(row(r, 'skill', 'my-folder')?.calls).toBe(2);
    expect(row(r, 'skill', 'fancy')).toBeUndefined();
  });

  it('nothing for a period the record doesn’t cover, and says since when it counts', async () => {
    const servers = [server('idle')];
    const short = await reported({ servers, covers: 20 });
    expect(short).toMatchObject({ suggestions: [], counted: [{ runtime: 'claude', from: NOW - 20 * DAY, short: true }] });
    expect(advice(await reported({ servers, covers: 20 }, 7))).toEqual(['unused-server idle']);

    // Its oldest uses were dropped for size, among them this server's.
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-cut-'));
    const log = new UseFile({ file: path.join(dir, 'uses.jsonl'), maxBytes: 4_000 });
    log.put(useOf(capabilityOf('mcp__idle__tool_0', undefined)!, 'old', NOW - 20 * DAY, { runtime: 'claude', run: '' }, {}));
    log.flush();
    for (let i = 0; i < 60; i++) log.put(useOf(capabilityOf('mcp__busy__t', undefined)!, `c${i}`, NOW - 10 * DAY + i, { runtime: 'claude', run: '' }, {}));
    log.flush();
    const loads = new LoadFile(null);
    loads.add('claude', { at: 0, servers: [{ name: 'idle' }], skills: [] });
    const reporter = new CapabilityReporter({ log, loads, now: () => NOW, agents: [{ runtime: 'claude', loading: () => 'names', servers: async () => servers, skills: async () => [] }] });
    await reporter.ask();
    expect(log.get('old')).toBeUndefined();
    expect(reporter.report(30)).toMatchObject({ suggestions: [], counted: [{ from: log.from, short: true }] });
    expect(advice(reporter.report(7))).toEqual(['unused-server idle']);
    rmSync(dir, { recursive: true, force: true });
  });

  it('most of a server’s tools, when few of many are used', async () => {
    const r = await reported({ servers: [server('many', { tools: tools(20) }), server('some', { tools: tools(21) })], uses: [['mcp__many__tool_0', 1], ...Array.from({ length: 8 }, (_, i) => [`mcp__some__tool_${i}`, 1] as const)] });
    expect(r.suggestions).toMatchObject([{ kind: 'few-tools', name: 'many', tools: 20, usedTools: 1 }]);
    expect(r.suggestions[0]!.canTurnOff).toBeUndefined();
  });

  it('the unused one of a server set up twice, and not one service set up for two places, nor one server in two projects', async () => {
    const servers = [server('ratel', { same: 'https://x' }), server('ratel-old', { same: 'https://x' })];
    const same = await reported({ servers, uses: [['mcp__ratel__tool_0', 1]] });
    expect(same.suggestions).toMatchObject([{ kind: 'twice', name: 'ratel-old', twin: 'ratel' }]);
    expect(advice(await reported({ servers, uses: [['mcp__ratel__tool_0', 1], ['mcp__ratel__tool_0', 1], ['mcp__ratel-old__tool_0', 1]] }))).toEqual([]);
    const inProject = (project: string) => ({ same: 'https://x', project, row: { from: 'project' as const } });
    expect(advice(await reported({ servers: [server('api', inProject('/a')), server('api-b', inProject('/b'))], uses: [['mcp__api__tool_0', 1]] }))).toEqual(['unused-server api-b']);
    const connector = await reported({ servers: [server('gmail', { same: 'npx gmail' }), server('claude.ai Gmail', { row: { from: 'claude.ai' } })], uses: [['mcp__gmail__tool_0', 1]] });
    expect(advice(connector)).toEqual(['twice claude.ai Gmail']);
    const two = await reported({ servers: [server('db-a', { same: 'url-a' }), server('db-b', { same: 'url-b' })], uses: [['mcp__db-a__tool_0', 1], ['mcp__db-b__tool_0', 1]] });
    expect(advice(two)).toEqual([]);
  });
});

describe('what is on this computer', () => {
  let dir = '';
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('a skill’s description is read whole, also over several lines, and one only you start takes no context', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-skills-'));
    const put = (name: string, head: string): void => {
      mkdirSync(path.join(dir, 'skills', name), { recursive: true });
      writeFileSync(path.join(dir, 'skills', name, 'SKILL.md'), `---\n${head}\n---\nBody`);
    };
    put('a', 'name: a\ndescription: >\n  one two\n  three\nmodel: x');
    put('b', 'name: b\ndescription: hidden\ndisable-model-invocation: true');
    put('my folder', 'name: fancy\ndescription: x');
    expect(headOf('---\nname: a\ndescription: >\n  one two\n  three\nmodel: x\n---').description).toBe('one two three'.length);
    expect(headOf('---\ndescription: cut here #123 and on\n---').description).toBe('cut here'.length);
    expect(headOf('---\ndescription: "kept #123"\n---').description).toBe('kept #123'.length);
    const found = await claudeSkills(dir, []);
    expect(found.find((s) => s.name === 'b')?.chars).toBe(0);
    expect(found.find((s) => s.name === 'my folder')).toMatchObject({ also: 'fancy', chars: '- my folder (fancy): \nx'.length });
    expect(found.find((s) => s.name === 'a')?.chars).toBe('- a: \none two three'.length);
  });

  it('Codex leaves its tools for its search when its model can', () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-codex-'));
    expect(codexLoading(dir)).toBe('schemas');
    writeFileSync(path.join(dir, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'new', supports_search_tool: true }, { slug: 'old' }] }));
    expect(codexLoading(dir)).toBe('search');
    writeFileSync(path.join(dir, 'config.toml'), 'model = "old"\n[mcp_servers.a]\nurl = "x"');
    expect(codexLoading(dir)).toBe('schemas');
  });
});
