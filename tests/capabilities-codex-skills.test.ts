import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CodexConnect } from '../src/agent/runtime/codex/app-server.js';
import { createCodexBackend } from '../src/agent/runtime/codex/runner.js';
import { mapSlash } from '../src/agent/runtime/codex/skills.js';
import { listCodexSkills } from '../src/agent/runtime/codex/skill-list.js';
import { codexSkills, codexSkillsOnDisk } from '../src/capabilities/adapters/codex-skill-files.js';
import { LoadFile } from '../src/capabilities/adapters/load-file.js';
import { UseFile } from '../src/capabilities/adapters/use-file.js';
import type { SkillSetup } from '../src/capabilities/domain/setup.js';
import { CapabilityReporter } from '../src/capabilities/reporter.js';
import type { CapabilityReport } from '../src/shared/capabilities.js';
import { how } from '../packages/mac/src/views/usage/capabilities-words.js';
import { FakeCodex } from './fake-codex.js';
import { room } from './runtime-conformance.js';

/** Codex's skills in the report (BLG-25): as its app-server lists them, else from its folders. */

const NOW = Date.now() + 100 * 86_400_000;
let dir = '';
beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-codex-skills-')));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const at = (...parts: string[]): string => path.join(dir, ...parts);
const skillAt = (folder: string, name = path.basename(folder), description = 'x'.repeat(400)): string => {
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, 'SKILL.md');
  writeFileSync(file, `---\nname: ${name}\ndescription: ${description}\n---\nBody`);
  return file;
};
async function reportOf(skills: () => Promise<readonly SkillSetup[]>): Promise<CapabilityReport> {
  const reporter = new CapabilityReporter({ log: new UseFile({ file: null }), loads: new LoadFile(null), now: () => NOW, agents: [{ runtime: 'codex', loading: () => 'search', servers: async () => [], skills }] });
  await reporter.ask();
  return reporter.report(30);
}

describe('the skills Codex lists', () => {
  const entry = (name: string, file: string, scope: string, over: object = {}) => ({ name, description: 'x'.repeat(400), path: file, scope, enabled: true, pluginId: null, ...over });

  it('each get one row with its source and cost, one for two projects, and none of the cost when turned off', async () => {
    const mine = entry('mine', skillAt(at('home', 'mine')), 'user');
    const system = entry('imagegen', skillAt(at('home', '.system', 'imagegen')), 'system');
    const plugin = entry('linear:triage', skillAt(at('cache', 'triage')), 'user', { pluginId: 'linear@openai-curated' });
    const admin = entry('policy', skillAt(at('etc', 'policy')), 'admin');
    const off = entry('quiet', skillAt(at('home', 'quiet')), 'user', { enabled: false });
    const repo = entry('deploy', skillAt(at('app', '.agents', 'skills', 'deploy')), 'repo');
    const codex = new FakeCodex();
    codex.skills = [
      { cwd: at('app'), skills: [repo, mine, system, plugin, admin, off] },
      { cwd: at('web'), skills: [mine, system, plugin, admin, off] },
    ];
    const backend = createCodexBackend({ cwd: dir, autoEdit: true, additionalDirectories: [], bridge: room, connect: codex.connect });
    const r = await reportOf(() => backend.skillSetups!([at('app'), at('web')]));
    const rows = Object.fromEntries(r.rows.map((x) => [x.label, x]));
    expect(r.rows).toHaveLength(6);
    expect(rows.mine).toMatchObject({ from: 'user', setUp: true });
    expect(rows.deploy).toMatchObject({ from: 'project', where: 'app' });
    expect(rows.imagegen).toMatchObject({ from: 'system' });
    expect(rows['linear:triage']).toMatchObject({ from: 'plugin', where: 'linear' });
    for (const name of ['mine', 'deploy', 'imagegen', 'linear:triage', 'policy']) expect(rows[name]!.context!.tokens).toBeGreaterThan(100);
    expect(rows.quiet).toMatchObject({ off: true });
    expect(rows.quiet!.context).toBeUndefined();

    // Where to turn each off: its file in config.toml, or its plugin; never a folder to move.
    const advice = Object.fromEntries(r.suggestions.map((s) => [s.name, how(s)]));
    expect(Object.keys(advice).sort()).toEqual(['deploy', 'imagegen', 'linear:triage', 'mine', 'policy']);
    for (const [name, s] of [['mine', mine], ['deploy', repo], ['imagegen', system], ['policy', admin]] as const) expect(advice[name]).toContain(`path = '${s.path}'`);
    expect(advice['linear:triage']).toMatch(/linear plugin/);
    // Asked, and nothing written.
    expect(codex.requests.map((q) => q.method)).toEqual(['initialize', 'initialized', 'skills/list']);
    expect(codex.sent('skills/list')).toEqual([{ cwds: [at('app'), at('web')] }]);
  });

  it('are refused, to read the folders instead, when Codex is too old, will not start or takes too long', async () => {
    const never: CodexConnect = () => new Promise(() => undefined);
    await expect(listCodexSkills(() => new FakeCodex().connect({ cwd: dir }), [dir])).rejects.toThrow();
    await expect(listCodexSkills(() => Promise.reject(new Error('no codex')), [dir])).rejects.toThrow('no codex');
    await expect(listCodexSkills(() => never({ cwd: dir }), [dir], 5)).rejects.toThrow('too long');
  });
});

describe('the folders Codex reads', () => {
  it('give the skills of every place, links followed, each file once, and are left as they were', async () => {
    const shared = skillAt(at('dotfiles', 'shared'));
    for (const home of ['codex/skills', 'user/.agents/skills']) {
      mkdirSync(at(home), { recursive: true });
      symlinkSync(path.dirname(shared), at(home, 'shared'), 'junction');
    }
    skillAt(at('codex', 'skills', '.system', 'imagegen'));
    skillAt(at('user', '.agents', 'skills', 'group', 'nested'));
    mkdirSync(at('repo', '.git'), { recursive: true });
    mkdirSync(at('repo', 'packages', 'app'), { recursive: true });
    skillAt(at('repo', '.agents', 'skills', 'deploy'));
    skillAt(at('.agents', 'skills', 'above-the-repository'));
    skillAt(at('etc', 'policy'));
    const quiet = skillAt(at('codex', 'skills', 'quiet'));
    const plugin = (market: string, name: string, skill: string): string => skillAt(at('codex', 'plugins', 'cache', market, name, '1.2.0', 'skills', skill));
    plugin('curated', 'linear', 'triage');
    plugin('curated', 'stopped', 'never');
    writeFileSync(at('codex', 'config.toml'), `model = "x"\n[[skills.config]]\npath = '${quiet}'\nenabled = false\n[plugins."linear@curated"]\nenabled = true\n[plugins."stopped@curated"]\nenabled = false\n`);

    const places = { codexHome: at('codex'), userHome: at('user'), projects: [{ name: 'app', root: at('repo', 'packages', 'app') }], adminDir: at('etc') };
    const before = snapshot(dir);
    const found = await codexSkillsOnDisk(places);
    expect(found.map((s) => [s.name, s.from, s.where]).sort()).toEqual([
      ['deploy', 'project', 'repo'],
      ['imagegen', 'system', undefined],
      ['linear:triage', 'plugin', 'linear'],
      ['nested', 'user', undefined],
      ['policy', 'admin', undefined],
      ['quiet', 'user', undefined],
      ['shared', 'user', undefined],
    ]);
    expect(found.find((s) => s.name === 'shared')?.file).toBe(shared);
    expect(found.find((s) => s.name === 'quiet')).toMatchObject({ off: true, chars: 0 });
    // Codex can't list them: the report has these.
    const r = await reportOf(() => codexSkills(() => listCodexSkills(() => new FakeCodex().connect({ cwd: dir }), [dir]), places));
    expect(r.rows.map((x) => x.label).sort()).toEqual(found.map((s) => s.name).sort());
    expect(snapshot(dir)).toEqual(before);
  });
});

/** Every file under a folder with its words and when it was written. */
function snapshot(root: string): Record<string, string> {
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
  return Object.fromEntries(files.map((f) => [f, `${statSync(f).mtimeMs} ${readFileSync(f, 'utf8')}`]));
}

describe('a typed /name on Codex with the search on, where its list of skills may be left out', () => {
  const own = () => ({ codexHome: at('codex'), userHome: at('home') });

  it('a skill Codex has too goes in as its own skill input, by its real path', async () => {
    const file = skillAt(at('codex', 'skills', 'mine'));
    expect(await mapSlash('/mine now', at('app'), at('claude'), own())).toEqual({ prompt: 'Use the mine skill: now', skill: { name: 'mine', path: file }, notes: [] });
  });

  it('one that only Claude Code has goes in as its text, as Codex drops a file it doesn’t know; with the search off, as it always did', async () => {
    const file = at('app', '.claude', 'skills', 'deploy', 'SKILL.md');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '---\nname: deploy\ndescription: Ship it\nmodel: opus\n---\nDeploy the app.\n');
    const on = await mapSlash('/deploy staging', at('app'), at('claude'), own());
    expect(on).toMatchObject({ read: { name: 'deploy', path: file }, notes: ['/deploy runs on Codex without its model (not on Codex).'] });
    expect(on.skill).toBeUndefined();
    expect(on.prompt).toMatch(/^Use the deploy skill: staging[\s\S]*Deploy the app\./);
    expect(await mapSlash('/deploy staging', at('app'), at('claude'))).toEqual({ prompt: 'Use the deploy skill: staging', skill: { name: 'deploy', path: file }, notes: on.notes });
  });
});
