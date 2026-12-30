import { z } from 'zod';
import type { Step } from './model.js';

/**
 * The files that go along with a shared whale (docs/sentinel-bots.md, Its files go along): what the
 * screens show of them, what a definition says of them, and how a step finds them in the whale's own
 * folder on the other computer. Browser-safe and pure; carry.ts looks at the disk.
 */

/** One file at most, and all of a whale's together. */
export const CARRY_FILE_MAX = 3 * 1024 * 1024;
export const CARRY_MAX = 6 * 1024 * 1024;
export const CARRY_MOST = 120;

/** A name in a whale's folder: plain parts, nothing hidden, no way out of it. */
const Name = z.string().min(1).max(300).refine((n) => n.split('/').length <= 6 && n.split('/').every((p) => p !== '' && !p.startsWith('.') && !/[\\\0:]/.test(p)), 'Not a file name');
const VarName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);

const CarriedFileSchema = z.object({ name: Name, size: z.number().int().min(0).max(CARRY_FILE_MAX), sha: z.string().regex(/^[\w-]{43}$/), /** Run by its own name. */ exec: z.literal(true).optional() });
/** What goes along: which files, each with the mark (SHA-256) of its content, so a yes is to that content. */
export const CarriesSchema = z.object({
  files: z.array(CarriedFileSchema).max(CARRY_MOST).refine((all) => new Set(all.map((f) => f.name.toLowerCase())).size === all.length, 'Two files with one name').refine((all) => all.reduce((n, f) => n + f.size, 0) <= CARRY_MAX, 'Too big'),
  /** Files it needs that don't come, by name in its folder. */
  without: z.array(Name).max(CARRY_MOST),
  /** What the scripts among them need, as whale-def.ts whaleNeeds says it of the steps. */
  variables: z.array(VarName).max(100),
  either: z.array(z.array(VarName).max(10)).max(30),
  programs: z.array(z.string().max(40)).max(40),
});
export type Carries = Readonly<z.infer<typeof CarriesSchema>>;
export type CarriedFile = Readonly<z.infer<typeof CarriedFileSchema>>;

/** A text in a step, and what stands there on the other computer. `under`: only when a file in that folder goes. */
export interface CarrySwap {
  /** The step it stands in, by id: the same words in another one mean something else. */
  readonly step: string;
  /** Where it counts: any text and shell code, or the code of that language. */
  readonly lang: 'text' | 'python' | 'node';
  readonly from: string;
  readonly to: string;
  readonly under: string;
}

export interface CarryFile {
  /** Its name in the whale's folder there. */
  readonly name: string;
  /** Where it is here, for a person ("~/scripts/week/collect.py"). */
  readonly from: string;
  readonly size: number;
  /** It goes unless the giver says no; else only when they say so. */
  readonly goes: boolean;
  /** A step or a script names it: without it the whale may not run. */
  readonly needed: boolean;
  readonly why?: string;
  /** Private details in it that a clone goes without, found by the names given (clone.ts). */
  readonly personal?: ReadonlyArray<{ readonly text: string; readonly becomes: string; readonly kind: 'email' | 'name' | 'home' | 'number' }>;
}

/** One that can't go, and why, in a sentence without its subject ("has a key written in it"). */
export interface CarryLeft {
  readonly from: string;
  readonly why: string;
  /** Its name in the whale's folder, when the whale would look for it there. */
  readonly name?: string;
}

export interface CarryView {
  readonly files: readonly CarryFile[];
  readonly left: readonly CarryLeft[];
  readonly swaps: readonly CarrySwap[];
}
export const NOTHING_CARRIED: CarryView = { files: [], left: [], swaps: [] };

export const goesByItself = (v: Pick<CarryView, 'files'>): string[] => v.files.filter((f) => f.goes).map((f) => f.name);

const isUnder = (under: string, name: string): boolean => name === under || name.startsWith(`${under}/`);
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The swaps that count when these files go. */
export const swapsFor = (swaps: readonly CarrySwap[], names: readonly string[]): CarrySwap[] => swaps.filter((s) => names.some((n) => isUnder(s.under, n)));

/** All at once and the longest first, so what one put there is never taken for another. */
export function swapText(text: string, pairs: ReadonlyArray<{ readonly from: string; readonly to: string }>): string {
  if (!pairs.length) return text;
  const to = new Map(pairs.map((p) => [p.from, p.to]));
  const one = (from: string): string => `${/^\w/.test(from) ? '(?<![\\w/.~}-])' : ''}${escaped(from)}${/[\w-]$/.test(from) ? '(?![\\w-]|\\.\\w)' : ''}`;
  return text.replace(new RegExp([...to.keys()].sort((a, b) => b.length - a.length).map(one).join('|'), 'g'), (m) => to.get(m)!);
}

const LANG: Readonly<Record<string, CarrySwap['lang']>> = { python: 'python', node: 'node' };

function eachText(value: unknown, edit: (text: string) => string, key = ''): unknown {
  if (typeof value === 'string') return key === 'id' || key === 'name' || key === 'kind' ? value : edit(value);
  if (Array.isArray(value)) return value.map((v) => eachText(v, edit));
  return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, eachText(v, edit, k)])) : value;
}

function withPairs<S extends Step>(st: S, swaps: readonly CarrySwap[], back: boolean): S {
  const pairs = (lang: CarrySwap['lang']) => swaps.filter((s) => s.lang === lang).map((s) => (back ? { from: s.to, to: s.from } : s));
  const { code, ...rest } = st as S & { readonly code?: string };
  const edited = eachText(rest, (t) => swapText(t, pairs('text'))) as S;
  return code === undefined ? edited : { ...edited, code: swapText(code, pairs(LANG[(st as { readonly language?: string }).language ?? 'sh'] ?? 'text')) };
}

/** Steps that find their files in the whale's own folder. */
const inStep = (swaps: readonly CarrySwap[], st: Step): CarrySwap[] => swaps.filter((s) => s.step === st.id);
export const swapped = (steps: readonly Step[], swaps: readonly CarrySwap[]): Step[] => steps.map((st) => { const own = inStep(swaps, st); return own.length ? withPairs(st, own, false) : st; });
/** And back, for the computer where the files are at their old place. */
export const unswapped = (steps: readonly Step[], swaps: readonly CarrySwap[]): Step[] => steps.map((st) => {
  const own = inStep(swaps, st);
  // A step the friend added: any whole path counts, a bare name doesn't.
  const use = own.length ? own : swaps.filter((s) => !/^\w/.test(s.from));
  return use.length ? withPairs(st, use, true) : st;
});
