import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CodexEvents } from '../src/agent/runtime/codex/events.js';
import { LoadFile } from '../src/capabilities/adapters/load-file.js';
import { UseFile } from '../src/capabilities/adapters/use-file.js';
import type { SkillSetup } from '../src/capabilities/domain/setup.js';
import { SkillBook } from '../src/capabilities/domain/skill-book.js';
import { skillFilesRead } from '../src/capabilities/domain/skill-reads.js';
import { TranscriptImporter } from '../src/capabilities/importer.js';
import { CapabilityRecorder } from '../src/capabilities/recorder.js';
import { CapabilityReporter } from '../src/capabilities/reporter.js';

/**
 * Skills Codex picks by itself (BLG-26): it opens the skill's SKILL.md with a command. The shapes
 * are those of a real run of codex-cli 0.175.0, its live notifications and its rollout.
 */

// Resolved, so a Windows drive is there as the code puts it.
const CWD = path.resolve('/work/app');
const FILE = path.resolve('/work/app/.agents/skills/teapot/SKILL.md');
const SECRET = 'hunter2';
const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const ts = (s: number): string => new Date(T0 + s * 1000).toISOString();
const TEAPOT: SkillSetup = { runtime: 'codex', name: 'teapot', from: 'project', where: 'app', file: FILE, chars: 400, added: T0 - 90 * 86_400_000 };

/** What the live run and the rollout say of one command. */
const READ = `cat ${FILE.replaceAll('\\', '/')} # ${SECRET}`;
const live = (command: string, turnId: string, over: object = {}) => ({ threadId: 'th', turnId, item: { type: 'commandExecution', id: `exec-${turnId}`, command: `/bin/zsh -lc '${command}'`, cwd: CWD, status: 'completed', aggregatedOutput: SECRET, exitCode: 0, durationMs: 1, ...over } });
const meta = (over: object = { history_mode: 'paginated' }) => ({ timestamp: ts(0), type: 'session_meta', payload: { id: 'th', cwd: CWD, ...over } });
const turnOf = (turn: string, s: number) => ({ timestamp: ts(s), type: 'turn_context', payload: { turn_id: turn, cwd: CWD } });
const script = (command: string, turn: string, s: number) => ({ timestamp: ts(s), type: 'response_item', payload: { type: 'custom_tool_call', call_id: `call-${turn}`, name: 'exec', input: `text(await tools.exec_command({cmd:${JSON.stringify(command)}}))\n` } });
const ran = (command: string, turn: string, s: number, over: object = {}) => ({ timestamp: ts(s), type: 'event_msg', payload: { type: 'item_completed', turn_id: turn, item: { type: 'CommandExecution', id: `exec-${turn}`, command: ['/bin/zsh', '-lc', command], cwd: CWD, status: 'completed', aggregated_output: SECRET, exit_code: 0, ...over } } });
const given = (turn: string, s: number) => ({ timestamp: ts(s), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `<skill>\n<name>teapot</name>\n<path>${FILE}</path>\n${SECRET}\n</skill>` }], internal_chat_message_metadata_passthrough: { turn_id: turn } } });

let home = '';
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'beluga-implicit-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const rollout = (...rows: object[]): void => {
  const dir = path.join(home, 'codex', 'sessions');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'rollout-1.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
};
const start = () => {
  const file = (name: string): string => path.join(home, 'beluga', name);
  const log = new UseFile({ file: file('uses.jsonl') });
  const loads = new LoadFile(file('loads.json'));
  const projectOf = (dir: string) => (dir.startsWith(CWD) ? CWD : undefined);
  const skills = new SkillBook({ realOf: () => undefined, projectOf, scan: async () => [TEAPOT] });
  const deps = { log, servers: () => [], skills, projectOf };
  const recorder = new CapabilityRecorder({ ...deps, now: () => T0 + 5_000 });
  const importer = new TranscriptImporter({ ...deps, loads, claudeHome: path.join(home, 'claude'), codexHome: path.join(home, 'codex'), stateFile: file('import.json'), you: () => ['rob'] });
  /** A live run of yours, as the app-server notifies it. */
  const runs = (...notes: object[]): void => {
    const run = { own: true, runtime: 'codex', id: 'r1', cwd: CWD };
    const ev = new CodexEvents(CWD, { onEvent: () => undefined }, { onSkillFile: (f, turn) => recorder.skill(run, { file: f, turn }) });
    for (const n of notes) ev.handle('item/completed', n as Record<string, unknown>);
  };
  return { log, loads, skills, recorder, importer, runs };
};
const uses = (log: UseFile) => log.all().map((u) => [u.name, u.call, u.at]);

describe('a skill Codex picks by itself', () => {
  it('counts once, live and imported twice, with its last use, and no word of the command is kept', async () => {
    rollout(meta(), turnOf('t1', 1), script(READ, 't1', 2), ran(READ, 't1', 3), turnOf('t2', 9), script(READ, 't2', 9), ran(READ, 't2', 10));
    const t = start();
    await t.skills.refresh();
    t.runs(live(READ, 't1'));
    expect(uses(t.log)).toEqual([['teapot', 'skill:t1:teapot', T0 + 5_000]]);
    const both = [['teapot', 'skill:t1:teapot', T0 + 5_000], ['teapot', 'skill:t2:teapot', T0 + 10_000]];
    await t.importer.run();
    expect(uses(t.log)).toEqual(both);
    const again = start();
    rmSync(path.join(home, 'beluga', 'import.json'));
    await again.importer.run();
    expect(uses(again.log)).toEqual(both);
    for (const f of readdirSync(path.join(home, 'beluga'))) expect(readFileSync(path.join(home, 'beluga', f), 'utf8')).not.toMatch(/hunter2|SKILL\.md|\bcat /);

    // In use: nothing says to turn it off.
    const now = T0 + 86_400_000;
    const reporter = new CapabilityReporter({ log: again.log, loads: again.loads, now: () => now, agents: [{ runtime: 'codex', loading: () => 'search', servers: async () => [], skills: async () => [TEAPOT] }] });
    await reporter.ask();
    const report = reporter.report(30);
    expect(report.rows).toMatchObject([{ label: 'teapot', calls: 2, lastUsed: T0 + 10_000 }]);
    expect(report.suggestions).toEqual([]);
  });

  it('counts once in a turn it was given with the message too', async () => {
    rollout(meta(), turnOf('t1', 1), given('t1', 1), ran(READ, 't1', 3));
    const t = start();
    await t.skills.refresh();
    t.recorder.skill({ own: true, runtime: 'codex', id: 'r1', cwd: CWD }, { name: 'teapot', file: FILE, turn: 't1' });
    t.runs(live(READ, 't1'));
    await t.importer.run();
    expect(uses(t.log)).toHaveLength(1);
  });

  it('is known in a rollout of an older Codex, by the call that asked for the command', async () => {
    const asked = (name: string, args: object, turn: string, s: number) => ({ timestamp: ts(s), type: 'response_item', payload: { type: 'function_call', name, arguments: JSON.stringify(args), call_id: `c${s}` } });
    rollout(meta({}), turnOf('t1', 1), asked('exec_command', { cmd: 'sed -n "1,200p" SKILL.md', workdir: path.dirname(FILE) }, 't1', 2), turnOf('t2', 3), asked('shell', { command: ['bash', '-lc', 'cat .agents/skills/teapot/SKILL.md'] }, 't2', 4), turnOf('t3', 5), script(READ, 't3', 6));
    const t = start();
    await t.importer.run();
    expect(uses(t.log).map((u) => u[1])).toEqual(['skill:t1:teapot', 'skill:t2:teapot', 'skill:t3:teapot']);
  });

  it('does not count a command that failed, only looked, or read a SKILL.md that is no skill here', async () => {
    const f = '.agents/skills/teapot/SKILL.md';
    rollout(meta(), turnOf('t1', 1), script(READ, 't1', 2), ran(READ, 't1', 3, { exit_code: 1, status: 'failed' }), turnOf('t2', 4), ran(`rg -n x ${f}`, 't2', 5), turnOf('t3', 6), ran('cat other/SKILL.md', 't3', 7));
    const t = start();
    await t.importer.run();
    t.runs(live(READ, 't4', { status: 'failed', exitCode: 1 }), live(`ls -la ${f}`, 't5'));
    expect(t.log.all()).toEqual([]);
  });
});

describe('what reads a SKILL.md', () => {
  const read = (command: string): string[] => skillFilesRead(command, { cwd: CWD, home: path.resolve('/home/kay') });
  const inApp = path.resolve(CWD, 's/SKILL.md');

  it.each([
    ['cat s/SKILL.md'],
    ["sed -n '1,220p' s/SKILL.md"],
    ['head -n 200 "s/SKILL.md"'],
    ['cat s/SKILL.md | head -50'],
    ['cat s/SKILL.md 2>/dev/null'],
    ['cat s/SKILL.md 2>&1'],
    ['cd s && cat SKILL.md'],
    ['git status; nl -ba s/SKILL.md && npm test'],
    [`/bin/zsh -lc 'sed -n '"'"'1,9p'"'"' s/SKILL.md'`],
  ])('%s', (command) => expect(read(command)).toEqual([inApp]));

  it('in your home folder', () => expect(read('cat ~/.codex/skills/x/SKILL.md')).toEqual([path.resolve('/home/kay/.codex/skills/x/SKILL.md')]));

  it.each([
    ['ls -la s/SKILL.md'],
    ['rg -n teapot s/SKILL.md'],
    ['cat s/SKILL.md | grep name'],
    ['wc -l s/SKILL.md'],
    ["sed -i '' 's/a/b/' s/SKILL.md"],
    ['cat > s/SKILL.md <<EOF\ncat s/SKILL.md\nEOF'],
    ["cat <<'EOF' > s/SKILL.md\nname: x\nEOF"],
    ['cat s/SKILL.md > copy.md'],
    ['cp s/SKILL.md /tmp && echo "cat s/SKILL.md"'],
    ['find . -name SKILL.md'],
    ['git diff -- s/SKILL.md'],
  ])('not %s', (command) => expect(read(command)).toEqual([]));
});

describe('the skills known here', () => {
  it('are known from a worktree of their project, through a link, and from an earlier version of a plugin', () => {
    const at = (p: string): string => path.resolve(p);
    const plugin = (v: string): string => at(`/home/.codex/plugins/cache/curated/linear/${v}/skills/triage/SKILL.md`);
    const book = new SkillBook({ realOf: (f) => (f === at('/home/.codex/skills/x/SKILL.md') ? at('/dotfiles/x/SKILL.md') : undefined), projectOf: (dir) => (dir === CWD || dir === at('/worktrees/wt') ? CWD : undefined), scan: async () => [] });
    book.add([TEAPOT, { ...TEAPOT, name: 'x', file: at('/dotfiles/x/SKILL.md') }, { ...TEAPOT, name: 'linear:triage', file: plugin('1.3.0') }]);
    expect(book.nameOf(at('/worktrees/wt/.agents/skills/teapot/SKILL.md'))).toBe('teapot');
    expect(book.nameOf(at('/home/.codex/skills/x/SKILL.md'))).toBe('x');
    expect(book.nameOf(plugin('1.2.0'))).toBe('linear:triage');
    expect(book.nameOf(at('/elsewhere/teapot/SKILL.md'))).toBeUndefined();
  });
});
