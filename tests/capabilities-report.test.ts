import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { codexLoading } from '../src/capabilities/adapters/codex-loading.js';
import { LoadFile } from '../src/capabilities/adapters/load-file.js';
import { claudeSkills, headOf } from '../src/capabilities/adapters/skill-files.js';
import { UseFile } from '../src/capabilities/adapters/use-file.js';
import { capabilityOf, skillCapability } from '../src/capabilities/domain/capability.js';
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
  readonly loading?: ToolLoading;
  readonly importing?: boolean;
}

async function reported(world: World, days: ReportDays = 30): Promise<CapabilityReport> {
  const { runtime = 'claude', servers = [], skills = [], uses = [], seen = {} } = world;
  const log = new UseFile({ file: null });
  const loads = new LoadFile(null);
  uses.forEach(([what, ago, failed], i) => log.put(useOf((what.startsWith('skill:') ? skillCapability(what.slice(6)) : capabilityOf(what, undefined))!, `c${i}`, NOW - ago * DAY, { runtime, run: '' }, { failed: failed ?? false })));
  for (const s of servers) loads.add(runtime, { at: NOW - (seen[s.row.name] ?? 100) * DAY, servers: [{ name: s.row.name }], skills: [] });
  const reporter = new CapabilityReporter({ log, loads, now: () => NOW, importing: () => world.importing ?? false, agents: [{ runtime, loading: () => world.loading ?? 'names', servers: async () => servers, skills: async () => skills }] });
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

  it('most of a server’s tools, when few of many are used', async () => {
    const r = await reported({ servers: [server('many', { tools: tools(20) }), server('some', { tools: tools(21) })], uses: [['mcp__many__tool_0', 1], ...Array.from({ length: 8 }, (_, i) => [`mcp__some__tool_${i}`, 1] as const)] });
    expect(r.suggestions).toMatchObject([{ kind: 'few-tools', name: 'many', tools: 20, usedTools: 1 }]);
    expect(r.suggestions[0]!.canTurnOff).toBeUndefined();
  });

  it('the less used of one server set up twice, and not one service set up for two places', async () => {
    const same = await reported({ servers: [server('ratel', { same: 'https://x' }), server('ratel-old', { same: 'https://x' })], uses: [['mcp__ratel__tool_0', 1], ['mcp__ratel__tool_0', 1], ['mcp__ratel-old__tool_0', 1]] });
    expect(same.suggestions).toMatchObject([{ kind: 'twice', name: 'ratel-old', twin: 'ratel' }]);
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
    expect(headOf('---\nname: a\ndescription: >\n  one two\n  three\nmodel: x\n---').description).toBe('one two three'.length);
    expect(headOf('---\ndescription: cut here #123 and on\n---').description).toBe('cut here'.length);
    expect(headOf('---\ndescription: "kept #123"\n---').description).toBe('kept #123'.length);
    const found = await claudeSkills(dir, []);
    expect(found.find((s) => s.name === 'b')?.chars).toBe(0);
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
