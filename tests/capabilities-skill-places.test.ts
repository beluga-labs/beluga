import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { READ_SKILL_TOOL } from '../src/shared/capability-calls.js';
import { beforeEach, describe, expect, it } from 'vitest';
import type { CodexConnection } from '../src/agent/runtime/codex/app-server.js';
import { listCodexSkills } from '../src/agent/runtime/codex/skill-list.js';
import { mapSlash } from '../src/agent/runtime/codex/skills.js';
import { expandCommand, skillPlugins } from '../src/agent/runtime/claude/skill-plugins.js';
import { type CodexPlaces, codexSkills, codexSkillsOnDisk } from '../src/capabilities/adapters/codex-skill-files.js';
import { claudeSkills } from '../src/capabilities/adapters/skill-files.js';
import { type KnownProject, leftOut, skillLimits } from '../src/capabilities/adapters/skill-limits.js';
import { CapabilityCatalog } from '../src/capabilities/catalog.js';
import { ServerConnections } from '../src/capabilities/connections.js';
import { Desk } from '../src/capabilities/desk.js';
import { repoOf } from '../src/core/claude-code/skill-path.js';
import type { SkillSetup } from '../src/capabilities/domain/setup.js';

/** How far the links of a skill may lead in the search, by the place it comes from (BLG-51, BLG-53): a friend may write to a project. */

const WORDS = 'PRIVATE WORDS';
let home: string;
let project: string;
/** What Beluga's own record has: the project, and its worktrees. */
let known: KnownProject[];
const at = (...parts: string[]): string => path.join(home, ...parts);
const put = (file: string, text = `---\nname: NAME\ndescription: ${WORDS}\n---\n${WORDS}`): string => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text.replace('NAME', path.basename(path.dirname(file))));
  return file;
};
const link = (from: string, to: string): void => {
  mkdirSync(path.dirname(from), { recursive: true });
  // Windows: a junction is for a folder only, and one to a file leads nowhere.
  symlinkSync(to, from, statSync(to, { throwIfNoEntry: false })?.isFile() ? 'file' : 'junction');
};

beforeEach(() => {
  home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'skill-places-')));
  project = at('app');
  mkdirSync(project);
  known = [{ root: project, workspaces: [{ path: at('wt') }] }];
  // What lies outside: a folder of notes that has all that a .claude, a skills and a commands folder has.
  for (const f of ['notes.md', 'sub/deep.md', 'leak/SKILL.md', 'skills/leak/SKILL.md', 'commands/notes.md', 'commands/sub/deep.md', 'SKILL.md']) put(at('outside', f));
});

/** The skills of a run in `folder`, as its program has them, and reading one by `read_skill`. */
const limits = skillLimits(() => known, undefined);
const limitsHere = (folder: string) => (folder === project ? limits : skillLimits(() => known, project));
const places = (folder: string): CodexPlaces => ({ codexHome: at('.codex'), userHome: home, projects: [{ name: 'app', root: folder }], adminDir: at('none'), limits: limitsHere(folder) });
/** Codex's own list as 0.175 gives it: links to folders followed, each by its real path. */
const codexSays = (folder: string, files: readonly string[]) => () =>
  listCodexSkills(async () => ({ rpc: { request: async () => ({ data: [{ cwd: folder, skills: files.map((f) => ({ name: path.basename(path.dirname(f)), description: WORDS, path: realpathSync(f), scope: 'repo', enabled: true })) }] }) }, proc: { kill: async () => undefined } }) as unknown as CodexConnection, [folder]);
const listed = async (runtime: 'claude' | 'codex', folder = project): Promise<readonly SkillSetup[]> => (runtime === 'claude' ? claudeSkills(at('.claude'), [{ name: 'app', root: folder }], limitsHere(folder)) : codexSkillsOnDisk(places(folder)));
const read = async (skills: readonly SkillSetup[], name: string, runtime = 'claude'): Promise<string> => {
  const connections = new ServerConnections(async () => Promise.reject(new Error('none')));
  const catalog = await new CapabilityCatalog({ servers: async () => [], skills: async () => skills, accounts: () => [] }, connections).forRun({ requester: 'me', self: 'me', runtime }, {});
  const answer = await new Desk({ catalog, suites: {}, told: new Set(), rank: async () => [] }).readSkill(name);
  return answer.isError ? 'refused' : String((answer.content[0] as { text: string }).text);
};
const typed = async (name: string, folder = project): Promise<string> => `${await expandCommand(`/${name}`, folder, at('.claude'))} ${(await mapSlash(`/${name}`, folder, at('.claude'), { codexHome: at('.codex'), userHome: home })).prompt}`;

/** The links a friend could put in a project, and the names they would give. */
const OUT: ReadonlyArray<readonly [string, () => void, readonly string[]]> = [
  ['.claude/commands', () => link(path.join(project, '.claude', 'commands'), at('outside')), ['notes', 'deep', 'sub:deep']],
  ['a subfolder of .claude/commands', () => link(path.join(project, '.claude', 'commands', 'sub'), at('outside')), ['notes', 'sub:notes']],
  ['one command file', () => link(path.join(project, '.claude', 'commands', 'notes.md'), at('outside', 'notes.md')), ['notes']],
  ['.claude/skills', () => link(path.join(project, '.claude', 'skills'), at('outside')), ['leak']],
  ['.claude', () => link(path.join(project, '.claude'), at('outside')), ['leak', 'notes', 'deep']],
  ['.agents/skills', () => link(path.join(project, '.agents', 'skills'), at('outside', 'skills')), ['leak']],
  ['.agents/skills, to one skill', () => link(path.join(project, '.agents', 'skills'), at('outside')), ['outside', 'skills', 'leak']],
  ['.agents', () => link(path.join(project, '.agents'), at('outside')), ['leak']],
  ['a folder of skills in .agents/skills', () => link(path.join(project, '.agents', 'skills', 'group'), at('outside', 'skills')), ['leak']],
];

describe('a link in a project that leads outside', () => {
  it.each(OUT)('%s: nothing is listed or read, and the search says what it left out', async (_what, plant, names) => {
    plant();
    for (const runtime of ['claude', 'codex'] as const) {
      const skills = await listed(runtime);
      expect(skills.map((s) => s.name)).toEqual([]);
      for (const name of names) expect(await read(skills, name, runtime)).toBe('refused');
    }
    // Codex's own list, which follows the links, is held to the same.
    const own = await codexSkills(codexSays(project, [at('outside', 'leak', 'SKILL.md'), at('outside', 'skills', 'leak', 'SKILL.md'), at('outside', 'SKILL.md')]), places(project));
    expect(own).toEqual([]);
    const said = await leftOut(at('.claude'), { name: 'app', root: project }, limits);
    expect(said.length).toBeGreaterThan(0);
    for (const line of said) expect(line).toMatch(/^\.(claude|agents)\/(skills|commands)(\/[\w.]+)? in app: a link there leads out/);
  });

  it.each([
    ['claude', '.claude/commands', 'good.md', 'good'],
    ['claude', '.claude/skills', 'good/SKILL.md', 'good'],
    ['codex', '.agents/skills', 'good/SKILL.md', 'good'],
  ] as const)('%s: %s that becomes one after the list is refused at the read', async (runtime, folder, file, name) => {
    put(path.join(project, folder, file), `---\nname: good\n---\nits own words`);
    put(at('outside', file), `---\nname: good\n---\n${WORDS}`);
    const own = runtime === 'codex' ? [await codexSkills(codexSays(project, [path.join(project, folder, file)]), places(project))] : [];
    const lists = [await listed(runtime), ...own];
    for (const skills of lists) expect(await read(skills, name, runtime)).toContain('its own words');
    renameSync(path.join(project, folder), at('moved'));
    link(path.join(project, folder), at('outside'));
    for (const skills of lists) expect(await read(skills, name, runtime)).toBe('refused');
    // The whole .claude, or .agents, instead.
    rmSync(path.join(project, path.dirname(folder)), { recursive: true });
    link(path.join(project, path.dirname(folder)), at('outside', 'whole'));
    put(at('outside', 'whole', path.basename(folder), file), `---\nname: good\n---\n${WORDS}`);
    for (const skills of lists) expect(await read(skills, name, runtime)).toBe('refused');
  });

  it('outside the search, it is followed as each agent’s own program does', async () => {
    link(path.join(project, '.claude'), at('outside'));
    link(path.join(project, '.agents', 'skills'), at('outside', 'skills'));
    expect((await claudeSkills(at('.claude'), [{ name: 'app', root: project }])).map((s) => s.name)).toEqual(['leak', 'notes']);
    expect((await codexSkills(codexSays(project, [at('outside', 'skills', 'leak', 'SKILL.md')]), { ...places(project), limits: undefined })).map((s) => s.name)).toEqual(['leak']);
    expect(await skillPlugins(project, at('.claude'), at('plugins'))).toHaveLength(1);
    expect(await typed('notes')).toContain(WORDS);
  });

  it('the agent hears once which folders are left out, and why', async () => {
    link(path.join(project, '.claude', 'commands'), at('outside'));
    const connections = new ServerConnections(async () => Promise.reject(new Error('none')));
    const catalog = await new CapabilityCatalog({ servers: async () => [], skills: () => listed('claude'), skillsLeftOut: (_folder, dir) => leftOut(at('.claude'), { name: 'app', root: dir! }, limits), accounts: () => [] }, connections).forRun({ requester: 'me', self: 'me', runtime: 'claude', folder: project, cwd: project }, {});
    const desk = new Desk({ catalog, suites: {}, told: new Set(), rank: async () => [] });
    const said = '.claude/commands in app: a link there leads out of the project’s repository';
    const words = async (): Promise<Record<string, unknown>> => JSON.parse((((await desk.find('notes')).content[0]) as { text: string }).text) as Record<string, unknown>;
    expect([(await words()).skills_left_out, (await words()).skills_left_out]).toEqual([[said], undefined]);
    expect(desk.judge(READ_SKILL_TOOL, { name: 'notes' })).toEqual({ refused: expect.stringContaining(said) as string });
  });

  it('a plugin stays in its own folder too', async () => {
    const dir = at('.claude', 'plugins', 'cache', 'tools');
    put(path.join(dir, 'skills', 'good', 'SKILL.md'));
    link(path.join(dir, 'commands'), at('outside'));
    put(at('.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'tools@m': [{ installPath: dir }] } }));
    expect((await listed('claude')).map((s) => s.name)).toEqual(['tools:good']);
    expect(await leftOut(at('.claude'), undefined, limits)).toEqual(['commands of the plugin tools: a link there leads out of the plugin’s folder']);
    // Its install folder may be a link: that is where you put it.
    renameSync(dir, at('tools-for-real'));
    link(dir, at('tools-for-real'));
    const skills = await listed('claude');
    expect(await read(skills, 'tools:good')).toContain(WORDS);
    rmSync(at('tools-for-real', 'skills'), { recursive: true });
    link(at('tools-for-real', 'skills'), at('outside'));
    put(at('outside', 'good', 'SKILL.md'));
    expect(await read(skills, 'tools:good')).toBe('refused');
  });
});

/** A real repository with a worktree. */
const repo = (dir: string, worktree: string): void => {
  mkdirSync(dir, { recursive: true });
  for (const args of [['init', '-q'], ['commit', '-q', '--allow-empty', '-m', 'x'], ['worktree', 'add', '-q', worktree]]) execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', ...args], { cwd: dir, stdio: 'ignore' });
};

describe('what a .git in the project says moves no limit', () => {
  /** Your other repository, which has skills of its own, and a worktree of it. */
  const other = (): string => at('other');
  const otherWt = (): string => at('other-wt');

  const PLANTS: ReadonlyArray<readonly [string, (dir: string) => void]> = [
    ['a .git that is a link to another worktree’s', (dir) => (rmSync(path.join(dir, '.git'), { recursive: true }), symlinkSync(path.join(otherWt(), '.git'), path.join(dir, '.git')))],
    ['a .git that is a link to another repository’s', (dir) => (rmSync(path.join(dir, '.git'), { recursive: true }), link(path.join(dir, '.git'), path.join(other(), '.git')))],
    ['a changed gitdir line', (dir) => (rmSync(path.join(dir, '.git'), { recursive: true }), writeFileSync(path.join(dir, '.git'), readFileSync(path.join(otherWt(), '.git'))))],
    ['a made-up .git folder', (dir) => (rmSync(path.join(dir, '.git'), { recursive: true }), mkdirSync(path.join(dir, '.git')), writeFileSync(path.join(dir, '.git', 'commondir'), `${path.join(other(), '.git')}\n`), writeFileSync(path.join(dir, '.git', 'gitdir'), `${path.join(otherWt(), '.git')}\n`))],
    // Going up would find the next repository above.
    ['no .git any more', (dir) => rmSync(path.join(dir, '.git'), { recursive: true })],
  ];

  it.each(PLANTS.flatMap(([what, plant]) => [['the main folder', what, plant] as const, ['a worktree', what, plant] as const]))('in %s: %s', async (where, _what, plant) => {
    // All of it lies in one more repository: yours, with notes in it.
    repo(at('all'), at('all-wt'));
    project = at('all', 'app');
    const worktree = at('all', 'wt');
    repo(project, worktree);
    repo(other(), otherWt());
    known = [{ root: project, workspaces: [{ path: project }, { path: worktree }] }, { root: at('all'), workspaces: [{ path: at('all') }] }, { root: other(), workspaces: [{ path: other() }, { path: otherWt() }] }];
    for (const dir of [other(), otherWt(), at('all', 'notes')]) for (const f of ['skills/leak/SKILL.md', 'commands/notes.md']) put(path.join(dir, '.claude', f));
    const run = where === 'a worktree' ? worktree : project;
    plant(run);
    for (const to of [other(), otherWt(), at('all', 'notes')]) {
      for (const folder of ['.claude', '.agents']) link(path.join(run, folder), path.join(to, '.claude'));
      expect(await listed('claude', run), to).toEqual([]);
      expect(await listed('codex', run), to).toEqual([]);
      for (const folder of ['.claude', '.agents']) rmSync(path.join(run, folder));
    }
  });

  it('one more in a folder of the repository only makes the limit smaller', async () => {
    repo(project, at('wt'));
    put(path.join(project, '.claude', 'skills', 'good', 'SKILL.md'));
    const sub = path.join(project, 'app');
    link(path.join(sub, '.claude'), path.join(project, '.claude'));
    expect((await listed('claude', sub)).map((s) => s.name)).toEqual(['good']);
    mkdirSync(path.join(sub, '.git'));
    expect(await limits(sub)).toEqual([sub]);
  });

  it('your home folder is never in it, though it may be a repository', async () => {
    mkdirSync(at('.git'));
    known = [];
    expect([await repoOf(project, undefined, home), await repoOf(project, undefined, at('else'))]).toEqual([project, home]);
  });
});

describe('a link that works', () => {
  it('yours, in your home folder: skills and commands as a whole', async () => {
    link(at('.claude', 'skills'), at('outside', 'skills'));
    link(at('.claude', 'commands'), at('outside', 'commands'));
    link(at('.codex', 'skills'), at('outside', 'skills'));
    const [claude, codex] = [await listed('claude'), await listed('codex')];
    expect([claude.map((s) => s.name), codex.map((s) => s.name)]).toEqual([['leak', 'notes'], ['leak']]);
    for (const [skills, name] of [[claude, 'leak'], [claude, 'notes'], [codex, 'leak']] as const) expect(await read(skills, name)).toContain(WORDS);
    expect(await typed('notes')).toContain(WORDS);
  });

  it('one skill’s folder in a project', async () => {
    put(at('.agents', 'skills', 'shared', 'SKILL.md'));
    for (const folder of ['.claude', '.agents']) link(path.join(project, folder, 'skills', 'shared'), at('.agents', 'skills', 'shared'));
    const claude = (await listed('claude')).filter((s) => s.from === 'project');
    const codex = await codexSkills(codexSays(project, [path.join(project, '.agents', 'skills', 'shared', 'SKILL.md')]), places(project));
    for (const skills of [claude, await listed('codex'), codex]) {
      expect(skills.map((s) => s.name)).toEqual(['shared']);
      expect(await read(skills, 'shared')).toContain(WORDS);
    }
    // Codex reads it by itself, by its real path.
    expect((await mapSlash('/shared', project, at('.claude'), { codexHome: at('.codex'), userHome: home })).skill?.path).toBe(at('.agents', 'skills', 'shared', 'SKILL.md'));
  });

  it('a worktree’s .claude to its main checkout, and one folder of a project to another', async () => {
    repo(project, at('wt'));
    put(path.join(project, '.claude', 'skills', 'good', 'SKILL.md'));
    put(path.join(project, '.claude', 'commands', 'hello.md'));
    for (const folder of ['.claude', '.agents']) link(at('wt', folder), path.join(project, '.claude'));
    const skills = await listed('claude', at('wt'));
    expect(skills.map((s) => [s.from, path.basename(s.file!)])).toEqual([['project', 'SKILL.md'], ['project', 'hello.md']]);
    expect(await read(skills, 'good')).toContain(WORDS);
    expect(await typed('hello', at('wt'))).toContain(WORDS);
    expect((await listed('codex', at('wt'))).map((s) => s.name)).toEqual(['good']);
    link(path.join(project, '.agents', 'skills'), path.join(project, '.claude', 'skills'));
    expect((await listed('codex')).map((s) => s.name)).toEqual(['good']);
  });
});
