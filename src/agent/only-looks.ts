/**
 * The commands a friend's request shown as "Read only" may run. Stricter than read-only.ts, which
 * judges your own agent's commands: here someone may be trying to get past it. So it is a short list:
 * each program with the flags it may have, and nothing the shell could turn into something else (no
 * backslash, variable, substitution, glob, brace, redirect to a file, or quotes inside a word).
 * Anything not listed counts as a change. Browser-safe: no Node imports.
 */

type Rule = { readonly flags?: RegExp; readonly plain?: RegExp | false };

const ANY = /^[^-]/;
const SHORT = /^-[A-Za-z0-9]+$/;
const NONE = /^$/;

const PROGRAMS: Readonly<Record<string, Rule>> = {
  ls: { flags: SHORT },
  cat: { flags: /^-[benstuv]+$/ },
  head: { flags: /^-[ncq0-9]+$/ },
  tail: { flags: /^-[ncqr0-9]+$/ },
  wc: { flags: /^-[clmw]+$/ },
  pwd: { flags: /^-[LP]$/, plain: false },
  echo: { flags: /^-n$/ },
  file: { flags: /^-[bIi]+$/ },
  stat: { flags: /^-[xLs]+$/ },
  du: { flags: /^-[ahskmcd0-9]+$/ },
  df: { flags: /^-[ahkmH]+$/ },
  which: { flags: /^-a$/ },
  grep: { flags: /^-[EFinrlcvwxHhosqABCm0-9]+$/ },
  cut: { flags: /^-[bcdfs0-9,:-]+$/ },
  sort: { flags: /^-[nrufbkh0-9,]+$/ },
  uniq: { flags: /^-[cdui]+$/, plain: false },
  diff: { flags: /^-[urqbwiN0-9]+$/ },
  basename: {},
  dirname: {},
  realpath: {},
  find: { flags: /^-(name|iname|type|maxdepth|mindepth|size|mtime|mmin|path|print|empty)$/ },
  uname: { flags: /^-[amnprsv]+$/, plain: false },
  uptime: { plain: false },
  whoami: { plain: false },
  id: { flags: /^-[unGg]+$/, plain: false },
  hostname: { plain: false },
  sw_vers: { flags: /^-(productName|productVersion|buildVersion)$/, plain: false },
  vm_stat: { plain: false },
  nproc: { plain: false },
  lscpu: { plain: false },
  // A date to set it to is a plain word: only a format may follow.
  date: { flags: /^-u$/, plain: /^\+/ },
  // Never -D (it writes a cache) and never ps with e (it prints other programs' variables).
  lsof: { flags: /^-(i[\w:.@,]*|sTCP:LISTEN|[Pnt]+)$/ },
  netstat: { flags: /^-[anlprtuv]+$/ },
  ps: { flags: /^-(ef|A)$/, plain: /^(ax|aux)$/ },
  sysctl: { flags: /^-[an]$/, plain: /^[\w.]+$/ },
  system_profiler: { plain: /^SP\w+DataType$/ },
};

const GIT: Readonly<Record<string, Rule>> = {
  '--version': { plain: false },
  status: { flags: /^(-s|-b|-sb|--short|--branch|--porcelain)$/ },
  log: { flags: /^(-\d+|-p|--oneline|--stat|--graph|--all|--decorate|--name-only|--name-status|--no-merges)$/ },
  show: { flags: /^(-s|--stat|--oneline|--name-only|--name-status)$/ },
  diff: { flags: /^(--stat|--cached|--staged|--name-only|--name-status)$/ },
  branch: { flags: /^(-a|-r|-v|-vv|--list|--show-current)$/, plain: false },
  remote: { flags: /^-v$/, plain: false },
  'ls-files': {},
  'rev-parse': { flags: /^(--short|--abbrev-ref|--show-toplevel)$/ },
};

/** Words, quoted words, and what joins commands. A quoted word has nothing in it that a shell reads. */
const TOKEN = /\s+|&&|\|\||\||;|2>&1(?=\s|$)|2>\/dev\/null(?=\s|$)|'[^'\n]*'|"[^"\\$`!\n]*"|[A-Za-z0-9_./~:@%+=,^-]+/y;
const JOINS = new Set(['&&', '||', '|', ';']);
const QUIET = new Set(['2>&1', '2>/dev/null']);

/** The simple commands of a line, as words; undefined for anything this can't read for certain. */
function commandsOf(line: string): string[][] | undefined {
  const out: string[][] = [[]];
  let touching = false;
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < line.length) {
    const token = TOKEN.exec(line)?.[0];
    if (token === undefined) return undefined;
    if (/^\s/.test(token)) {
      // A new line starts a new command.
      if (token.includes('\n')) out.push([]);
      touching = false;
    } else if (JOINS.has(token)) {
      out.push([]);
      touching = false;
    } else {
      // Two words with nothing between them are one to the shell: not read here.
      if (touching) return undefined;
      touching = true;
      if (!QUIET.has(token)) out.at(-1)!.push(/^['"]/.test(token) ? token.slice(1, -1) : token);
    }
  }
  return out.filter((c) => c.length > 0);
}

const keeps = (rule: Rule | undefined, args: readonly string[]): boolean =>
  rule !== undefined && args.every((a) => (a.startsWith('-') ? (rule.flags ?? NONE).test(a) : rule.plain !== false && (rule.plain ?? ANY).test(a)));

function looks([program = '', ...args]: readonly string[]): boolean {
  if (program === 'git') return Object.hasOwn(GIT, args[0] ?? '') && keeps(GIT[args[0]!], args.slice(1));
  if (['node', 'npm', 'python3'].includes(program)) return args.length === 1 && args[0] === '--version';
  return Object.hasOwn(PROGRAMS, program) && keeps(PROGRAMS[program], args);
}

/** Whether this command is certain to only look. */
export function onlyLooks(command: string): boolean {
  const commands = commandsOf(command.trim());
  return Boolean(commands?.length) && commands!.every(looks);
}
