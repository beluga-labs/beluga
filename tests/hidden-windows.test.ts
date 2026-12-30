import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * On Windows a console program started without `windowsHide` can open a terminal window for a moment
 * (BLG-1935). So each start in the engine says which it wants: `windowsHide: true`, or `false` with
 * its reason (core/os-open.ts). The app's native shell has the same rule in clippy.toml.
 */

const STARTS = /^(spawn|spawnSync|execFile|execFileSync|exec|execSync|fork)$/;
/** Where a start's options come from a function or a caller that says it. */
const SAID_ELSEWHERE = /\bwindowsHide\b|\bspawnOptions\(/;
/** A command of yours in the terminal you typed it in: what it starts shows there. */
const IN_YOUR_TERMINAL = /\bstdio: (?:'inherit'|\[[^\]]*'inherit')/;
/** It starts what core/proc.ts was asked to, with the options that call gave. */
const PASSES_ON = 'src/core/proc-worker.ts';
/** Programs only a Mac or Linux has: nothing starts them on Windows. */
const NOT_WINDOWS = /^\(\s*'(\/(usr\/)?bin\/[\w-]+|open|osascript|sips|defaults|launchctl|systemctl|loginctl|pmset|security|plutil|sw_vers|scutil|ioreg|dscl)'/;

/** The names a file can start a program by: imported from Node or core/proc.ts, renamed or promisified. */
function starters(text: string): string[] {
  const named = [...text.matchAll(/import\s+(?!type\b)(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*'(?:node:child_process|child_process|[./\w-]*\/proc\.js)'/g)]
    .flatMap((m) => m[1]!.split(','))
    .map((n) => n.trim().split(/\s+as\s+/))
    .filter(([name]) => STARTS.test(name ?? ''))
    .map((n) => n.at(-1)!);
  const promised = [...text.matchAll(/const\s+([\w$]+)\s*=\s*promisify\(([\w$]+)\)/g)].filter((m) => named.includes(m[2]!)).map((m) => m[1]!);
  return [...named, ...promised, ...named.map((n) => `promisify(${n})`)];
}

/** A call's arguments, from its `(` to the `)` that closes it; quotes are stepped over. */
function argsAt(text: string, open: number): string {
  let depth = 0;
  let quote = '';
  for (let i = open; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === "'" || c === '"' || c === '`') quote = c;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return text.slice(open, i + 1);
  }
  return text.slice(open);
}

const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The starts that don't say whether their window is hidden: line → the call. */
function unsaid(text: string, file = ''): string[] {
  const names = starters(text);
  if (!names.length) return [];
  const call = new RegExp(`(?<![\\w$.'\`])(?:${names.map(escaped).join('|')})(?=\\()`, 'g');
  return [...text.matchAll(call)].flatMap((m) => {
    const args = argsAt(text, m.index + m[0].length);
    if (SAID_ELSEWHERE.test(args) || NOT_WINDOWS.test(args)) return [];
    if (/^\s*(\*|\/\/)/.test(text.slice(text.lastIndexOf('\n', m.index) + 1, m.index))) return [];
    if (/^src[\\/]cli[\\/]/.test(file) && IN_YOUR_TERMINAL.test(args)) return [];
    return [`${text.slice(0, m.index).split('\n').length} ${m[0]}${args.replace(/\s+/g, ' ').slice(0, 140)}`];
  });
}

describe('programs started on Windows', () => {
  it('sees a start that says nothing', () => {
    const from = "import { execFile, spawn as start } from '../core/proc.js';\nconst run = promisify(execFile);\n";
    expect(unsaid(`${from}start('git', ['(']);\nrun('git', [], { windowsHide: true });`)).toEqual(["3 start('git', ['('])"]);
    expect(unsaid(`${from}run('git');`)).toHaveLength(1);
    expect(unsaid(`${from}execFile('/bin/ps', []);`)).toEqual([]);
  });

  it('each says whether its window is hidden', () => {
    const files = globSync('src/**/*.ts').filter((f) => f.replaceAll('\\', '/') !== PASSES_ON);
    expect(files.length).toBeGreaterThan(100);
    expect(files.flatMap((f) => unsaid(readFileSync(f, 'utf8'), f).map((line) => `${f}:${line}`))).toEqual([]);
  });
});
