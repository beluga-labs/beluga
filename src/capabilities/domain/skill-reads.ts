import path from 'node:path';

/**
 * Which SKILL.md files a shell command opens to read: how Codex takes in a skill it picks by
 * itself. One that writes, lists, searches or copies the file doesn't count. The live record and
 * the import both ask this, so they agree. Pure: the command goes no further than here.
 */
export interface CommandPlace {
  readonly cwd: string;
  readonly home: string;
}

/** Commands that print a file as it is, or a part of it. */
const READERS = new Set(['cat', 'bat', 'head', 'tail', 'less', 'more', 'nl', 'sed', 'get-content', 'gc', 'type']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish']);
const NESTED_MAX = 3;

interface Simple {
  readonly words: string[];
  /** What it prints goes to a file. */
  toFile: boolean;
  /** What it prints goes to the next command. */
  piped: boolean;
}

export function skillFilesRead(command: string | readonly string[], place: CommandPlace, nested = 0): string[] {
  const steps: Simple[] = typeof command === 'string' ? simpleCommands(command) : [{ words: [...command], toFile: false, piped: false }];
  const files = new Set<string>();
  let { cwd } = place;
  steps.forEach((step, i) => {
    const [first = '', ...args] = step.words;
    const name = path.posix.basename(first).toLowerCase();
    if (name === 'cd' && args[0]) cwd = resolve(args[0], { ...place, cwd });
    const script = SHELLS.has(name) ? args[args.findIndex((a) => /^-\w*c$/.test(a)) + 1] : undefined;
    if (script && nested < NESTED_MAX && args.some((a) => /^-\w*c$/.test(a))) for (const f of skillFilesRead(script, { ...place, cwd }, nested + 1)) files.add(f);
    if (!READERS.has(name) || step.toFile || !printed(steps, i)) return;
    if (name === 'sed' && args.some((a) => /^(-\w*i|--in-place)/.test(a))) return;
    for (const a of args) if (/(?:^|[\\/])SKILL\.md$/.test(a)) files.add(resolve(a, { ...place, cwd }));
  });
  return [...files];
}

/** Whether what a command prints comes back as it is: piped only into others that print it (`cat x | head`), not into a search or a count. */
function printed(steps: readonly Simple[], i: number): boolean {
  for (let at = i; steps[at]?.piped; at++) {
    const next = steps[at + 1];
    if (!next || next.toFile || !READERS.has(path.posix.basename(next.words[0] ?? '').toLowerCase())) return false;
  }
  return true;
}

function resolve(file: string, place: CommandPlace): string {
  const full = file.replace(/^(?:~|\$HOME|\$\{HOME\})(?=[\\/]|$)/, () => place.home);
  return path.resolve(place.cwd, full);
}

/** A shell line as its simple commands, quotes and escapes taken off, redirections apart, the body of a here-document left out. */
function simpleCommands(line: string): Simple[] {
  const out: Simple[] = [];
  let step: Simple = { words: [], toFile: false, piped: false };
  let word: string | undefined;
  /** The next word is where output goes, or a here-document's end. */
  let expects: 'output' | 'input' | 'heredoc' | undefined;
  const ends: string[] = [];
  const endWord = (): void => {
    if (word === undefined) return;
    if (expects === 'heredoc') ends.push(word);
    else if (expects === 'output') step.toFile ||= word !== '/dev/null' && !/^&?\d$/.test(word);
    else if (!expects && !(step.words.length === 0 && /^\w+=/.test(word))) step.words.push(word);
    expects = undefined;
    word = undefined;
  };
  const endStep = (piped = false): void => {
    endWord();
    if (step.words.length) out.push({ ...step, piped });
    step = { words: [], toFile: false, piped: false };
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === "'") {
      const end = line.indexOf("'", i + 1);
      word = (word ?? '') + line.slice(i + 1, end < 0 ? undefined : end);
      if (end < 0) break;
      i = end;
    } else if (c === '"') {
      word ??= '';
      for (i++; i < line.length && line[i] !== '"'; i++) {
        if (line[i] === '\\' && /["\\$`]/.test(line[i + 1] ?? '')) i++;
        word += line[i] ?? '';
      }
    } else if (c === '\\') {
      const next = line[++i] ?? '';
      // A line goes on; a Windows path keeps its separators.
      if (next !== '\n') word = (word ?? '') + (/\w/.test(next) ? `\\${next}` : next);
    } else if (c === '\n') {
      endStep();
      for (const end of ends.splice(0)) {
        for (;;) {
          const stop = line.indexOf('\n', i + 1);
          const body = line.slice(i + 1, stop < 0 ? undefined : stop);
          i = stop < 0 ? line.length : stop;
          if (body.trim() === end || stop < 0) break;
        }
      }
    } else if (c === '>') {
      // `2>` says nothing about what it prints.
      const errors = word === '2';
      if (word !== undefined && /^\d$/.test(word)) word = undefined;
      endWord();
      if (line[i + 1] === '>' || line[i + 1] === '|') i++;
      expects = errors ? 'input' : 'output';
      if (line[i + 1] === '&') (word = '&'), i++;
    } else if (c === '<') {
      endWord();
      const doc = line[i + 1] === '<' && line[i + 2] !== '<';
      while (line[i + 1] === '<' || (doc && line[i + 1] === '-')) i++;
      expects = doc ? 'heredoc' : 'input';
    } else if (c === ';' || c === '(' || c === ')') endStep();
    else if (c === '&' || c === '|') {
      const twice = line[i + 1] === c;
      if (twice) i++;
      endStep(c === '|' && !twice);
    } else if (/\s/.test(c)) endWord();
    else word = (word ?? '') + c;
  }
  endStep();
  return out;
}
