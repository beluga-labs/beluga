import { type StepRef, type Tile, type TileHeight, type TileKind, type TileWidth, OUTPUT_STEP_KINDS } from './dashboard-model.js';
import type { MetricSeries, Sentinel, SentinelState } from './model.js';

/**
 * The widgets a sentinel offers (docs/sentinel-bots.md): as an app on a phone does, a few, made from
 * what it keeps and says, each in a few ready shapes. Picking one is all there is to it: no look, no
 * size and no source to choose. Browser-safe: pure functions.
 */
export interface WidgetShape {
  readonly id: 'small' | 'wide' | 'large' | 'full';
  readonly label: string;
  readonly w: TileWidth;
  readonly h: TileHeight;
}
const SMALL: WidgetShape = { id: 'small', label: 'Small', w: 1, h: 1 };
const shape = (id: WidgetShape['id'], label: string, w: TileWidth, h: TileHeight): WidgetShape => ({ id, label, w, h });

/** The shapes each kind of widget comes in, small to large. */
const SHAPES: Readonly<Record<TileKind, readonly WidgetShape[]>> = {
  number: [SMALL, shape('wide', 'Wide', 2, 1), shape('large', 'Large', 3, 2)],
  series: [shape('wide', 'Wide', 3, 1), shape('large', 'Large', 3, 2), shape('full', 'Full width', 6, 1)],
  table: [shape('wide', 'Wide', 3, 1), shape('large', 'Large', 3, 2), shape('full', 'Full width', 6, 2)],
  output: [shape('wide', 'Wide', 3, 1), shape('large', 'Large', 3, 2), shape('full', 'Full width', 6, 1)],
  text: [shape('small', 'Small', 2, 1), shape('wide', 'Wide', 3, 1), shape('large', 'Large', 3, 2)],
  divider: [shape('full', 'Full width', 6, 1)],
};
export const shapesFor = (kind: TileKind): readonly WidgetShape[] => SHAPES[kind];
/** The shape a tile has; none: a size from before there were shapes, which stays until you pick one. */
export const shapeOf = (t: Pick<Tile, 'kind' | 'width' | 'height'>): WidgetShape | undefined => SHAPES[t.kind].find((s) => s.w === t.width && s.h === (t.height ?? 1));

/** The shape nearest to a size being dragged (columns and rows, in fractions), so a corner goes from shape to shape. */
export function nearestShape(kind: TileKind, w: number, h: number): WidgetShape {
  const far = (s: WidgetShape): number => Math.abs(s.w - w) + Math.abs(s.h - h) * 0.8;
  return SHAPES[kind].reduce((best, s) => (far(s) < far(best) ? s : best));
}

/** What a widget shows, without its size: a tile minus where and how big. */
export type WidgetContent = Pick<Tile, 'kind' | 'title' | 'metric' | 'metrics' | 'chart' | 'step' | 'sentinelId' | 'text'>;
export interface WidgetOffer {
  readonly id: string;
  /** "Revenue", "Revenue over time", "What it said last". */
  readonly label: string;
  readonly content: WidgetContent;
  readonly shapes: readonly WidgetShape[];
}

const MOST = 12;

export function offersOf(state: Pick<SentinelState, 'metrics'>, s: Pick<Sentinel, 'id' | 'steps'>): WidgetOffer[] {
  const kept: readonly MetricSeries[] = Object.values(state.metrics?.[s.id] ?? {});
  const offer = (id: string, label: string, content: WidgetContent): WidgetOffer => ({ id, label, content, shapes: SHAPES[content.kind] });
  const ref = (m: MetricSeries) => ({ sentinelId: s.id, metric: m.name });
  const numbers = kept.filter((m) => m.kind === 'number');
  const outputs = kept.filter((m) => m.kind === 'output');
  // Numbers of one kind belong on one chart: revenue and refunds, not revenue and milliseconds.
  const alike = numbers.length > 1 && new Set(numbers.map((m) => m.unit ?? '')).size === 1;
  // What a step says is offered when nothing kept says the same.
  const said = outputs.length ? [] : s.steps.filter((x) => OUTPUT_STEP_KINDS.has(x.kind) && x.kind !== 'claude');
  return [
    // Each number, and how it got there.
    ...numbers.flatMap((m) => [
      offer(`n:${m.name}`, m.label, { kind: 'number', metric: ref(m) }),
      offer(`h:${m.name}`, `${m.label} over time`, { kind: 'series', chart: 'area', metrics: [ref(m)], title: `${m.label} over time` }),
    ]),
    ...(alike ? [offer('all', 'All of them over time', { kind: 'series', chart: 'line', metrics: numbers.slice(0, 4).map(ref), title: 'Over time' })] : []),
    ...kept.filter((m) => m.kind === 'series').map((m) => offer(`s:${m.name}`, m.label, { kind: 'series', chart: 'bar', metric: ref(m) })),
    ...kept.filter((m) => m.kind === 'rows').map((m) => offer(`t:${m.name}`, m.label, { kind: 'table', metric: ref(m) })),
    ...outputs.map((m) => offer(`o:${m.name}`, m.label, { kind: 'output', metric: ref(m) })),
    ...said.map((x) => offer(`p:${x.id}`, x.name, { kind: 'output', step: { sentinelId: s.id, stepId: x.id } satisfies StepRef })),
    ...(s.steps.length ? [offer('report', 'What it said last', { kind: 'text', sentinelId: s.id, text: 'report' })] : []),
  ].slice(0, MOST);
}

/** Whether a board shows this already (in any shape). */
export function onBoard(tiles: readonly Tile[], c: WidgetContent): boolean {
  const key = (t: WidgetContent): string => JSON.stringify([t.kind, t.metric ?? null, t.kind === 'series' && t.metrics ? t.metrics : null, t.step ?? null, t.sentinelId ?? null]);
  const mine = key(c);
  return tiles.some((t) => key(t) === mine);
}
