/**
 * Where each picture of a call goes (BLG-1984): one big one with the rest floating over it where
 * you put them, or a grid you reorder. Places are kept as fractions, so they hold when the window
 * or the chat beside it is resized. Pure (tests read it from the root).
 */

/** A picture in the call: someone's camera (`cam:<peer id>`), or the shared screen. */
export type TileKey = 'screen' | `cam:${string}`;
export const camOf = (peerId: string): TileKey => `cam:${peerId}`;
export const peerOf = (key: TileKey): string | undefined => (key === 'screen' ? undefined : key.slice(4));

/** A floating picture's place: how far along the free room (0…1 each way), and its width in px. */
export interface Spot {
  readonly x: number;
  readonly y: number;
  readonly w?: number;
}

export interface Arrangement {
  /** The big one you picked; null: you picked the grid; undefined: what suits the call. */
  readonly focus?: TileKey | null;
  /** The grid's order, as you dragged it. */
  readonly order: readonly TileKey[];
  readonly spots: Readonly<Partial<Record<TileKey, Spot>>>;
  /** The faces over a big picture are hidden. */
  readonly facesHidden: boolean;
  readonly chatHidden: boolean;
}

export const NO_ARRANGEMENT: Arrangement = { order: [], spots: {}, facesHidden: false, chatHidden: false };

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
export type Role = 'main' | 'float' | 'cell';
export interface Placed extends Rect {
  readonly role: Role;
}
export interface Area {
  readonly w: number;
  readonly h: number;
  /** Room kept free at the bottom for a bar that floats there (full screen). */
  readonly bottom?: number;
}

const GAP = 8;
const EDGE = 12;
const ASPECT = 16 / 9;
const FLOAT_MIN = 120;
const FLOAT_MAX_PART = 0.6;
/** Let go this close to an edge, a floating picture goes to it. */
const SNAP = 22;

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(lo, hi), Math.max(lo, v));

/** The pictures in your order; new ones come last. */
export function inOrder(keys: readonly TileKey[], order: readonly TileKey[]): TileKey[] {
  const kept = order.filter((k) => keys.includes(k));
  return [...kept, ...keys.filter((k) => !kept.includes(k))];
}

/** The big picture, if there is one: yours to pick; else the shared screen, a lone picture, or (full screen) the other of two. */
export function mainOf(keys: readonly TileKey[], focus: Arrangement['focus'], me: TileKey, full: boolean): TileKey | undefined {
  if (focus && keys.includes(focus)) return focus;
  if (keys.length === 1) return keys[0];
  if (focus === null) return undefined;
  if (keys.includes('screen')) return 'screen';
  if (full && keys.length === 2 && keys.includes(me)) return keys.find((k) => k !== me);
  return undefined;
}

function floatSize(area: Area, spot: Spot | undefined): { w: number; h: number } {
  const most = Math.min(area.w * FLOAT_MAX_PART, (area.h - (area.bottom ?? 0) - EDGE * 2) * ASPECT);
  const w = clamp(spot?.w ?? clamp(area.w * 0.2, 140, 260), FLOAT_MIN, most);
  return { w, h: w / ASPECT };
}

/** The room a floating picture's corner can move in. */
const freeRoom = (area: Area, size: { w: number; h: number }): { w: number; h: number } => ({
  w: Math.max(0, area.w - EDGE * 2 - size.w),
  h: Math.max(0, area.h - EDGE * 2 - (area.bottom ?? 0) - size.h),
});

/** The spot for a floating picture whose corner is at `px`, `py`: kept inside, and pulled to an edge that's close. */
export function spotAt(area: Area, size: { w: number; h: number }, px: number, py: number, snap = true): Spot {
  const free = freeRoom(area, size);
  const along = (p: number, room: number): number => {
    const at = clamp(p - EDGE, 0, room);
    if (!room || (snap && at < SNAP)) return 0;
    return snap && at > room - SNAP ? 1 : at / room;
  };
  return { x: along(px, free.w), y: along(py, free.h), w: size.w };
}

/** Resized from its bottom right corner to `want` px wide, its top left staying where it is while there's room. */
export function resizedSpot(area: Area, from: Rect, want: number): Spot {
  const size = floatSize(area, { x: 0, y: 0, w: want });
  return spotAt(area, size, from.x, from.y, false);
}

/** The grid that shows `n` pictures as big as they can be in the area. */
function cells(n: number, area: Area): Rect[] {
  const W = Math.max(1, area.w - EDGE * 2);
  const H = Math.max(1, area.h - EDGE * 2 - (area.bottom ?? 0));
  let best = { cols: 1, w: 0 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const w = Math.min((W - GAP * (cols - 1)) / cols, ((H - GAP * (rows - 1)) / rows) * ASPECT);
    if (w > best.w) best = { cols, w };
  }
  const { cols, w } = best;
  const h = w / ASPECT;
  const rows = Math.ceil(n / cols);
  const top = EDGE + (H - rows * h - (rows - 1) * GAP) / 2;
  return Array.from({ length: n }, (_, i) => {
    const row = Math.floor(i / cols);
    // The last row may be short: it sits in the middle.
    const inRow = row === rows - 1 ? n - row * cols : cols;
    const left = EDGE + (W - inRow * w - (inRow - 1) * GAP) / 2;
    return { x: left + (i % cols) * (w + GAP), y: top + row * (h + GAP), w, h };
  });
}

/** Where every picture goes now. Faces you hid aren't in it. */
export function place(keys: readonly TileKey[], main: TileKey | undefined, arr: Arrangement, area: Area): ReadonlyMap<TileKey, Placed> {
  const out = new Map<TileKey, Placed>();
  if (!area.w || !area.h) return out;
  const order = inOrder(keys, arr.order);
  if (!main) {
    const grid = cells(order.length, area);
    order.forEach((k, i) => out.set(k, { ...grid[i]!, role: 'cell' }));
    return out;
  }
  out.set(main, { x: 0, y: 0, w: area.w, h: area.h, role: 'main' });
  if (arr.facesHidden) return out;
  // Until you move them they stack down the right edge, then start another column.
  let column = 0;
  let down = 0;
  for (const k of order) {
    if (k === main) continue;
    const spot = arr.spots[k];
    const size = floatSize(area, spot);
    const free = freeRoom(area, size);
    if (spot) {
      out.set(k, { x: EDGE + spot.x * free.w, y: EDGE + spot.y * free.h, ...size, role: 'float' });
      continue;
    }
    if (down > free.h) {
      column++;
      down = 0;
    }
    out.set(k, { x: EDGE + Math.max(0, free.w - column * (size.w + GAP)), y: EDGE + down, ...size, role: 'float' });
    down += size.h + GAP;
  }
  return out;
}

/** The grid's order with `a` and `b` swapped. */
export function swapped(order: readonly TileKey[], a: TileKey, b: TileKey): TileKey[] {
  return order.map((k) => (k === a ? b : k === b ? a : k));
}

/** Whose place in the grid is under a point (the dragged one's own doesn't count). */
export function cellAt(placed: ReadonlyMap<TileKey, Placed>, dragged: TileKey, x: number, y: number): TileKey | undefined {
  for (const [k, r] of placed) if (k !== dragged && r.role === 'cell' && x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return k;
  return undefined;
}

// ---- the line between the call and the chat (BLG-1987)

/** The chat's default and least width, and the least the call keeps beside it. */
export const CHAT_WIDTH = 360;
const CHAT_MIN = 280;
const CALL_MIN = 360;
/** With less than this, the call sits above the chat. */
export const sideBySide = (total: number): boolean => total >= CHAT_MIN + CALL_MIN;
export const chatWidthIn = (want: number, total: number): number => Math.round(clamp(want, CHAT_MIN, total - CALL_MIN));

/** The call above the chat: how tall, with room left to read and write. */
export const callHeightIn = (want: number, total: number): number => Math.round(clamp(want, 130, total - 220));
