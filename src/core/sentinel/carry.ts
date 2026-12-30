import { createHash } from 'node:crypto';
import { type Stats, existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { isSecretPath } from '../shares.js';
import { CARRY_FILE_MAX, CARRY_MAX, CARRY_MOST, type Carries, CarriesSchema, type CarryFile, type CarryLeft, type CarrySwap, type CarryView, goesByItself, swapText } from './carry-model.js';
import { cleanFile, personalInFile } from './clone.js';
import type { Step } from './model.js';
import { codeNeeds } from './whale-def.js';
import { WORK_DIR } from './whale-file-model.js';

/**
 * Finds the files a whale needs and that lie on its giver's computer, so they go along when it is shared
 * (docs/sentinel-bots.md, Its files go along): the ones its steps name, what those scripts import or name
 * themselves, and the scripts beside them in a folder made for them. Nothing else of a big folder is
 * looked through. A secret, a file with a key in it and a link never go: the giver is told by name.
 */

const CODE = /\.(?:py|js|mjs|cjs|ts|mts|cts|jsx|tsx|sh|bash|zsh|rb|pl|php|lua|r|jq|awk|swift|go|ps1|bat|cmd)$/i;
const SHELL = /\.(?:sh|bash|zsh)$/i;
const NODE = /\.(?:js|mjs|cjs|ts|mts|cts|jsx|tsx)$/i;
/** Files that name others: code, and pages with their pictures and styles. */
const NAMES_OTHERS = /\.(?:html?|css|svg)$/i;
/** Read for names up to this. */
const READ_MAX = 1024 * 1024;
/** A folder with more in it isn't one made for these scripts. */
const BESIDE_MOST = 80;
/** Folders tools fill for themselves. */
const TOOLS_OWN = new Set(['node_modules', '__pycache__', 'venv', 'env', 'site-packages']);
const AFTER_RUN_MS = 2_000;

export interface CarryInput {
  readonly steps: readonly Step[];
  readonly home: string;
  /** The whale's own folder here, when it has one. */
  readonly folder?: string | undefined;
  readonly runs: ReadonlyArray<{ readonly startedAt: number; readonly endedAt?: number | undefined; readonly state: string }>;
  /** Whether a text has a key or the value of a secret variable in it. */
  readonly keyed: (text: string) => boolean;
  /** What the giver is called, to find in a file (clone.ts). */
  readonly names?: readonly string[];
  /** Where its folders went when it was shared: they stay there. */
  readonly places?: readonly CarryPlace[];
}
/** A folder here, and what it is in the whale's folder there. */
export interface CarryPlace {
  readonly dir: string;
  readonly to: string;
}

type Lang = CarrySwap['lang'];
interface Ref {
  readonly step?: string;
  readonly prompt?: boolean;
  readonly abs: string;
  readonly from: string;
  readonly lang: Lang;
  /** What stands there once the file is at `name` in the whale's folder. */
  readonly to: (name: string) => string;
}
interface Found {
  readonly abs: string;
  readonly stat: Stats;
  /** The folder of the file a step names that led here: both move together. */
  readonly seed: string;
  needed: boolean;
}
const within = (dir: string, at: string): boolean => at === dir || at.startsWith(dir + path.sep);
const realOf = (at: string): string | undefined => {
  try {
    return realpathSync.native(at);
  } catch {
    return undefined;
  }
};
const statOf = (at: string): Stats | undefined => {
  try {
    return lstatSync(at);
  } catch {
    return undefined;
  }
};
const slashed = (p: string): string => p.split(path.sep).join('/');
/** As text, or undefined: bytes of another kind. */
export function textOf(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

const HOME_WORD = String.raw`(?:\$HOME|\$\{HOME\}|~)`;
const inHome = (home: string, text: string): string => text.replace(new RegExp(`^${HOME_WORD}(?=[\\\\/]|$)`), () => home);

/** The paths in a text or a shell script, each as it stands there. One in quotes may have spaces. */
function textRefs(text: string, home: string, folder: string | undefined): Ref[] {
  const start = new RegExp(String.raw`(?<![\w/.~$}-])(?:${HOME_WORD}|\$(?:WHALE|SENTINEL)_FILES|\$\{(?:WHALE|SENTINEL)_FILES\}|${home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})[\\/]`, 'g');
  return [...text.matchAll(start)].flatMap((m): Ref[] => {
    const own = /_FILES/.test(m[0]);
    if (own && !folder) return [];
    const at = m.index;
    const absOf = (raw: string): string => path.normalize(own ? raw.replace(/^\$\{?\w+\}?/, () => folder!) : inHome(home, raw));
    const quote = text[at - 1];
    const whole = quote === '"' || quote === "'" ? text.slice(at, text.indexOf(quote, at)) : '';
    const token = /^(?:\\ |[^\s"'`;|&<>()*?,\\]|\\(?=\/))+/.exec(text.slice(at + m[0].length))?.[0].split(/[${}:]/)[0]!.replace(/[.\]/]+$/, '') ?? '';
    const plain = `${m[0]}${token}`;
    const raw = whole && !/[\n$*?]/.test(whole.slice(m[0].length)) && existsSync(absOf(whole)) ? whole : plain;
    const abs = absOf(raw.replace(/\\ /g, ' ')).replace(/[\\/]$/, '');
    // In single quotes a shell fills nothing in: there the quotes change too.
    const single = quote === "'" && text[at + raw.length] === "'";
    return [{ abs, lang: 'text', from: single ? `'${raw}'` : raw, to: (name) => (single ? `"$WHALE_FILES/${name}"` : `$WHALE_FILES/${name.replace(/ /g, raw === whole ? ' ' : '\\ ')}`) }];
  });
}

/** The same in Python or JavaScript: a whole string that is a path. Another string isn't touched. */
function literalRefs(text: string, home: string, lang: 'python' | 'node'): Ref[] {
  return [...text.matchAll(/(?<![\w"'`])(["'`])((?:~|\$HOME|\/|[A-Za-z]:\\)[^"'`\n]{1,300})\1(?!["'`])/g)].flatMap((m): Ref[] => {
    const abs = path.normalize(inHome(home, m[2]!)).replace(/[\\/]$/, '');
    if (!within(home, abs) || abs === home) return [];
    return [{ abs, lang, from: m[0], to: (name) => (lang === 'python' ? `__import__("os").path.expandvars(${JSON.stringify(`$WHALE_FILES/${name}`)})` : `(process.env.WHALE_FILES + ${JSON.stringify(`/${name}`)})`) }];
  });
}

const langOf = (file: string, text: string): Lang | undefined => (/\.py$/i.test(file) || /^#!.*python/.test(text) ? 'python' : NODE.test(file) || /^#!.*\bnode\b/.test(text) ? 'node' : SHELL.test(file) || /^#!.*sh\b/.test(text) ? 'text' : undefined);
const refsOf = (text: string, lang: Lang | undefined, home: string, folder: string | undefined): Ref[] => (lang === 'text' ? textRefs(text, home, folder) : lang ? literalRefs(text, home, lang) : []);

/** The names of other files in one, as they stand beside it. */
function namesIn(file: string, text: string): string[] {
  const quoted = [...text.matchAll(/(["'`])([^"'`\n]{1,200})\1/g)].map((m) => m[2]!);
  // Whole words first, so a long run without a space (a picture written in the code) is looked at once.
  const bare = [...text.matchAll(/[\w@./-]+/g)].map((m) => m[0]).filter((w) => w.length <= 300).map((w) => w.replace(/\.+$/, '').replace(/^\//, '')).filter((w) => /\.\w{1,8}$/.test(w));
  const python = /\.py$/i.test(file) ? [...text.matchAll(/^[ \t]*(?:from[ \t]+([.\w]+)[ \t]+import[ \t]+([\w, \t]+|\()|import[ \t]+([\w., \t]+))/gm)].flatMap((m) => {
    const as = (mod: string): string => mod.replace(/^\.+/, (d) => (d.length > 1 ? '../'.repeat(d.length - 1) : '')).replace(/(\w)\.(?=\w)/g, '$1/');
    const mods = m[3] ? m[3].split(',').map((x) => as(x.trim().split(/\s/)[0]!)) : [as(m[1]!), ...m[2]!.split(',').map((x) => `${as(m[1]!)}/${x.trim().split(/\s/)[0]!}`.replace(/^\/|\/\//g, ''))];
    return mods.filter((x) => /\w$/.test(x)).flatMap((x) => [`${x}.py`, `${x}/__init__.py`, `${x.split('/')[0]!}/__init__.py`]);
  }) : [];
  const node = NODE.test(file) ? quoted.filter((q) => q.startsWith('.')).flatMap((q) => ['.js', '.mjs', '.cjs', '.ts', '.json', '/index.js', '/index.ts'].map((e) => q.replace(/\.js$/, e === '.ts' ? '' : '.js') + e)) : [];
  return [...new Set([...quoted, ...bare, ...python, ...node])].filter((n) => n && !/^[~/\\]|^[A-Za-z]:|^\.{1,2}\/?$|[*?<>|$\n]|:\/\//.test(n));
}

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('base64url');

export interface Packed {
  readonly carries: Carries;
  /** By the mark of its content. */
  readonly bytes: ReadonlyMap<string, Uint8Array>;
}

/** What was found, with where each file is here. */
export class Carry implements CarryView {
  readonly files: readonly CarryFile[];
  readonly left: readonly CarryLeft[];
  readonly swaps: readonly CarrySwap[];
  /** When each was last written: a change of one is seen without reading it again. */
  readonly marks: ReadonlyMap<string, number>;
  readonly places: readonly CarryPlace[];
  /** Folders a step goes to before it runs something in them. */
  private readonly cd = new Set<string>();
  private readonly at = new Map<string, Found>();
  private readonly found = new Map<string, Found>();
  private readonly not = new Map<string, string>();
  private readonly queue: Found[] = [];
  private readonly home: string;
  private readonly folder: string | undefined;

  constructor(private readonly input: CarryInput) {
    this.home = realOf(input.home) ?? path.resolve(input.home);
    this.folder = input.folder && realOf(input.folder);
    const refs = input.steps.flatMap((st) => this.stepRefs(st));
    for (const r of refs) this.named(r);
    this.follow();
    this.beside(refs);
    this.places = this.placed();
    const listed = [...this.found.values()].flatMap((f) => this.listed(f)).sort((a, b) => Number(b.goes) - Number(a.goes) || a.name.localeCompare(b.name));
    this.files = this.fitting(listed);
    this.left = [...this.not].map(([abs, why]) => {
      const name = this.nameOf(abs);
      return { from: this.shown(abs), why, ...(name && CarriesSchema.shape.without.safeParse([name]).success ? { name } : {}) };
    });
    this.swaps = this.swapsOf(refs);
    this.marks = new Map([...this.at].map(([name, f]) => [name, f.stat.mtimeMs]));
  }

  // ---------------------------------------------------------------- what is found

  private stepRefs(st: Step): Ref[] {
    const texts: Array<readonly [string, Lang | undefined]> =
      st.kind === 'script' ? [[st.command, 'text'], [st.code ?? '', st.language === 'python' ? 'python' : st.language === 'node' ? 'node' : st.language === 'ruby' || st.language === 'perl' ? undefined : 'text']]
      : st.kind === 'claude' ? [[st.prompt, 'text']]
      : st.kind === 'measure' && st.source ? ('command' in st.source ? [[st.source.command, 'text']] : [])
      : [];
    const given = path.resolve(this.input.home);
    const all = texts.flatMap(([text, lang]) => refsOf(text, lang, given, this.folder)).map((r) => (within(given, r.abs) && given !== this.home ? { ...r, abs: this.home + r.abs.slice(given.length) } : r));
    // A source's path is no shell's: all of it is the path.
    const file = st.kind === 'measure' && st.source && 'path' in st.source ? st.source.path : undefined;
    const source = file && /^(?:~|\$HOME|\/)/.test(file) ? [{ abs: path.normalize(inHome(this.home, file)), lang: 'text' as const, from: file, to: (name: string) => `$WHALE_FILES/${name}` }] : [];
    // A command that starts in the home folder may name a script from there.
    const near = st.kind === 'script' && st.cwd === 'home' && !/(?:^|[;&|(\s])cd\s+[^\s~]|(?:^|[;&|(\s])cd\s+~\//.test(st.command) ? [...st.command.matchAll(/(?<![\w/.~$}"'-])[\w-][\w.-]*(?:\/[\w.-]+)*\.\w{1,8}(?![\w/])/g)].map((m) => m[0]).filter((n) => CODE.test(n) && statOf(path.join(this.home, n))?.isFile()) : [];
    return [...all, ...source, ...near.map((n): Ref => ({ abs: path.join(this.home, n), lang: 'text', from: n, to: (name) => `"$WHALE_FILES/${name}"` }))].map((r): Ref => ({ ...r, step: st.id, prompt: st.kind === 'claude' }));
  }

  /** A step names it. */
  private named(r: Ref): void {
    const stat = statOf(r.abs);
    if (!stat) {
      // One of a script that isn't here: an output of it, or lost. Only a script is surely lost.
      if (CODE.test(r.abs)) this.not.set(r.abs, 'isn’t there any more');
      return;
    }
    if (stat.isDirectory()) return this.folderNamed(r, r.abs);
    this.take(r.abs, path.dirname(r.abs), true);
  }

  /** A step works in a folder: all of one that was made for it, nothing of a big one. */
  private folderNamed(r: Ref, dir: string): void {
    const st = this.input.steps.find((x) => x.id === r.step);
    if (r.prompt || st?.kind !== 'script') return;
    // What the command names in it goes, however big it is.
    const words = namesIn('', st.command).map((n) => path.resolve(dir, n)).filter((f) => statOf(f)?.isFile() && within(dir, f));
    const own = this.isOwn(dir);
    if (!own && this.inProject(dir)) {
      for (const f of words) if (CODE.test(f)) this.not.set(f, 'is in a project’s folder. Let the step work in that project instead');
      return;
    }
    if (words.length) this.cd.add(dir);
    for (const f of words) this.take(f, dir, true);
    if (!own && this.madeFor(dir)) for (const f of this.under(dir) ?? []) if (CODE.test(f)) this.take(f, dir, true);
  }

  private take(abs: string, seed: string, needed: boolean): void {
    const had = this.found.get(abs);
    if (had) return void (had.needed ||= needed);
    if (this.not.has(abs)) return;
    const own = this.folder !== undefined && within(this.folder, abs);
    if (!own && !within(this.home, abs)) return;
    const refuse = (why: string): void => void (needed && this.not.set(abs, why));
    const stat = statOf(abs);
    const real = realOf(abs);
    if (!stat || !real) return;
    if (stat.isSymbolicLink() || real !== abs) return refuse('is a link to another place');
    if (!stat.isFile()) return;
    // The whale's own folder is one of Beluga's private ones: there the name inside it says whether it is a secret.
    if (own ? isSecretPath(slashed(path.relative(this.folder!, abs)), abs) : isSecretPath(abs, real)) return refuse('keeps secrets, so it never goes');
    if (stat.size > CARRY_FILE_MAX) return refuse('is too big');
    const f: Found = { abs, stat, seed, needed };
    this.found.set(abs, f);
    this.queue.push(f);
  }

  /** What each script imports or names, until there is nothing new. */
  private follow(): void {
    for (let f = this.queue.shift(); f && this.found.size <= CARRY_MOST; f = this.queue.shift()) {
      const text = f.stat.size <= READ_MAX && (CODE.test(f.abs) || NAMES_OTHERS.test(f.abs) || !path.extname(f.abs)) ? this.text(f.abs) : undefined;
      if (text === undefined || !f.needed) continue;
      const dir = path.dirname(f.abs);
      for (const n of namesIn(f.abs, text)) {
        const at = path.resolve(dir, n);
        const stat = at === f.abs ? undefined : statOf(at);
        if (stat?.isFile() || stat?.isSymbolicLink()) this.take(at, f.seed, true);
        else if (stat?.isDirectory() && this.madeFor(at)) for (const x of this.under(at) ?? []) this.take(x, f.seed, true);
      }
      for (const r of refsOf(text, langOf(f.abs, text), this.home, this.folder)) if (statOf(r.abs)?.isFile()) this.take(r.abs, path.dirname(r.abs), true);
    }
  }

  /** The other files of a folder made for these scripts, and of the whale's own `work/`: shown, and the scripts among them go. */
  private beside(refs: readonly Ref[]): void {
    const dirs = [...new Set(refs.filter((r) => this.found.has(r.abs)).map((r) => path.dirname(r.abs)))].filter((d) => !(this.folder && within(this.folder, d)) && this.madeFor(d));
    for (const d of [...dirs, ...(this.folder ? [path.join(this.folder, WORK_DIR)] : [])]) {
      for (const f of this.under(d) ?? []) this.take(f, d, false);
      const secret = this.names(d).find((n) => /^\.env(?:\.|$)/.test(n) && isSecretPath(n, path.join(d, n)));
      if (secret) this.not.set(path.join(d, secret), 'keeps secrets, so it never goes');
    }
    this.queue.length = 0;
  }

  /** A folder of its own below the home folder, in no project: `~/Desktop` isn't one, `~/scripts/week` is. */
  private madeFor(dir: string): boolean {
    if (this.folder && within(this.folder, dir)) return true;
    const parts = path.relative(this.home, dir).split(path.sep);
    if (parts[0] === '..' || parts.length < 2 || parts[0] === 'Library') return false;
    return !this.inProject(dir);
  }

  private inProject(dir: string): boolean {
    const parts = path.relative(this.home, dir).split(path.sep);
    return parts.some((_, i) => existsSync(path.join(this.home, ...parts.slice(0, i + 1), '.git')));
  }

  private names(dir: string): string[] {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  }

  /** The files below a folder; undefined: too many for one that was made for this. */
  private under(dir: string): string[] | undefined {
    const out: string[] = [];
    const walk = (d: string, depth: number): boolean => this.names(d).every((n) => {
      const at = path.join(d, n);
      const stat = n.startsWith('.') || TOOLS_OWN.has(n) || /\.pyc$/.test(n) ? undefined : statOf(at);
      if (stat?.isDirectory()) return depth >= 5 || walk(at, depth + 1);
      return !stat?.isFile() || out.push(at) <= BESIDE_MOST;
    });
    return walk(dir, 0) ? out : undefined;
  }

  private text(abs: string): string | undefined {
    try {
      return textOf(readFileSync(abs));
    } catch {
      return undefined;
    }
  }

  // ---------------------------------------------------------------- where each goes

  /** One folder in `work/` for all that belongs together, so what a file names beside it is found there too. */
  private placed(): CarryPlace[] {
    const common = (a: string, b: string): string => (within(a, b) ? a : common(path.dirname(a), b));
    const roots = new Map<string, string>();
    for (const f of this.found.values()) if (!this.isOwn(f.abs)) roots.set(f.seed, common(roots.get(f.seed) ?? f.seed, path.dirname(f.abs)));
    const known = this.input.places ?? [];
    const dirs = [...new Set([...roots.values(), ...known.map((p) => p.dir)])].filter((d, _i, all) => !all.some((x) => x !== d && within(x, d)));
    const used = new Set(known.map((p) => p.to.slice(WORK_DIR.length + 1).toLowerCase()));
    for (const n of this.folder ? this.names(path.join(this.folder, WORK_DIR)).map((n) => n.toLowerCase()) : []) used.add(n);
    return dirs.map((dir) => {
      const had = known.find((p) => p.dir === dir);
      if (had) return had;
      const base = (dir === this.home ? 'files' : path.basename(dir)).replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[.-]+/, '').slice(0, 60) || 'files';
      let name = base;
      for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base}-${i}`;
      used.add(name.toLowerCase());
      return { dir, to: `${WORK_DIR}/${name}` };
    });
  }

  private isOwn = (abs: string): boolean => this.folder !== undefined && within(this.folder, abs);

  private nameOf(abs: string): string | undefined {
    if (this.isOwn(abs)) return slashed(path.relative(this.folder!, abs));
    const place = this.places.find((p) => within(p.dir, abs));
    return place && [place.to, slashed(path.relative(place.dir, abs))].filter(Boolean).join('/');
  }

  private shown = (abs: string): string => (this.isOwn(abs) ? slashed(path.relative(this.folder!, abs)) : `~/${slashed(path.relative(this.home, abs))}`);

  private listed(f: Found): CarryFile[] {
    const name = this.nameOf(f.abs)!;
    const refuse = (why: string): CarryFile[] => ((f.needed || CODE.test(f.abs)) && this.not.set(f.abs, why), []);
    if (!CarriesSchema.shape.without.safeParse([name]).success) return refuse('is hidden, or lies too deep');
    let bytes: Buffer;
    try {
      bytes = readFileSync(f.abs);
    } catch {
      return refuse('can’t be read');
    }
    const text = textOf(bytes);
    if (this.input.keyed(text ?? bytes.toString('latin1'))) return refuse('has a key written in it. Put the key in a variable of the whale');
    const personal = text === undefined ? [] : personalInFile(text, this.input.names ?? []);
    const wrote = this.wroteIt(f);
    const goes = CODE.test(f.abs) || (f.needed && !wrote);
    this.at.set(name, f);
    const why = goes ? undefined : wrote ? 'A run wrote it, so it may hold your data. Add it only if the first run needs it' : 'No step or script names it';
    return [{ name, from: this.shown(f.abs), size: bytes.length, goes, needed: f.needed, ...(why ? { why } : {}), ...(personal.length ? { personal } : {}) }];
  }

  /** The last good run wrote it, or an older one something nobody names: what it found, not what it needs. */
  private wroteIt(f: Found): boolean {
    const at = f.stat.mtimeMs;
    const during = this.input.runs.filter((r) => at >= r.startedAt - AFTER_RUN_MS && at <= (r.endedAt ?? Infinity) + AFTER_RUN_MS);
    if (!during.length) return false;
    const last = this.input.runs.filter((r) => r.state === 'done').at(-1);
    return !f.needed || !last || !(at < last.startedAt - AFTER_RUN_MS);
  }

  /** What is needed first, while there is room. */
  private fitting(all: readonly CarryFile[]): CarryFile[] {
    let room = CARRY_MAX;
    let n = 0;
    return [...all].sort((a, b) => Number(b.needed) - Number(a.needed)).filter((f) => {
      if (n < CARRY_MOST && f.size <= room) return (room -= f.size, n++, true);
      if (f.goes) this.not.set(this.at.get(f.name)!.abs, 'doesn’t fit: the files of a shared whale may be 6 MB together');
      return false;
    });
  }

  /** The name of a path in the whale's folder there, for a file that goes or a folder that was made for these. */
  private to(abs: string): string | undefined {
    if (this.isOwn(abs) || this.not.has(abs)) return undefined;
    const place = this.places.find((p) => within(p.dir, abs));
    return place && (this.found.has(abs) || this.cd.has(abs) || this.madeFor(place.dir)) ? this.nameOf(abs) : undefined;
  }

  private swapsOf(refs: readonly Ref[]): CarrySwap[] {
    const all = refs.flatMap((r): CarrySwap[] => {
      const name = this.to(r.abs);
      return name ? [{ step: r.step ?? '', lang: r.lang, from: r.from, to: r.to(name), under: this.places.find((p) => within(p.dir, r.abs))!.to }] : [];
    });
    return [...new Map(all.map((s) => [`${s.step} ${s.lang} ${s.from}`, s])).values()];
  }

  // ---------------------------------------------------------------- as it goes

  /** The files with these names, as they go. `clean`: without the giver's private details but the ones in `keep`. */
  pack(names: readonly string[] = goesByItself(this), clean?: { readonly keep: readonly string[] }): Packed {
    const go = this.files.filter((f) => names.includes(f.name));
    const bytes = new Map<string, Uint8Array>();
    const code: Array<{ readonly name: string; readonly text: string }> = [];
    const files = go.map((f) => {
      const { abs, stat } = this.at.get(f.name)!;
      const raw = readFileSync(abs);
      const text = textOf(raw);
      let as: Uint8Array = raw;
      if (text !== undefined) {
        const lang = langOf(f.name, text);
        const moved = swapText(text, refsOf(text, lang, this.home, this.folder).flatMap((r) => { const to = this.to(r.abs); return to && go.some((g) => g.name === to || g.name.startsWith(`${to}/`)) ? [{ from: r.from, to: r.to(to) }] : []; }));
        const said = clean ? cleanFile(moved, (f.personal ?? []).filter((p) => !clean.keep.includes(p.text))) : moved;
        if (this.input.keyed(said)) throw new Error(`${f.from} has a key written in it now. Put the key in a variable of the whale, then share it`);
        if (said !== text) as = Buffer.from(said);
        if (CODE.test(f.name) || lang) code.push({ name: f.name, text: said });
      }
      const mark = sha(as);
      bytes.set(mark, as);
      return { name: f.name, size: as.length, sha: mark, ...(stat.mode & 0o100 ? { exec: true as const } : {}) };
    });
    const without = [...this.files.filter((f) => f.needed && f.goes && !names.includes(f.name)).map((f) => f.name), ...this.left.flatMap((l) => (l.name ? [l.name] : []))].slice(0, CARRY_MOST);
    return { carries: CarriesSchema.parse({ files, without, ...codeNeeds(code) }), bytes };
  }
}
