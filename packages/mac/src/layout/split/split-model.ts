// Relative, not @beluga: the root's tests and typecheck read this file too.
import type { View } from '../../../../../src/core/store.js';

/**
 * Chats side by side in the center (BLG-1498), as plain data. One pane has the focus: it is the
 * window's own page (its view), so the sidebar, the toolbar, the right panel and Back/Forward
 * follow it as they always did. The others are drawn live beside it. Going to another chat puts
 * it in the focused pane (or focuses the pane that has it); going to a page that's no chat (Tasks,
 * Overview) gives that page the whole center for a while, and coming back to a chat brings the
 * panes back. No DOM here (tests/mac-split-view.test.ts).
 */

export interface Pane {
  /** Stays with the pane while its chat changes (React's key, its own message box). */
  readonly id: string;
  readonly view: View;
}

export interface SplitState {
  /** Left to right; two or more while the chats are side by side, none otherwise. */
  readonly panes: readonly Pane[];
  /** The pane that is the window's page. */
  readonly focus: number;
  /** Each pane's share of the width, left to right (they add up to 1). */
  readonly sizes: readonly number[];
  /** The panes fill the window: no sidebar, panel or toolbar. */
  readonly full: boolean;
}

export const NO_SPLIT: SplitState = { panes: [], focus: 0, sizes: [], full: false };

/** The most chats side by side, however wide the window. */
export const MAX_PANES = 4;
/** The narrowest a pane gets as more are opened (its message box still fits its controls). */
export const PANE_MIN_PX = 300;
/** The narrowest share a divider leaves a pane. */
const SHARE_MIN = 0.15;

/** Which conversation a page is, as a pane holds it (a worktree or chat whatever its tab); none for pages that are no chat. */
export function paneKey(view: View): string | undefined {
  switch (view.kind) {
    case 'workspace':
      return `ws:${view.id}`;
    case 'assistant':
      return 'assistant';
    case 'draft':
      return `draft:${view.projectId}:${view.dir ?? ''}`;
    case 'draft_worktree':
      return `draft_worktree:${view.projectId}`;
    default:
      return undefined;
  }
}

/** A page a pane can show: a chat, or a new one being written (⌘N in a pane). */
export const splittable = (view: View): boolean => paneKey(view) !== undefined;

/** What can be opened beside: a chat that's already there (not a draft). */
export const besideable = (view: View): boolean => view.kind === 'workspace' || view.kind === 'assistant';

export const isSplit = (split: SplitState): boolean => split.panes.length >= 2;

/** The panes are on screen: there are some, and the window's page is a chat. */
export const splitShowing = (split: SplitState, windowView: View): boolean => isSplit(split) && splittable(windowView);

const indexOf = (split: SplitState, view: View): number => {
  const key = paneKey(view);
  return key ? split.panes.findIndex((p) => paneKey(p.view) === key) : -1;
};

/** How many panes fit in `width` px (at least two, at most MAX_PANES). */
export const paneRoom = (width: number): number => Math.max(2, Math.min(MAX_PANES, Math.floor(width / PANE_MIN_PX)));

const even = (n: number): number[] => Array.from({ length: n }, () => 1 / n);

/** Shares that add up to 1 again, each at least SHARE_MIN (or even shares when they don't fit). */
export function normalSizes(sizes: readonly number[], n: number): number[] {
  if (sizes.length !== n || sizes.some((x) => !Number.isFinite(x) || x <= 0)) return even(n);
  const sum = sizes.reduce((a, b) => a + b, 0);
  const shares = sizes.map((x) => x / sum);
  return shares.every((x) => x >= SHARE_MIN - 1e-9) ? shares : even(n);
}

/**
 * The window went to `windowView` (a sidebar row, Back, a notification, a new chat): the pane that
 * has that chat takes the focus, or the focused pane shows it. A page that's no chat changes
 * nothing (the panes wait for you to come back).
 */
export function follow(split: SplitState, windowView: View): SplitState {
  if (!isSplit(split) || !splittable(windowView)) return split;
  const at = indexOf(split, windowView);
  if (at >= 0) {
    const pane = split.panes[at]!;
    if (at === split.focus && sameView(pane.view, windowView)) return split;
    return { ...split, focus: at, panes: replaceAt(split.panes, at, { ...pane, view: windowView }) };
  }
  const focused = split.panes[split.focus]!;
  return { ...split, panes: replaceAt(split.panes, split.focus, { ...focused, view: windowView }) };
}

export type BesideResult =
  /** Open `view` as usual: the window shows no chat to open it beside. */
  | { readonly kind: 'alone' }
  /** No room for another pane. */
  | { readonly kind: 'full'; readonly room: number }
  /** The panes as they are now; go to `view` (it has the focus). */
  | { readonly kind: 'split'; readonly split: SplitState };

/**
 * Open `view` beside the focused chat (`room`: how many panes fit). A chat already in a pane gets
 * the focus there; a new one goes right of the focused pane (`side`: or left) and takes half its width.
 */
export function openBeside(split: SplitState, windowView: View, view: View, room: number, newId: () => string, side: 'left' | 'right' = 'right'): BesideResult {
  if (!besideable(view)) return { kind: 'alone' };
  if (!isSplit(split)) {
    if (!splittable(windowView) || paneKey(windowView) === paneKey(view)) return { kind: 'alone' };
    const pair = [{ id: newId(), view: windowView }, { id: newId(), view }];
    return { kind: 'split', split: { ...NO_SPLIT, panes: side === 'left' ? [pair[1]!, pair[0]!] : pair, focus: side === 'left' ? 0 : 1, sizes: [0.5, 0.5] } };
  }
  const at = indexOf(split, view);
  if (at >= 0) return { kind: 'split', split: { ...split, focus: at } };
  const cap = Math.min(MAX_PANES, room);
  if (split.panes.length >= cap) return { kind: 'full', room: cap };
  const focus = Math.min(split.focus, split.panes.length - 1);
  const sizes = normalSizes(split.sizes, split.panes.length);
  const half = sizes[focus]! / 2;
  const nextSizes = [...sizes.slice(0, focus), half, half, ...sizes.slice(focus + 1)];
  // Right of the focused pane, or (dropped at the left edge) left of it.
  const into = side === 'left' ? focus : focus + 1;
  const panes = [...split.panes.slice(0, into), { id: newId(), view }, ...split.panes.slice(into)];
  return { kind: 'split', split: { ...split, panes, focus: into, sizes: normalSizes(nextSizes, panes.length) } };
}

/**
 * Several chats at once, side by side (the sidebar's selection): the first `room` of them, the
 * first focused. Fewer than two is no split.
 */
export function openTogether(views: readonly View[], room: number, newId: () => string): SplitState | undefined {
  const seen = new Set<string>();
  const panes = views.filter((v) => {
    const key = besideable(v) ? paneKey(v) : undefined;
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const n = Math.min(panes.length, Math.min(MAX_PANES, room));
  if (n < 2) return undefined;
  return { ...NO_SPLIT, panes: panes.slice(0, n).map((view) => ({ id: newId(), view })), focus: 0, sizes: even(n) };
}

/**
 * Close the pane at `at`: its width goes to its neighbour. With one chat left the split ends and
 * that chat is the page. `go`: where the window goes, when the focused pane closed.
 */
export function closePane(split: SplitState, at: number): { readonly split: SplitState; readonly go?: View } {
  const pane = split.panes[at];
  if (!pane) return { split };
  const panes = split.panes.filter((_, i) => i !== at);
  if (panes.length < 2) {
    const left = panes[0];
    // The one left is the page now, whichever was focused.
    return { split: NO_SPLIT, ...(left && at === split.focus ? { go: left.view } : {}) };
  }
  const sizes = normalSizes(split.sizes, split.panes.length);
  const gone = sizes[at]!;
  const into = at > 0 ? at - 1 : 0;
  const rest = sizes.filter((_, i) => i !== at).map((x, i) => (i === into ? x + gone : x));
  // The neighbour that takes its width takes its focus too.
  const focus = at < split.focus ? split.focus - 1 : at === split.focus ? into : split.focus;
  const next = { ...split, panes, sizes: normalSizes(rest, panes.length), focus };
  return at === split.focus ? { split: next, go: panes[focus]!.view } : { split: next };
}

/** The pane `step` away from the focused one (wrapping): its view, to go to. */
export function stepPane(split: SplitState, step: 1 | -1): View | undefined {
  if (!isSplit(split)) return undefined;
  const n = split.panes.length;
  return split.panes[(split.focus + step + n) % n]!.view;
}

/**
 * The divider right of pane `at` moved to `share` (its left edge's share of the whole width, from
 * the left of pane `at`): the two panes beside it trade width, each keeping its least.
 */
export function moveDivider(split: SplitState, at: number, share: number): SplitState {
  const sizes = normalSizes(split.sizes, split.panes.length);
  if (at < 0 || at >= sizes.length - 1) return split;
  const pair = sizes[at]! + sizes[at + 1]!;
  const left = Math.min(pair - SHARE_MIN, Math.max(SHARE_MIN, share));
  const next = sizes.map((x, i) => (i === at ? left : i === at + 1 ? pair - left : x));
  return { ...split, sizes: next };
}

/** Every pane as wide as the others (a divider double-clicked). */
export const evenOut = (split: SplitState): SplitState => ({ ...split, sizes: even(split.panes.length) });

/** The panes without the chats that are gone (archived, deleted): fewer than two ends the split. */
export function prune(split: SplitState, alive: (view: View) => boolean): SplitState {
  if (!split.panes.length || split.panes.every((p) => alive(p.view))) return split;
  let next = split;
  for (let i = split.panes.length - 1; i >= 0; i--) if (!alive(split.panes[i]!.view)) next = closePane(next, i).split;
  return next;
}

/** The conversations the panes beside the focused one show (seen there too: no unread, no notification). */
export function besideChannels(split: SplitState, windowView: View): string[] {
  if (!splitShowing(split, windowView)) return [];
  return split.panes.filter((_, i) => i !== split.focus).flatMap((p) => (p.view.kind === 'workspace' ? [`ws:${p.view.id}`] : []));
}

const replaceAt = <T>(list: readonly T[], at: number, item: T): T[] => list.map((x, i) => (i === at ? item : x));

const sameView = (a: View, b: View): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** What's kept between launches: the chats and their widths (never Full Screen). */
export function savedSplit(raw: unknown): SplitState {
  if (!raw || typeof raw !== 'object') return NO_SPLIT;
  const r = raw as { panes?: unknown; focus?: unknown; sizes?: unknown };
  if (!Array.isArray(r.panes)) return NO_SPLIT;
  const panes = r.panes.flatMap((p: unknown, i): Pane[] => {
    const view = (p as { view?: unknown } | null)?.view as View | undefined;
    if (!view || typeof view !== 'object') return [];
    if (view.kind === 'workspace' && typeof view.id === 'string') return [{ id: `saved-${i}`, view: { kind: 'workspace', id: view.id, tab: 'chat' } }];
    if (view.kind === 'assistant') return [{ id: `saved-${i}`, view: { kind: 'assistant' } }];
    return [];
  });
  if (panes.length < 2) return NO_SPLIT;
  const kept = panes.slice(0, MAX_PANES);
  const focus = typeof r.focus === 'number' && r.focus >= 0 && r.focus < kept.length ? Math.floor(r.focus) : 0;
  const sizes = Array.isArray(r.sizes) ? normalSizes(r.sizes.slice(0, kept.length).map(Number), kept.length) : even(kept.length);
  return { panes: kept, focus, sizes, full: false };
}

/** Whether "Open Beside" means something for the chat `wsId`: a chat is on screen and it's another one. */
export function besideOffered(split: SplitState, windowView: View, wsId: string): boolean {
  if (!splittable(windowView) && !isSplit(split)) return false;
  return !(windowView.kind === 'workspace' && windowView.id === wsId);
}

/** Hues closer than this look the same on a header's faint tint. */
const HUE_NEAR = 14;
/** How far a pane's tint moves from another pane's of the same colour. */
const HUE_STEP = 22;

/**
 * The panes' tints, left to right: each its project's hue, except that one too close to a pane's
 * before it moves a little, so two chats of the same project still tell apart. Undefined: no tint.
 */
export function distinctHues(hues: readonly (number | undefined)[]): (number | undefined)[] {
  const taken: number[] = [];
  return hues.map((h) => {
    if (h === undefined) return undefined;
    let hue = h;
    for (let i = 0; i < 6 && taken.some((t) => Math.abs((((hue - t) % 360) + 540) % 360 - 180) < HUE_NEAR); i++) hue = (hue + HUE_STEP) % 360;
    taken.push(hue);
    return hue;
  });
}
