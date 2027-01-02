import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HEAVY_WORK_DEFAULT, heavyBudget } from '../src/shared/heavy-work.js';
import { GATE_SCRIPT, GAVE_UP, type Gate, gatedBashInput, heavyNeed, isHeavyCommand, maxWaitSec, memoryOf, runningHeavy, withPeak } from '../src/workspaces/heavy-work.js';

describe('which commands are heavy work', () => {
  it.each([
    'npm test',
    'CI=1 npx tsc --noEmit',
    'cd web && npm run lint 2>&1 | tail -20',
    'cargo test --workspace',
    // Sent off with & and waited for: what filled a 24 GB Mac with six type checks, none or half of them counted.
    '(npx tsc --noEmit | head) & (cd packages/mac && npx tsc --noEmit | head) & wait',
    'npm test &',
  ])('%s is heavy', (command) => expect(isHeavyCommand(command)).toBe(true));

  it.each([
    'npm run dev',
    'tsc --watch',
    "python3 - <<'E'\nnpm test\nE",
    'BELUGA_KEEP=1 npm test &',
    '',
  ])('%s is not', (command) => expect(isHeavyCommand(command)).toBe(false));
});

describe('what heavy work gets', () => {
  const mac = { memGB: 24, cores: 14 };

  it('Auto sizes runs and workers from memory and cores', () => {
    expect(heavyBudget(HEAVY_WORK_DEFAULT, mac)).toEqual({ runs: 3, workers: 4, lowMemory: 20 });
    expect(heavyBudget(HEAVY_WORK_DEFAULT, { memGB: 8, cores: 8 })).toEqual({ runs: 1, workers: 2, lowMemory: 20 });
    expect(heavyBudget(HEAVY_WORK_DEFAULT, { memGB: 128, cores: 32 })).toEqual({ runs: 8, workers: 4, lowMemory: 20 });
    // Always at least one run with one worker, however small.
    expect(heavyBudget(HEAVY_WORK_DEFAULT, { memGB: 2, cores: 1 })).toEqual({ runs: 1, workers: 1, lowMemory: 20 });
  });
});

describe('the memory heavy work needs', () => {
  it('counts what runs side by side, and takes what was measured over a guess', () => {
    const both = 'npx tsc --noEmit & (cd web && npx tsc --noEmit) & wait';
    const guess = heavyNeed(both, '/w/app/one', {});
    expect(guess.gb).toBe(6);
    expect(heavyNeed('npx tsc --noEmit && npx vitest run', '/w/app/one', {}).gb).toBe(3);
    // Another worktree of the same project knows it already.
    expect(heavyNeed(both, '/w/app/two', { [guess.key]: 8.5 }).gb).toBe(8.5);
  });

  it('adds up a command with all it started, and forgets a high peak slowly', () => {
    const gb = 1024 ** 2;
    expect(memoryOf(`10 1 ${gb}\n11 10 ${gb}\n12 11 ${2 * gb}\n20 1 ${9 * gb}\n`, [10])).toBe(4);
    // A Mac's top: a heading, units, and a sign for what changed.
    expect(memoryOf('PID    PPID  MEM\n10 1 1024M+\n11 10 2G \n20 1 9G\n', [10])).toBe(3);
    expect(withPeak({ a: 2 }, 'a', 9)).toEqual({ a: 9 });
    expect(withPeak({ a: 9 }, 'a', 4)).toEqual({ a: 8 });
  });
});

describe('a heavy Bash call, wrapped', () => {
  const gate: Gate = { node: '/n/node', script: '/h/gate.mjs', slots: '/h/slots', budget: { runs: 2, workers: 3, lowMemory: 20 } };

  it('takes a turn, runs the command and gives the turn back', () => {
    const out = gatedBashInput('Bash', { command: 'npm test', description: 'Run tests' }, gate, 'abc', 'w: npm test');
    expect(out?.description).toBe('Run tests');
    const command = String(out?.command);
    expect(command).toContain(`'/n/node' '/h/gate.mjs' take '/h/slots' 'abc' $$ 2 3 20 60 'w: npm test'`);
    expect(command).toContain('{\nnpm test\n}');
    expect(command).toContain(`'/n/node' '/h/gate.mjs' give '/h/slots' 'abc'`);
    expect(command).toContain(`(exit ${GAVE_UP})`);
  });

  it('waits its turn without a limit in the background, and within its timeout in front', () => {
    expect(String(gatedBashInput('Bash', { command: 'npm test', run_in_background: true }, gate, 'a', 'l')?.command)).toContain(' 2 3 20 0 ');
    expect(maxWaitSec(undefined)).toBe(60);
    expect(maxWaitSec(600_000)).toBe(240);
    expect(maxWaitSec(10_000)).toBe(15);
  });

  it('leaves light commands, other tools and gated ones alone', () => {
    expect(gatedBashInput('Bash', { command: 'git status' }, gate, 'a', 'l')).toBeUndefined();
    expect(gatedBashInput('Read', { command: 'npm test' }, gate, 'a', 'l')).toBeUndefined();
    const once = gatedBashInput('Bash', { command: 'npm test' }, gate, 'a', 'l')!;
    expect(gatedBashInput('Bash', once, gate, 'b', 'l')).toBeUndefined();
  });
});

// Real shells and a real gate script: not on Windows (Claude Code's Bash there is Git Bash; the gate is POSIX-only for now).
describe.skipIf(process.platform === 'win32')('the gate script', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const setup = () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'heavy-'));
    dirs.push(home);
    const script = path.join(home, 'gate.mjs');
    writeFileSync(script, GATE_SCRIPT);
    const slots = path.join(home, 'slots');
    const gate = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 20_000 });
    return { home, script, slots, gate };
  };
  // lowMemory 0: the test never depends on how much memory this machine has free.
  const take = (g: ReturnType<typeof setup>, id: string, pid: number, wait = 0, runs = 1) => g.gate('take', g.slots, id, String(pid), String(runs), '3', '0', String(wait), `label ${id}`);

  it('frees a turn whose shell is gone', () => {
    const g = setup();
    const dead = spawnSync(process.execPath, ['-e', '0']).pid!;
    expect(take(g, 'gone', dead).status).toBe(0);
    expect(runningHeavy(g.slots)).toEqual([]);
    expect(take(g, 'next', process.pid, 1).status).toBe(0);
  });

  // 24 GB, 45% free, Fast (6 at once, 15% kept): three agents start pairs of type checks within a minute.
  const asked = (g: ReturnType<typeof setup>, id: string, pid: number, gb: number, wait: number, memory: object) => {
    const file = path.join(g.home, 'memory.json');
    writeFileSync(file, JSON.stringify(memory));
    const run = spawn(process.execPath, [g.script, 'take', g.slots, id, String(pid), '6', '7', '15', String(wait), id, JSON.stringify({ gb })], { env: { ...process.env, BELUGA_HEAVY_MEMORY: file }, stdio: 'ignore' });
    return new Promise<number | null>((done) => run.on('exit', done));
  };

  it('starts one pair of type checks, not three, when memory has room for one', async () => {
    const g = setup();
    const memory = { totalGB: 24, free: 45, pressure: 1 };
    // All at the same moment: they must not all count the same free memory.
    const ends = await Promise.all(['a', 'b', 'c'].map((id) => asked(g, id, process.pid, 8, 1, memory)));
    expect(ends.sort()).toEqual([0, GAVE_UP, GAVE_UP]);
    // Swapping makes memory look free again: the room from before the first one still counts.
    expect(await asked(g, 'd', process.pid, 8, 1, { ...memory, free: 80 })).toBe(GAVE_UP);
    const [first] = runningHeavy(g.slots);
    g.gate('give', g.slots, first!.id!);
    // With nothing running one always starts, however short memory is.
    expect(await asked(g, 'next', process.pid, 8, 1, { totalGB: 24, free: 3, pressure: 4 })).toBe(0);
  });

  it('lets small ones run together while memory has room, and holds them under pressure', async () => {
    const g = setup();
    const memory = { totalGB: 24, free: 60, pressure: 1 };
    expect(await asked(g, 'a', process.pid, 2, 1, memory)).toBe(0);
    expect(await asked(g, 'b', process.pid, 2, 1, memory)).toBe(0);
    expect(await asked(g, 'c', process.pid, 2, 1, { ...memory, pressure: 2 })).toBe(GAVE_UP);
  });

  it('keeps the turn while a test sent off with & still runs', () => {
    const g = setup();
    const gate: Gate = { node: process.execPath, script: g.script, slots: g.slots, budget: { runs: 1, workers: 1, lowMemory: 0 } };
    const what = { kind: 'tests' as const, targets: [], where: 'w' };
    // Stands in for the test runner: a node whose command line says vitest, until its file goes.
    const stop = path.join(g.home, 'running');
    writeFileSync(stop, '');
    const runner = `'${process.execPath}' -e 'const t=setInterval(()=>{if(!require("fs").existsSync(process.argv[2]))clearInterval(t)},50)' vitest '${stop}' > /dev/null 2>&1 &`;
    const wrapped = String(gatedBashInput('Bash', { command: 'npm test &' }, gate, 'off', 'w: npm test &', what)?.command).replace('{\nnpm test &\n}', `{\n${runner}\n}`);
    expect(spawnSync('/bin/sh', ['-c', wrapped], { encoding: 'utf8', timeout: 20_000 }).status).toBe(0);
    expect(runningHeavy(g.slots)).toHaveLength(1);
    rmSync(stop);
    expect(take(g, 'next', process.pid, 10).status).toBe(0);
  });

  it('runs the wrapped command with its workers, keeps its exit status and gives the turn back', () => {
    const g = setup();
    const gate: Gate = { node: process.execPath, script: g.script, slots: g.slots, budget: { runs: 1, workers: 5, lowMemory: 0 } };
    const wrapped = String(gatedBashInput('Bash', { command: 'npm test' }, gate, 'run', 'w: npm test')?.command).replace('{\nnpm test\n}', `{\necho "workers=$VITEST_MAX_WORKERS"; sh -c 'echo "inherited=$TEST_CONCURRENCY"'; (exit 3)\n}`);
    // The gate keeps a count already set, so a suite run under a gate (Beluga's own) must not pass its counts on.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'VITEST_MAX_WORKERS' && k !== 'TEST_CONCURRENCY'));
    for (const shell of ['/bin/sh', '/bin/bash', '/bin/zsh'].filter((sh) => existsSync(sh))) {
      const run = spawnSync(shell, ['-c', wrapped], { encoding: 'utf8', timeout: 20_000, env });
      expect(run.stdout.trim(), shell).toBe('workers=5\ninherited=5');
      expect(run.status, shell).toBe(3);
      expect(readdirSync(g.slots), shell).toEqual([]);
    }
  });
});
