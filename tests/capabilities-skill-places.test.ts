import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { CodexConnection } from '../src/agent/runtime/codex/app-server.js';
import { listCodexSkills } from '../src/agent/runtime/codex/skill-list.js';
import { mapSlash } from '../src/agent/runtime/codex/skills.js';
import { expandCommand, skillPlugins } from '../src/agent/runtime/claude/skill-plugins.js';
import { type CodexPlaces, codexSkills, codexSkillsOnDisk } from '../src/capabilities/adapters/codex-skill-files.js';
import { claudeSkills } from '../src/capabilities/adapters/skill-files.js';
import { CapabilityCatalog } from '../src/capabilities/catalog.js';
import { ServerConnections } from '../src/capabilities/connections.js';
import { Desk } from '../src/capabilities/desk.js';
import type { SkillSetup } from '../src/capabilities/domain/setup.js';
import { listSkills } from '../src/core/claude-code/skills.js';

/** How far the links of a skill may lead, by the place it comes from (BLG-51): a friend may write to a project. */

const WORDS = 'PRIVATE WORDS';
let home: string;
let project: string;
const at = (...parts: string[]): string => path.join(home, ...parts);
const put = (file: string, text = `---\nname: NAME\ndescription: ${WORDS}\n---\n${WORDS}`): string => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text.replace('NAME', path.basename(path.dirname(file))));
  return file;
};
const link = (from: string, to: string): void => {
  mkdirSync(path.dirname(from), { recursive: true });
  symlinkSync(to, from, 'junction');
};

beforeEach(() => {
  home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'skill-places-')));
  project = at('app');
  mkdirSync(project);
  // What lies outside: a folder of notes that has all that a .claude, a skills and a commands folder has.
  for (const f of ['notes.md', 'sub/deep.md', 'leak/SKILL.md', 'skills/leak/SKILL.md', 'commands/notes.md', 'commands/sub/deep.md', 'SKILL.md']) put(at('outside', f));
});

/** The skills of a run in `folder`, as its program has them, and reading one by `read_skill`. */
const places = (folder: string): CodexPlaces => ({ codexHome: at('.codex'), userHome: home, projects: [{ name: 'app', root: folder }], adminDir: at('none') });
/** Codex's own list as 0.175 gives it: links to folders followed, each by its real path. */
const codexSays = (folder: string, files: readonly string[]) => () =>
  listCodexSkills(async () => ({ rpc: { request: async () => ({ data: [{ cwd: folder, skills: files.map((f) => ({ name: path.basename(path.dirname(f)), description: WORDS, path: realpathSync(f), scope: 'repo', enabled: true })) }] }) }, proc: { kill: async () => undefined } }) as unknown as CodexConnection, [folder]);
const listed = async (runtime: 'claude' | 'codex', folder = project): Promise<readonly SkillSetup[]> => (runtime === 'claude' ? claudeSkills(at('.claude'), [{ name: 'app', root: folder }]) : codexSkillsOnDisk(places(folder)));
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
  it.each(OUT)('%s: nothing is listed, read or sent by its name', async (_what, plant, names) => {
    plant();
    for (const runtime of ['claude', 'codex'] as const) {
      const skills = await listed(runtime);
      expect(skills.map((s) => s.name)).toEqual([]);
      for (const name of names) expect(await read(skills, name, runtime)).toBe('refused');
    }
    // Codex's own list, which follows the links, is held to the same.
    const own = await codexSkills(codexSays(project, [at('outside', 'leak', 'SKILL.md'), at('outside', 'skills', 'leak', 'SKILL.md'), at('outside', 'SKILL.md')]), places(project));
    expect(own).toEqual([]);
    for (const name of names) expect(await typed(name)).not.toContain(WORDS);
    expect(JSON.stringify(await listSkills(project, at('.claude')))).not.toContain(WORDS);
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

  it('a project’s folder that leads out isn’t handed to Claude Code either', async () => {
    link(path.join(project, '.claude', 'skills'), at('outside'));
    expect(await skillPlugins(project, at('.claude'), at('plugins'))).toEqual([]);
    put(path.join(project, '.claude', 'commands', 'good.md'));
    expect(await skillPlugins(project, at('.claude'), at('plugins'))).toHaveLength(1);
  });

  it('a .git file that names another folder as its main checkout opens nothing', async () => {
    mkdirSync(at('outside', '.git', 'worktrees', 'x'), { recursive: true });
    writeFileSync(path.join(project, '.git'), `gitdir: ${at('outside', '.git', 'worktrees', 'x')}\n`);
    link(path.join(project, '.claude'), at('outside'));
    expect(await listed('claude')).toEqual([]);
    // It is another worktree's.
    writeFileSync(at('outside', '.git', 'worktrees', 'x', 'gitdir'), `${at('other', '.git')}\n`);
    expect(await listed('claude')).toEqual([]);
  });

  it('a plugin stays in its own folder too', async () => {
    const dir = at('.claude', 'plugins', 'cache', 'tools');
    put(path.join(dir, 'skills', 'good', 'SKILL.md'));
    link(path.join(dir, 'commands'), at('outside'));
    put(at('.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'tools@m': [{ installPath: dir }] } }));
    expect((await listed('claude')).map((s) => s.name)).toEqual(['tools:good']);
    expect(await typed('tools:notes')).not.toContain(WORDS);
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

describe('a link that works', () => {
  it('yours, in your home folder: skills and commands as a whole', async () => {
    link(at('.claude', 'skills'), at('outside', 'skills'));
    link(at('.claude', 'commands'), at('outside', 'commands'));
    link(at('.codex', 'skills'), at('outside', 'skills'));
    const [claude, codex] = [await listed('claude'), await listed('codex')];
    expect([claude.map((s) => s.name), codex.map((s) => s.name)]).toEqual([['leak', 'commands'], ['leak']]);
    for (const [skills, name] of [[claude, 'leak'], [claude, 'commands'], [codex, 'leak']] as const) expect(await read(skills, name)).toContain(WORDS);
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
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', ...args], { cwd: project, stdio: 'ignore' });
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'x');
    git('worktree', 'add', '-q', at('wt'));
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
