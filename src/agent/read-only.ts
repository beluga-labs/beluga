/**
 * Shell commands that only look: what Claude may run in a project's main folder, where nothing
 * may change (work happens in worktrees). Deliberately conservative: anything not clearly
 * read-only (redirects into files, command substitution, unknown programs, flags that write or
 * run other programs) counts as a change. PowerShell is read by rules of its own, as its words
 * and quotes aren't Bash's. Browser-safe: no Node imports.
 */

/** Programs that never write, with flags that would make them write or run something else. */
const PROGRAMS: Readonly<Record<string, readonly string[]>> = {
  ls: [],
  cat: [],
  head: [],
  tail: [],
  wc: [],
  pwd: [],
  echo: [],
  printf: [],
  true: [],
  file: [],
  stat: [],
  du: [],
  df: [],
  which: [],
  type: [],
  tree: ['-o'],
  grep: [],
  egrep: [],
  fgrep: [],
  rg: ['--pre'],
  find: ['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprint0', '-fprintf', '-fls'],
  sort: ['-o', '--output'],
  cut: [],
  tr: [],
  nl: [],
  column: [],
  jq: [],
  diff: [],
  basename: [],
  dirname: [],
  realpath: [],
  readlink: [],
  date: [],
  cd: [],
};

/** git subcommands that only read (some only in a listing form, checked below). */
const GIT_READ = new Set([
  'status', 'log', 'diff', 'show', 'blame', 'grep', 'shortlog', 'describe', 'rev-parse', 'rev-list', 'ls-files', 'ls-tree', 'ls-remote',
  'cat-file', 'merge-base', 'name-rev', 'for-each-ref', 'show-ref', 'count-objects', 'check-ignore', 'check-attr', 'whatchanged', 'version', 'help',
  'branch', 'tag', 'remote', 'config', 'stash', 'worktree', 'reflog',
]);

/** Flags that make `git branch` list rather than create, rename or delete. */
const BRANCH_LIST = /^(-a|-r|-l|-v|-vv|--all|--remotes|--list|--verbose|--show-current|--no-color|--color(=.*)?|--sort=.*|--format=.*|--contains|--no-contains|--merged|--no-merged|--points-at|--column|--no-column|--abbrev=.*)$/;
/** Flags that make git list branches whatever else is there: a name after them is a commit or a pattern, never a new branch. */
const BRANCH_FILTER = /^(-l|--list|--(no-)?contains|--(no-)?merged|--points-at)$/;

/** Split a command line into its simple commands (on |, ||, &&, ;, & and newlines), keeping quotes intact. */
export function segments(command: string): string[] | undefined {
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | undefined;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      if (ch === quote) quote = undefined;
      if (ch === '\\' && quote === '"') {
        cur += ch + (command[++i] ?? '');
        continue;
      }
      cur += ch;
      continue;
    }
    // Outside quotes a backslash makes the next character plain (\' is not a quote, \; not a separator).
    if (ch === '\\') {
      cur += ch + (command[++i] ?? '');
      continue;
    }
    // $'…' has escapes of its own, and a quote in a comment opens nothing: where the words end can't be told.
    if (ch === '$' && command[i + 1] === "'") return undefined;
    if (ch === '#' && !/\S$/.test(cur) && /^[^\n]*['"]/.test(command.slice(i))) return undefined;
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '|' || ch === ';' || ch === '&' || ch === '\n') {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (quote) return undefined;
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

/** The words of one simple command (quotes removed). */
export function words(segment: string): string[] {
  return (segment.match(/'[^']*'|"(?:\\.|[^"\\])*"|[^\s]+/g) ?? []).map((w) => w.replace(/^'(.*)'$/s, '$1').replace(/^"(.*)"$/s, '$1'));
}

/** Output redirection that only goes to the terminal or nowhere (2>&1, >/dev/null). */
export const HARMLESS_REDIRECT = /\d?>&\d|\d?>\s*\/dev\/null/g;

function gitReads(args: readonly string[]): boolean {
  let i = 0;
  // Global options before the subcommand: only the harmless ones.
  while (i < args.length && args[i]!.startsWith('-')) {
    const a = args[i]!;
    if (a === '--no-pager' || a === '-P' || a === '--no-optional-locks') i++;
    else if (a === '-C') i += 2;
    else return false;
  }
  const sub = args[i];
  const rest = args.slice(i + 1);
  if (!sub || !GIT_READ.has(sub)) return false;
  // --output writes a file; grep -O opens a pager program.
  if (rest.some((a) => a.startsWith('--output') || a === '-O' || a.startsWith('--open-files-in-pager'))) return false;
  const positional = rest.filter((a) => !a.startsWith('-'));
  switch (sub) {
    case 'branch':
      return rest.every((a) => !a.startsWith('-') || BRANCH_LIST.test(a)) && (positional.length === 0 || rest.some((a) => BRANCH_FILTER.test(a)));
    case 'tag':
      return rest.length === 0 || rest.includes('-l') || rest.includes('--list');
    case 'remote':
      return rest.length === 0 || rest.every((a) => a === '-v' || a === '--verbose') || rest[0] === 'show' || rest[0] === 'get-url';
    case 'config':
      return rest.some((a) => ['--get', '--get-all', '--get-regexp', '--list', '-l'].includes(a)) && !rest.some((a) => ['--add', '--unset', '--unset-all', '--replace-all', '--rename-section', '--remove-section', '-e', '--edit'].includes(a));
    case 'stash':
      return rest[0] === 'list' || rest[0] === 'show';
    case 'worktree':
      return rest[0] === 'list';
    case 'reflog':
      return rest.length === 0 || rest[0] === 'show' || rest[0]!.startsWith('-');
    default:
      return true;
  }
}

function npmReads(args: readonly string[]): boolean {
  return ['ls', 'list', 'view', 'info', 'outdated', 'why', 'explain', '--version', '-v'].includes(args[0] ?? '');
}

/**
 * Environment settings a read-only command may lead with (they only change how it prints). Others
 * can run programs (GIT_EXTERNAL_DIFF, GIT_SSH_COMMAND, PATH…), and a bare `PATH=…` would last
 * for the commands after it.
 */
const SAFE_ENV = /^(GIT_PAGER|PAGER|LESS|LANG|LC_ALL|LC_CTYPE|TERM|NO_COLOR|COLUMNS|TZ)=[\w.:/=-]*$/;

/** A line or a range of lines: `12`, `$`, `/pattern/`, `12,40`, `/a/,/b/`. */
const SED_ADDRESS = String.raw`(\d+|\$|/(?:\\.|[^/\\])*/)`;
/** Scripts that only print or stop: `12,40p`, `/x/p`, `5q`, `=` (sed's `w`, `e`, `r` and `s///w` write or run things). */
const SED_PRINT = new RegExp(String.raw`^(${SED_ADDRESS}(,${SED_ADDRESS})?)?\s*[pq=]$`);

/** `sed` that only prints (`sed -n '12,40p' file`): never in place, and only print scripts. */
function sedPrints(args: readonly string[]): boolean {
  let script = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '-n' || a === '--quiet' || a === '--silent' || a === '-E' || a === '-r' || a === '--regexp-extended') continue;
    if (a === '-e' || a === '--expression') {
      const next = args[++i];
      if (next === undefined || !SED_PRINT.test(next)) return false;
      script = true;
      continue;
    }
    // -i, -f (a script file), -s… anything else isn't plainly a read.
    if (a.startsWith('-')) return false;
    // The first word that isn't a flag is the script (when -e gave none); the rest are files.
    if (!script) {
      if (!SED_PRINT.test(a)) return false;
      script = true;
    }
  }
  return script;
}

const CM_READS = new Set(['status', 'log', 'find', 'cat', 'history', 'ls', 'wi', 'workspaceinfo', 'getstatus', 'version']);

function simpleReads(segment: string): boolean {
  const all = words(segment);
  const start = all.findIndex((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
  // A bare assignment changes the shell for what follows: not a read.
  if (start < 0) return false;
  if (!all.slice(0, start).every((w) => SAFE_ENV.test(w))) return false;
  return programReads(all.slice(start));
}

/** One program with its arguments, as the program gets them. */
function programReads([program, ...args]: readonly string[]): boolean {
  if (!program) return true;
  if (program === 'git') return gitReads(args);
  // Plastic's cm, only what looks (never diff: with two revisions it opens a window).
  if (program === 'cm') return CM_READS.has(args[0] ?? '') && !args.some((a) => a.startsWith('--file') || a.startsWith('--download'));
  if (program === 'npm' || program === 'pnpm' || program === 'yarn') return npmReads(args);
  if (program === 'node' || program === 'python3' || program === 'python') return args.length === 1 && (args[0] === '--version' || args[0] === '-v' || args[0] === '-V');
  if (program === 'sed') return sedPrints(args);
  // The variables' names and values, printed (with a program after it, env would run that).
  if (program === 'env') return args.every((a) => a === '-0' || a === '--null');
  if (program === 'printenv') return args.every((a) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(a) || a === '-0' || a === '--null');
  const banned = PROGRAMS[program];
  if (!banned) return false;
  return !args.some((a) => banned.some((b) => a === b || a.startsWith(`${b}=`)));
}

/**
 * PowerShell commands that only look or format, and their aliases. Not ForEach-Object: it calls a
 * method by name (`ForEach-Object Delete`). No alias that is another program on macOS or Linux and writes there (`compare`, `write`).
 */
const POWERSHELL_READS = new Set(
  (
    'get-childitem gci dir ls get-content gc cat type get-item gi get-itemproperty gp get-filehash get-location gl pwd set-location sl cd ' +
    'get-process gps ps get-service get-command gcm get-date get-member gm test-path resolve-path split-path join-path ' +
    'select-object select select-string sls where-object where sort-object sort group-object group measure-object measure compare-object diff ' +
    'convertfrom-json convertto-json format-list fl format-table ft out-string out-null write-output echo'
  ).split(' '),
);

/** Parameters every cmdlet has that set a variable (`-OutVariable x`). */
const POWERSHELL_SETS = /^-([oewip]v|(out|error|warning|information)v\w*|pi\w*)(:|$)/i;
/** Typographic quotes and dashes, which PowerShell takes as plain ones, and a line break JavaScript doesn't count as a space. */
const POWERSHELL_LOOKALIKE = /[\u0085\u2013-\u2015\u2018-\u201e]/;
/** Output that goes nowhere, or to the terminal. */
const POWERSHELL_QUIET = /[\d*]?>\s*\$null(?=[\s;|]|$)|[2-6*]>&1(?=[\s;|]|$)/iy;
/** A quoted piece that ends its word: `"a"b` is two words to PowerShell, and `""` in quotes is a quote. */
const POWERSHELL_QUOTED = /(?:'([^']*)'|"((?:[^"`$]|\$(?:env:\w+|HOME|PWD)\b)*)")(?=[\s;|,]|$)/iy;
/** Plain characters, and the variables a read may name. */
const POWERSHELL_PLAIN = /(?:[^\s'"`$(){}<>;|&,]|\$(?:env:\w+|HOME|PWD)\b)+/iy;

/**
 * A PowerShell line's commands, as words; or the text from where it can't be told what runs:
 * parentheses, braces, `$(…)`, `&`, a redirect, a backtick, another variable, a comment.
 */
function powerShellParts(command: string): readonly string[][] | string {
  const parts: string[][] = [[]];
  let open = false; // The last word goes on.
  for (let i = 0; i < command.length; ) {
    const take = (re: RegExp): RegExpExecArray | null => ((re.lastIndex = i), re.exec(command));
    const add = (text: string): void => {
      const words = parts.at(-1)!;
      if (open) words.push(words.pop()! + text);
      else words.push(text);
      open = true;
    };
    // With no command before it, `2>&1` is the name of one.
    const quiet = parts.at(-1)!.length ? take(POWERSHELL_QUIET) : null;
    if (quiet) {
      i += quiet[0].length;
      open = false;
      continue;
    }
    const ch = command[i]!;
    if (/[\s;|,]/.test(ch) || command.startsWith('&&', i)) {
      if (/[;|&\r\n]/.test(ch)) parts.push([]);
      open = false;
      i += ch === '&' ? 2 : 1;
      continue;
    }
    const quoted = take(POWERSHELL_QUOTED);
    const plain = quoted ? null : take(POWERSHELL_PLAIN);
    // A comment, a splat (`@args`), a bracket (`]a` is two words), and `--%`, after which nothing is read as usual.
    if ((!quoted && !plain) || (plain && !open && /^([#@[\]]|--%)/.test(plain[0]))) return command.slice(i);
    // Inside a word, a quote only after `=` (`--format="%h %s"`): `."a"` is two words.
    if (quoted && open && !parts.at(-1)!.at(-1)!.endsWith('=')) return command.slice(i);
    add(quoted ? (quoted[1] ?? quoted[2] ?? '') : plain![0]);
    i += (quoted ?? plain)![0].length;
  }
  return parts.filter((p) => p.length);
}

function powerShellReads([name, ...args]: readonly string[]): boolean {
  const cmdlet = name!.toLowerCase();
  if (POWERSHELL_READS.has(cmdlet)) return !args.some((a) => POWERSHELL_SETS.test(a) || (cmdlet === 'sort' && /^-o|^--output/.test(a)));
  // Windows PowerShell passes a quote, or a backslash before the closing quote, on as it is: the program can then see other words.
  return !args.some((a) => a === '' || /"|\s[^]*\\$/.test(a)) && programReads([name!, ...args]);
}

/** A piece of a command, short enough for a refusal. */
const shown = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return `"${line.length > 80 ? `${line.slice(0, 80)}…` : line}"`;
};
const notARead = (part: string): string => `Beluga can't tell that ${shown(part)} only reads`;

function whyNotPowerShell(command: string): string | undefined {
  if (POWERSHELL_LOOKALIKE.test(command)) return 'it has a typographic quote or dash, which PowerShell takes as a plain one';
  const parts = powerShellParts(command);
  if (typeof parts === 'string') return `Beluga can't check a PowerShell command from ${shown(parts)} on`;
  if (!parts.length) return 'it is empty';
  const part = parts.find((p) => !powerShellReads(p));
  return part && notARead(part.join(' '));
}

/**
 * Why `command` may change something (files, git, processes), in words for the agent that ran it;
 * undefined when it only looks. `also`: other simple commands to take (Bash only).
 */
export function whyNotReadOnly(command: string, shell: 'Bash' | 'PowerShell' = 'Bash', also: (segment: string) => boolean = () => false): string | undefined {
  if (shell === 'PowerShell') return whyNotPowerShell(command);
  const text = command.trim();
  if (!text) return 'it is empty';
  // Command and process substitution run commands we can't see; here-docs and redirects write.
  const hidden = /\$\(|`|<\(|>\(|<</.exec(text);
  if (hidden) return `Beluga can't check what runs inside ${shown(text.slice(hidden.index))}`;
  const plain = text.replace(HARMLESS_REDIRECT, '');
  if (plain.includes('>')) return `${shown(plain.slice(plain.indexOf('>')))} can write to a file`;
  const parts = segments(plain);
  if (!parts?.length) return "Beluga can't tell where its quoted text ends";
  const part = parts.find((p) => !simpleReads(p) && !also(p));
  if (part && /^(for|while|until|if|case|select)\b/.test(part)) return `Beluga can't check a loop or a condition (${shown(part)}): run its commands one by one`;
  return part && notARead(part);
}

/** True when running `command` in Bash can't change anything (see whyNotReadOnly). */
export const isReadOnlyCommand = (command: string, also?: (segment: string) => boolean): boolean => whyNotReadOnly(command, 'Bash', also) === undefined;
