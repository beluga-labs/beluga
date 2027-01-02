import { baselineOf, COMPARE_WORDS, type MetricLine, formatMetric, labelOf, metricName, pickPath, pointOf, readOutput } from './metrics.js';
import type { MetricUnit, RunSummary, Step, StepChecked, StepOnly } from './model.js';

/**
 * Only when something holds (docs/sentinel.md §1, "Only when"): a step's condition, worked out from
 * what the run kept and what the step before it found, so a whale that watches something asks its
 * agent only when there is something to ask about. Here: the condition as a sentence, whether it
 * holds (a number that could not be read is neither yes nor no), and telling the same problem once.
 * Browser-safe and pure.
 */

/** A problem that is still there is told again after this. */
export const TOLD_AGAIN_MS = 14 * 24 * 60 * 60_000;
/** Found things told one by one, at most; a longer list counts as one thing. */
const ITEMS_TOLD = 200;
/** What a step is handed of the things it is about, at most. */
const ITEMS_TEXT = 4_000;

interface Shown {
  readonly label: string;
  readonly unit: MetricUnit;
}

/** How a whale's steps call a number. */
function shownAs(metric: string, steps: readonly Step[]): Shown {
  const name = metricName(metric);
  const spec = steps.flatMap((st) => (st.kind === 'measure' ? st.metrics : [])).find((m) => metricName(m.name) === name);
  return { label: spec?.label?.trim() || labelOf(name), unit: spec?.unit ?? 'count' };
}

const small = (text: string): string => (/^[A-Z][a-z]/.test(text) ? text[0]!.toLowerCase() + text.slice(1) : text);
const capital = (text: string): string => (text ? text[0]!.toUpperCase() + text.slice(1) : text);

const IS_WORDS = { under: 'under', over: 'over', is: 'exactly', 'is-not': 'not' } as const;
const WAY_WORDS = { up: 'goes up', down: 'goes down', any: 'changes' } as const;
const WENT_WORDS = { up: 'up', down: 'down' } as const;

const byWords = (c: Extract<StepOnly, { when: 'change' }>, unit: MetricUnit): string => (c.percent ? `${formatMetric(c.by, 'plain')}%` : unit === 'percent' ? `${formatMetric(c.by, 'plain')} points` : formatMetric(c.by, unit));

/** "Only when new subscribers in 7 days is under 14". */
export function onlySentence(only: StepOnly, steps: readonly Step[] = []): string {
  if (only.when === 'found') return 'Only when the step before found something';
  const { label, unit } = shownAs(only.metric, steps);
  if (only.when === 'number') return `Only when ${small(label)} is ${IS_WORDS[only.is]} ${formatMetric(only.than, unit)}`;
  return `Only when ${small(label)} ${WAY_WORDS[only.way]} by more than ${byWords(only, unit)} ${COMPARE_WORDS[only.since]}`;
}

/** What happens while it goes on holding. */
export const againSentence = (only: StepOnly): string => (only.again === 'every-run' ? 'Every run while it holds' : 'Once, then again when it comes back or after 14 days');

/** What a condition names that no step before it keeps, in words (undefined: fine, or it can't be known before a run). */
export function onlyTrouble(steps: readonly Step[]): string | undefined {
  for (const [i, st] of steps.entries()) {
    if (!st.only) continue;
    if (!i) return `“${st.name}” is the first step, so there is nothing before it for its condition to look at: put the step that checks before it`;
    if (st.only.when === 'found') continue;
    const measures = steps.slice(0, i).flatMap((x) => (x.kind === 'measure' ? [x] : []));
    if (!measures.length) return `“${st.name}” runs only when a number holds, and no Keep the numbers step comes before it`;
    const wanted = metricName(st.only.metric);
    // One that names no numbers keeps whatever it finds.
    if (measures.some((m) => !m.metrics.length || m.metrics.some((x) => metricName(x.name) === wanted))) continue;
    return `“${st.name}” waits for the number ${wanted}, which no step before it keeps (they keep ${measures.flatMap((m) => m.metrics.map((x) => x.name)).join(', ')})`;
  }
  return undefined;
}

// ---------------------------------------------------------------- whether it holds

export type Checked =
  /** `keys`: what it is about, to tell each thing once. `items`: the things found, for the step. */
  | { readonly is: 'met'; readonly why: string; readonly keys: readonly string[]; readonly items?: ReadonlyArray<{ readonly key: string; readonly item: unknown }> }
  | { readonly is: 'not'; readonly why: string }
  /** It can't be said: never the same as "all is normal". */
  | { readonly is: 'unread'; readonly why: string };

export interface CheckInput {
  readonly steps: readonly Step[];
  readonly runId: string;
  /** Every line a number of this whale was kept as, oldest first. */
  readonly lines: (metric: string) => readonly MetricLine[];
  /** What the step before left (its data as JSON when it has some), and its name. */
  readonly before?: { readonly name: string; readonly text: string } | undefined;
}

/** A short name for a text (FNV-1a): enough to know a thing again. */
function short(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

const ID_FIELDS = ['id', 'key', 'number', 'url', 'uuid', 'name', 'title'] as const;
/** What a found thing is known by: its id, number, address or name; else all of it. */
function keyOf(item: unknown): string {
  if (item && typeof item === 'object' && !Array.isArray(item)) {
    const rec = item as Record<string, unknown>;
    const field = ID_FIELDS.find((f) => typeof rec[f] === 'number' || (typeof rec[f] === 'string' && rec[f]));
    if (field) return short(`${field}:${String(rec[field])}`);
  }
  return short(JSON.stringify(item) ?? '');
}

const nothingIn = (v: unknown): boolean => v === undefined || v === null || v === false || v === 0 || v === '' || (Array.isArray(v) ? !v.length : typeof v === 'object' && !Object.keys(v).length);

/** Whether a step's condition holds now. */
export function checkOnly(only: StepOnly, input: CheckInput): Checked {
  if (only.when === 'found') return foundOf(only, input.before);
  const { label, unit } = shownAs(only.metric, input.steps);
  const lines = input.lines(metricName(only.metric));
  // Only what this run read counts: a number from an earlier run says nothing about now.
  const at = lines.map((l) => l.runId).lastIndexOf(input.runId);
  if (at < 0) return { is: 'unread', why: `${label} couldn’t be read` };
  const now = pointOf(lines[at]!).value;
  const is = `${label} is ${formatMetric(now, unit)}`;
  // Another limit is another problem.
  const keys = [short(JSON.stringify([only.when, metricName(only.metric), ...(only.when === 'number' ? [only.is, only.than] : [only.way, only.by, only.percent, only.since])]))];
  if (only.when === 'number') {
    const limit = formatMetric(only.than, unit);
    const met = only.is === 'under' ? now < only.than : only.is === 'over' ? now > only.than : only.is === 'is' ? now === only.than : now !== only.than;
    if (only.is === 'under' || only.is === 'over') return met ? { is: 'met', why: `${is}, ${only.is} the limit of ${limit}`, keys } : { is: 'not', why: `${is}, not ${only.is} ${limit}` };
    return met ? { is: 'met', why: only.is === 'is' ? is : `${is}, not ${limit}`, keys } : { is: 'not', why: only.is === 'is' ? `${is}, not ${limit}` : is };
  }
  const base = baselineOf(lines.slice(0, at + 1).map(pointOf), only.since);
  if (!base) return { is: 'not', why: `${is}, with no earlier one to compare it with yet` };
  const change = now - base.value;
  const way = change < 0 ? 'down' : 'up';
  const size = Math.abs(change);
  // From nothing to something is more than any part of nothing.
  const moved = only.percent ? (base.value === 0 ? (size ? Infinity : 0) : (size / Math.abs(base.value)) * 100) : size;
  const moves = `${size ? `${WENT_WORDS[way]} from` : 'the same as'} ${formatMetric(base.value, unit)} (${COMPARE_WORDS[only.since]})`;
  const met = moved > only.by && (only.way === 'any' || only.way === way);
  return met ? { is: 'met', why: `${is}, ${moves}: more than the limit of ${byWords(only, unit)}`, keys } : { is: 'not', why: `${is}, ${moves}: within ${byWords(only, unit)}` };
}

function foundOf(only: Extract<StepOnly, { when: 'found' }>, before: CheckInput['before']): Checked {
  if (!before) return { is: 'unread', why: 'no step before it left anything to look at' };
  const data = readOutput(before.text);
  const v = pickPath(data, only.pick);
  if (only.pick?.trim() && v === undefined) return { is: 'unread', why: `“${before.name}” has no ${only.pick.trim()} in what it left` };
  if (nothingIn(v)) return { is: 'not', why: `“${before.name}” found nothing` };
  if (!Array.isArray(v)) return { is: 'met', why: `“${before.name}” found something`, keys: [short(typeof v === 'string' ? v : (JSON.stringify(v) ?? ''))] };
  const why = `“${before.name}” found ${v.length}`;
  if (v.length > ITEMS_TOLD) return { is: 'met', why, keys: [short(JSON.stringify(v))] };
  const items = v.map((item) => ({ key: keyOf(item), item: item as unknown }));
  return { is: 'met', why, keys: [...new Set(items.map((x) => x.key))], items };
}

// ---------------------------------------------------------------- telling it once

export type Told = NonNullable<StepChecked['told']>;

/** What was told about a step's condition as of its whale's last run that looked. */
export function toldBefore(runs: readonly RunSummary[], stepId: string, notThis: string): Told | undefined {
  const last = runs
    .flatMap((r) => (r.id === notThis ? [] : r.steps.filter((st) => st.id === stepId && st.checked).map((st) => ({ at: r.startedAt, checked: st.checked! }))))
    .reduce<{ readonly at: number; readonly checked: StepChecked } | undefined>((a, b) => (a && a.at > b.at ? a : b), undefined);
  return last?.checked.told;
}

/** One that holds: is there something in it you weren't told (`fresh`), and what of it you were. */
export function newIn(met: Extract<Checked, { is: 'met' }>, told: Told | undefined, now: number): { readonly fresh: readonly string[]; readonly still?: Told } {
  if (!told || now - told.at >= TOLD_AGAIN_MS) return { fresh: met.keys };
  // What is over is forgotten: it is told again when it comes back.
  const keys = told.keys.filter((k) => met.keys.includes(k));
  return { fresh: met.keys.filter((k) => !keys.includes(k)), ...(keys.length ? { still: { at: told.at, keys } } : {}) };
}

/** What the step is told: what holds, with the limit, and the things that are new in it. */
export function metWords(met: Extract<Checked, { is: 'met' }>, fresh: readonly string[]): { readonly why: string; readonly items?: string } {
  if (!met.items) return { why: met.why };
  const items = met.items.filter((x) => fresh.includes(x.key)).map((x) => x.item);
  const json = JSON.stringify(items, null, 2);
  return { why: items.length < met.items.length ? `${met.why}, ${items.length} of them new` : met.why, items: json.length > ITEMS_TEXT ? `${json.slice(0, ITEMS_TEXT)}\n…` : json };
}

/** The reasons several conditions didn't hold, as one line. */
export const quietWords = (whys: readonly string[]): string => capital([...new Set(whys)].slice(0, 3).join('; '));
