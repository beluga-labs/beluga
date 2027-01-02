import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expandCommand, skillOptions } from '../src/agent/runtime/claude/skill-plugins.js';
import { createCodexBackend } from '../src/agent/runtime/codex/runner.js';
import { mapSlash } from '../src/agent/runtime/codex/skills.js';
import { mapOpenCodeSlash } from '../src/agent/runtime/opencode/skills.js';
import type { AgentRunInput } from '../src/agent/types.js';
import { withBuiltInSkills } from '../src/core/built-in-skills/index.js';
import { listSkills } from '../src/core/claude-code/skills.js';
import { isSecretPath } from '../src/core/shares.js';
import { FakeCodex } from './fake-codex.js';
import { room } from './runtime-conformance.js';

/** Skills that come with Beluga (BLG-1992): the person's list only, until one is picked. */
let root: string;
let cwd: string;
let home: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'built-in-skills-')));
  cwd = path.join(root, 'repo');
  home = path.join(root, 'me', '.claude');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(home, { recursive: true });
  vi.stubEnv('BELUGA_HOME', path.join(root, 'beluga'));
  vi.stubEnv('BELUGA_CLAUDE_HOME', home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const write = (file: string, text: string): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const offered = async (): Promise<string[]> => (await withBuiltInSkills(await listSkills(cwd, home), cwd, home)).filter((s) => s.source === 'beluga').map((s) => s.name);
const pickedDirs = (): string[] => {
  try {
    return readdirSync(path.join(root, 'beluga', 'picked-skills'));
  } catch {
    return [];
  }
};

function input(prompt: string): AgentRunInput {
  return { prompt, requesterName: 'kay', viaAgent: false, context: [], scope: 'full', signal: new AbortController().signal, onEvent: () => undefined, onFileTouched: () => undefined, canUseTool: async () => true, place: { cwd, additionalDirectories: [], autoEdit: true, onSession: () => undefined } };
}

describe('skills that come with Beluga', () => {
  it('a run holds nothing of them until one is picked, then that one alone, with its other files', async () => {
    const names = await offered();
    expect(names).toContain('improve-animations');
    const sentTo = async (prompt: string): Promise<string> => {
      const codex = new FakeCodex();
      await createCodexBackend({ cwd, autoEdit: true, additionalDirectories: [], bridge: room, connect: codex.connect }).run(input(prompt));
      return JSON.stringify([...codex.sent('thread/start'), ...codex.sent('turn/start')]);
    };
    const plain = await sentTo('polish the dialog in /app/ui');
    for (const name of names) expect(plain).not.toContain(name);
    expect(plain).not.toMatch(/Kowalski|picked-skills/);
    expect(pickedDirs()).toEqual([]);
    // Claude Code loads skills from folders: no plugin of Beluga's brings one.
    expect(await skillOptions(true, cwd, home, path.join(root, 'plugins'))).toEqual({});

    const picked = await sentTo('/improve-animations review the dialog');
    expect(picked).toContain('# Improving Animations');
    expect(picked).toContain('review the dialog');
    expect(picked).not.toContain('# Design Engineering');
    const dirs = pickedDirs();
    expect(dirs).toHaveLength(1);
    const dir = path.join(root, 'beluga', 'picked-skills', dirs[0]!);
    const shipped = readdirSync(new URL('../src/core/built-in-skills/emil/improve-animations/', import.meta.url));
    expect(readdirSync(dir).sort()).toEqual([...shipped, 'LICENSE'].sort());
    expect(readFileSync(path.join(dir, 'LICENSE'), 'utf8')).toContain('Emil Kowalski');
    // In Beluga's private home, yet the agent may read it.
    expect(isSecretPath(path.join(dir, 'REVIEW.md'))).toBe(false);
  });

  it('every kind of agent gets the same picked text, and a file an agent changed is put back', async () => {
    const asked = '/prototype three menus';
    const claude = await expandCommand(asked, cwd, home);
    expect(claude).toContain('# Prototyping Variants');
    expect((await mapSlash(asked, cwd, home)).prompt).toBe(claude);
    expect((await mapOpenCodeSlash(asked, cwd, home, new Set())).prompt).toBe(claude);
    const file = path.join(root, 'beluga', 'picked-skills', pickedDirs()[0]!, 'PICKER.md');
    const shipped = readFileSync(file, 'utf8');
    writeFileSync(file, 'changed');
    const terminal = await expandCommand(asked, cwd, home, { pointer: true });
    expect(terminal).not.toContain('# Prototyping Variants');
    expect(terminal).toContain(path.join(path.dirname(file), 'SKILL.md'));
    expect(readFileSync(file, 'utf8')).toBe(shipped);
  });

  it('yours or the project’s of the same name wins, in the list and in the run', async () => {
    write(path.join(cwd, '.claude', 'skills', 'prototype', 'SKILL.md'), '---\nname: prototype\ndescription: ours\n---\nOUR WAY');
    write(path.join(root, 'me', '.agents', 'skills', 'break-ui', 'SKILL.md'), '---\nname: break-ui\ndescription: mine\n---\nMY WAY');
    const list = await withBuiltInSkills(await listSkills(cwd, home), cwd, home);
    expect(list.filter((s) => s.name === 'prototype')).toEqual([{ name: 'prototype', description: 'ours', kind: 'skill', source: 'project' }]);
    expect(list.filter((s) => s.name === 'break-ui')).toEqual([{ name: 'break-ui', description: 'mine', kind: 'skill', source: 'user' }]);
    expect(await expandCommand('/prototype a menu', cwd, home)).toBe('/prototype a menu');
    expect((await mapSlash('/prototype a menu', cwd, home)).skill?.path).toBe(path.join(cwd, '.claude', 'skills', 'prototype', 'SKILL.md'));
    expect((await mapSlash('/break-ui the card', cwd, home)).prompt).toContain('MY WAY');
    expect(pickedDirs()).toEqual([]);
  });
});
