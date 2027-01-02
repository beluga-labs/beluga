import type { Cell, Column, Row } from '../view-spec.js';
import { toDate } from './format.js';

/**
 * An `events` view (docs/views.md): what happened, in order, in a lane per process, service or
 * person, with arrows for what travelled between them. Time runs down and needs no dates: the
 * order is enough. First the plan (rows → lanes, steps, events, arrows), then the layout (where
 * each goes at a width). Pure: the Mac and the phone draw the same one, each with its own pieces.
 */

export const EVENT_KINDS = ['event', 'arrival', 'message', 'reply', 'async', 'note'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];
export type EventTone = 'mint' | 'sky' | 'rose' | 'butter' | 'neutral' | 'lavender';
export type EventMark = 'ok' | 'fail' | 'warn';

export interface PlannedEvent {
  readonly index: number;
  readonly row: number;
  /** Its lane; for a message, the one it leaves. */
  readonly lane: number;
  /** A message sent and received in one step: the lanes it reaches. */
  readonly to: readonly number[];
  readonly kind: EventKind;
  readonly text: string;
  readonly note?: string;
  readonly status?: string;
  readonly tone: EventTone;
  readonly mark?: EventMark;
  readonly time?: string;
}
/** From one event to a later one, by their places in `events`. */
export interface EventArrow {
  readonly from: number;
  readonly to: number;
}
export interface EventRow {
  /** A time or a step number, beside the row. */
  readonly label?: string;
  /** A line across all lanes that starts a part ('' only draws the line). */
  readonly section?: string;
}
export interface EventPlan {
  readonly lanes: readonly string[];
  readonly rows: readonly EventRow[];
  readonly events: readonly PlannedEvent[];
  readonly arrows: readonly EventArrow[];
  /** `from` and `to` values that name no event and no lane. */
  readonly unmatched: readonly string[];
}
export interface EventFields {
  /** The column with each event's words. */
  readonly label?: string | undefined;
  /** The column with each event's lane. */
  readonly group?: string | undefined;
  /** Lanes in order, also those with no event. */
  readonly lanes?: readonly string[] | undefined;
}

const TEXT = /^(event|what|label|op|operation|message|text|title|name|action|summary)$/i;
const LANE = /^(lane|process|who|actor|service|participant|node|replica|thread|person|host|group|system)$/i;
const TIME = /^(time|at|when|ts|timestamp|date|clock|created_?at)$/i;
const STEP = /^(step|order|seq|tick|t)$/i;
const NOTE = /^(note|notes|detail|details|description|why|reason)$/i;
const KINDS: Readonly<Record<string, EventKind>> = { receive: 'arrival', received: 'arrival', arrive: 'arrival', arrives: 'arrival', delivery: 'arrival', response: 'reply', return: 'reply', call: 'message', request: 'message', send: 'event', comment: 'note' };

const text = (c: Cell | undefined): string => (c === null || c === undefined ? '' : String(c).trim());

export function eventLook(status: string | undefined): { readonly tone: EventTone; readonly mark?: EventMark } {
  const s = (status ?? '').toLowerCase();
  if (!s) return { tone: 'neutral' };
  if (/\b(not ok|stuck|fail\w*|error\w*|lost|dropped|block\w*|violat\w*|denied|reject\w*|crash\w*|down|timeout|timed out|impossible|critical)\b/.test(s)) return { tone: 'rose', mark: 'fail' };
  if (/\b(warn\w*|slow|late|degraded|delayed|risk|stale)\b/.test(s)) return { tone: 'butter', mark: 'warn' };
  if (/\b(ok|done|pass\w*|success\w*|resolved|recovered|fixed|good|complete\w*|shipped|merged)\b/.test(s)) return { tone: 'mint', mark: 'ok' };
  if (/\b(active|running|current|progress|doing|open|info)\b/.test(s)) return { tone: 'sky' };
  return { tone: 'lavender' };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number): string => String(n).padStart(2, '0');
const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const FULL_DATE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}.*)?$/;

/** Times as short as they can be: dates read as such, anything else ("10:42", "t3") as written. */
function timeLabels(cells: readonly (Cell | undefined)[]): (string | undefined)[] {
  const dates = cells.map((c) => ((typeof c === 'number' && c > 1e9) || (typeof c === 'string' && FULL_DATE.test(c.trim())) ? toDate(c) : undefined));
  const day = (d: Date): string => `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  const oneDay = new Set(dates.filter((d) => d !== undefined).map((d) => d.toDateString())).size <= 1;
  return cells.map((c, i) => {
    const d = dates[i];
    if (!d) return text(c) || undefined;
    if (typeof c === 'string' && DAY_ONLY.test(c.trim())) return day(d);
    const clock = `${two(d.getHours())}:${two(d.getMinutes())}`;
    return oneDay ? clock : `${day(d)}, ${clock}`;
  });
}

/** Names in a cell: one, "a, b", or a JSON array (how a list arrives in a cell). */
function namesIn(c: Cell | undefined, known: (name: string) => boolean): string[] {
  const s = text(c);
  if (!s) return [];
  if (known(s)) return [s];
  if (s.startsWith('[')) {
    try {
      const list: unknown = JSON.parse(s);
      if (Array.isArray(list)) return list.map(String).filter(Boolean);
    } catch {
      // Words that start with a bracket: read as written.
    }
  }
  return s.split(',').map((x) => x.trim()).filter(Boolean);
}

/** The rows by step: one without a step comes right after the row before it. */
function inOrder(rows: readonly Row[], stepKey: string | undefined): { readonly row: Row; readonly step?: number }[] {
  let last = -Infinity;
  const keyed = rows.map((row) => {
    const n = stepKey === undefined || text(row[stepKey]) === '' ? NaN : Number(row[stepKey]);
    const step = Number.isFinite(n) ? n : undefined;
    last = step ?? last;
    return { row, ...(step !== undefined ? { step } : {}), at: last };
  });
  return keyed.sort((a, b) => (a.at === b.at ? 0 : a.at - b.at)).map(({ row, step }) => ({ row, ...(step !== undefined ? { step } : {}) }));
}

export function planEvents(view: EventFields, rows: readonly Row[], columns: readonly Pick<Column, 'key'>[]): EventPlan | undefined {
  const find = (names: RegExp, given?: string): string | undefined => (given && columns.some((c) => c.key === given) ? given : columns.find((c) => names.test(c.key))?.key);
  const textKey = find(TEXT, view.label);
  const sectionKey = find(/^(section|phase)$/i);
  const laneKey = find(LANE, view.group);
  const timeKey = find(TIME);
  const stepKey = find(STEP);
  const noteKey = find(NOTE);
  const statusKey = find(/^(status|state)$/i);
  const kindKey = find(/^(kind|type)$/i);
  const idKey = find(/^(id|key|ref)$/i);
  const fromKey = find(/^from$/i);
  const toKey = find(/^to$/i);
  if (!textKey) return undefined;
  const at = (r: Row, k: string | undefined): string => (k ? text(r[k]) : '');
  const isSection = (r: Row): boolean => sectionKey !== undefined && r[sectionKey] !== null && r[sectionKey] !== undefined && !at(r, textKey);
  const ordered = inOrder(rows, stepKey).filter(({ row }) => isSection(row) || at(row, textKey));
  if (!ordered.some(({ row }) => !isSection(row))) return undefined;

  const ids = new Set(idKey ? ordered.map(({ row }) => at(row, idKey)).filter(Boolean) : []);
  const lanes: string[] = [];
  const addLane = (name: string): number => {
    const i = lanes.indexOf(name);
    return i >= 0 ? i : lanes.push(name) - 1;
  };
  view.lanes?.forEach(addLane);
  const named = new Set([...lanes, ...(laneKey ? rows.map((r) => at(r, laneKey)).filter(Boolean) : [])]);
  const known = (name: string): boolean => ids.has(name) || named.has(name);

  const times = timeKey ? timeLabels(ordered.map(({ row }) => row[timeKey])) : [];
  const out: { label?: string; section?: string }[] = [];
  const events: PlannedEvent[] = [];
  const links: { event: number; names: string[]; back: boolean }[] = [];
  const byId = new Map<string, number>();
  let open: { step: number; rows: Set<number>[]; first: number } | undefined;

  ordered.forEach(({ row, step }, i) => {
    if (isSection(row)) {
      open = undefined;
      out.push({ section: at(row, sectionKey) });
      return;
    }
    const own = at(row, laneKey);
    const from = namesIn(fromKey ? row[fromKey] : undefined, known);
    const to = namesIn(toKey ? row[toKey] : undefined, known);
    // From an event (by its id), or between lanes: a message whose two ends share a step.
    const fromIds = from.filter((n) => ids.has(n));
    const toIds = to.filter((n) => ids.has(n) && !named.has(n));
    const toLanes = to.filter((n) => !toIds.includes(n));
    const fromLane = from.find((n) => !ids.has(n));
    const between = toLanes.length > 0 || (fromLane !== undefined && named.has(fromLane) && own !== '' && own !== fromLane);
    const lane = addLane(between ? (fromLane ?? own) : own || (to.length ? (fromLane ?? '') : ''));
    const targets = between ? (toLanes.length ? toLanes : [own]).map(addLane).filter((n) => n !== lane) : [];
    const given = at(row, kindKey).toLowerCase();
    const asked = (EVENT_KINDS as readonly string[]).includes(given) ? (given as EventKind) : KINDS[given];
    const kind: EventKind = targets.length ? (asked === 'reply' || asked === 'async' ? asked : 'message') : asked === 'arrival' || asked === 'note' ? asked : fromIds.length && !asked ? 'arrival' : 'event';

    // Same step, free lanes: side by side. Else a row of its own.
    const touched = [lane, ...targets];
    const taken = Array.from({ length: Math.max(...touched) - Math.min(...touched) + 1 }, (_, n) => Math.min(...touched) + n);
    if (step === undefined || !open || open.step !== step) open = { step: step ?? NaN, rows: [], first: out.length };
    let slot = open.rows.findIndex((used) => taken.every((n) => !used.has(n)));
    if (slot < 0) {
      slot = open.rows.push(new Set()) - 1;
      out.push({});
    }
    taken.forEach((n) => open!.rows[slot]!.add(n));
    const at_ = open.first + slot;
    const time = times[i];
    const label = time ?? (step !== undefined && slot === 0 ? String(step) : undefined);
    if (label && !out[at_]!.label) out[at_] = { ...out[at_], label };
    const index = events.length;
    const note = at(row, noteKey);
    const status = at(row, statusKey);
    events.push({ index, row: at_, lane, to: targets, kind, text: at(row, textKey), ...(note ? { note } : {}), ...(status ? { status } : {}), ...eventLook(status), ...(time ? { time } : {}) });
    const id = at(row, idKey);
    if (id && !byId.has(id)) byId.set(id, index);
    const loose = !between && fromLane !== undefined ? [fromLane] : [];
    if (fromIds.length || loose.length) links.push({ event: index, names: [...fromIds, ...loose], back: true });
    if (toIds.length) links.push({ event: index, names: toIds, back: false });
  });

  const unmatched: string[] = [];
  const arrows = links.flatMap(({ event, names, back }) =>
    names.flatMap((name): EventArrow[] => {
      const other = byId.get(name);
      if (other === undefined) {
        if (!named.has(name)) unmatched.push(name);
        return [];
      }
      return other === event ? [] : [back ? { from: other, to: event } : { from: event, to: other }];
    }),
  );
  const seen = new Set<string>();
  const once = arrows.filter((a) => !seen.has(`${a.from}-${a.to}`) && seen.add(`${a.from}-${a.to}`));
  return { lanes, rows: out, events, arrows: once, unmatched: [...new Set(unmatched)] };
}

/** One lane and nothing between lanes: a plain history, read as a list. */
export const isFeed = (plan: EventPlan): boolean => plan.lanes.length <= 1;

// ---------------------------------------------------------------- layout

export interface EventMetrics {
  /** About how wide a character of an event's words and of its note is. */
  readonly char: number;
  readonly noteChar: number;
  readonly line: number;
  readonly noteLine: number;
  /** The least room between two lanes' boxes, for arrows. */
  readonly gap: number;
  /** The least a lane takes before the whole scrolls sideways. */
  readonly minLane: number;
}
export interface EventBox {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly lines: number;
  readonly noteLines: number;
}
export interface EventLine {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  /** What its end looks like, as an SVG path: an arrowhead, or a cross for a message that got lost. */
  readonly head: string;
  /** The events it belongs to: pointing at one shows it. */
  readonly events: readonly number[];
  readonly kind: 'travel' | 'message' | 'reply' | 'async';
  readonly failed: boolean;
}
export interface EventLayout {
  readonly width: number;
  readonly height: number;
  readonly gutter: number;
  /** Each lane's middle. */
  readonly lanes: readonly number[];
  readonly laneWidth: number;
  readonly rows: readonly { readonly y: number; readonly h: number }[];
  /** A box per event, in the plan's order. */
  readonly boxes: readonly EventBox[];
  readonly lines: readonly EventLine[];
}

const MAX_LINES = 3;
const MAX_NOTE_LINES = 2;
const ROW_GAP = 12;
const SECTION_H = 30;
const PAD_X = 10;
const PAD_Y = 5;
const MARK_W = 16;
/** Between a message's words and its arrow, and the arrow and its note. */
const MESSAGE_GAP = 7;

/** How many lines words take, broken at spaces (a long word by itself is broken too). */
export function linesFor(words: string, perLine: number, max: number): number {
  const room = Math.max(4, Math.floor(perLine));
  let lines = 0;
  for (const part of words.split('\n')) {
    let used = 0;
    lines++;
    for (const word of part.split(/\s+/)) {
      if (used && used + 1 + word.length > room) (lines++, (used = 0));
      used += (used ? 1 : 0) + word.length;
      while (used > room) (lines++, (used -= room));
    }
  }
  return Math.min(max, lines);
}

/** An arrowhead whose tip is at the line's end. An open one (async) is only its two sides. */
function headOf(x1: number, y1: number, x2: number, y2: number, open: boolean): string {
  const a = Math.atan2(y2 - y1, x2 - x1);
  const side = (turn: number): string => `${(x2 - 7 * Math.cos(a + turn)).toFixed(1)} ${(y2 - 7 * Math.sin(a + turn)).toFixed(1)}`;
  return `M${side(0.45)} L${x2.toFixed(1)} ${y2.toFixed(1)} L${side(-0.45)}${open ? '' : ' Z'}`;
}

export function layoutEvents(plan: EventPlan, width: number, m: EventMetrics): EventLayout {
  const longest = plan.rows.reduce((n, r) => Math.max(n, r.label?.length ?? 0), 0);
  const gutter = longest ? Math.min(96, Math.round(longest * 6.4 + 20)) : 0;
  const count = Math.max(1, plan.lanes.length);
  const laneWidth = Math.max(m.minLane, (width - gutter) / count);
  const boxW = Math.round(Math.min(210, laneWidth - Math.max(m.gap, laneWidth * 0.3)));
  const lanes = plan.lanes.map((_, i) => gutter + laneWidth * (i + 0.5));
  const isMessage = (e: PlannedEvent): boolean => e.to.length > 0;
  const spanOf = (e: PlannedEvent): readonly [number, number] => {
    const xs = [e.lane, ...e.to].map((l) => lanes[l]!);
    return [Math.min(...xs), Math.max(...xs)];
  };

  const sized = plan.events.map((e) => {
    const [x1, x2] = spanOf(e);
    const w = isMessage(e) ? x2 - x1 - 20 : boxW;
    const room = w - (isMessage(e) ? 0 : PAD_X * 2) - (showsMark(e) ? MARK_W : 0);
    const lines = linesFor(e.text, room / m.char, MAX_LINES);
    const noteLines = e.note ? linesFor(e.note, (w - (isMessage(e) ? 0 : PAD_X * 2)) / m.noteChar, MAX_NOTE_LINES) : 0;
    const words = lines * m.line;
    const note = noteLines * m.noteLine;
    return { w, lines, noteLines, h: isMessage(e) ? words + MESSAGE_GAP * 2 + note : words + note + PAD_Y * 2 };
  });
  const tall: number[] = plan.rows.map((r) => (r.section !== undefined ? SECTION_H : 0));
  plan.events.forEach((e, i) => (tall[e.row] = Math.max(tall[e.row]!, sized[i]!.h)));
  let y = ROW_GAP;
  const rows = tall.map((h) => {
    const top = y;
    y += h + ROW_GAP;
    return { y: top, h };
  });

  const boxes = plan.events.map((e, i): EventBox => {
    const s = sized[i]!;
    const r = rows[e.row]!;
    return { x: isMessage(e) ? spanOf(e)[0] + 10 : lanes[e.lane]! - s.w / 2, y: r.y + (r.h - s.h) / 2, w: s.w, h: s.h, lines: s.lines, noteLines: s.noteLines };
  });
  /** The height an arrow leaves or reaches an event at: a message's own line, else its middle. */
  const level = (i: number): number => (isMessage(plan.events[i]!) ? boxes[i]!.y + sized[i]!.lines * m.line + MESSAGE_GAP : boxes[i]!.y + boxes[i]!.h / 2);
  const line = (x1: number, y1: number, x2: number, y2: number, kind: EventLine['kind'], events: readonly number[], failed: boolean): EventLine => ({ x1, y1, x2, y2, head: failed && kind !== 'travel' ? `M${x2 - 4} ${y2 - 4}l8 8m0 -8l-8 8` : headOf(x1, y1, x2, y2, kind === 'async'), kind, events, failed });

  const messages = plan.events.filter(isMessage).flatMap((e) =>
    e.to.map((to) => {
      const way = to > e.lane ? 1 : -1;
      const failed = e.mark === 'fail';
      // A message that never arrives stops short of its lane.
      return line(lanes[e.lane]!, level(e.index), lanes[to]! - way * (failed ? 16 : 2), level(e.index), e.kind === 'reply' || e.kind === 'async' ? e.kind : 'message', [e.index], failed);
    }),
  );
  const travels = plan.arrows.flatMap((a): EventLine[] => {
    const from = plan.events[a.from]!;
    const to = plan.events[a.to]!;
    const start = isMessage(from) ? from.to[0]! : from.lane;
    if (start === to.lane) return [];
    const way = to.lane > start ? 1 : -1;
    const edge = (e: PlannedEvent): number => (isMessage(e) ? 0 : boxW / 2);
    return [line(lanes[start]! + way * edge(from), level(a.from), lanes[to.lane]! - way * (edge(to) + 2), level(a.to), 'travel', [a.from, a.to], to.mark === 'fail')];
  });
  return { width: gutter + laneWidth * count, height: y, gutter, lanes, laneWidth, rows, boxes, lines: [...travels, ...messages] };
}

/** Whether an event's mark sits by its words (a lost message's is at its arrow's end). */
export const showsMark = (e: PlannedEvent): boolean => e.mark !== undefined && !(e.to.length > 0 && e.mark === 'fail');

/** How wide the times beside a history are. */
export const timesWidth = (plan: EventPlan, char: number): number => Math.min(96, Math.ceil(plan.rows.reduce((n, r) => Math.max(n, r.label?.length ?? 0), 0) * char));

/** An event in one line of words (a screen reader, a phone's details). */
export function eventWords(plan: EventPlan, e: PlannedEvent): string {
  const lane = plan.lanes[e.lane] ?? '';
  const where = e.to.length ? `${lane} to ${e.to.map((t) => plan.lanes[t]).join(', ')}` : lane;
  return [e.time, where].filter(Boolean).join(', ') + (e.time || where ? ': ' : '') + [e.text, e.status].filter(Boolean).join(', ');
}
