import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { type Dashboard, type Tile, CHART_TILE_KINDS, GRID_COLUMNS, OUTPUT_SHOWS, type OutputShow, TILE_WIDTHS, type TileHeight, type TileWidth, WIDTH_WORDS, metricOf, outputLook, outputRows, snapWidth, tileCompare, tileMetrics, tileOutput, tileStateIn } from '@beluga/core/sentinel/dashboard-model.js';
import { COMPARE, COMPARE_LABEL, COMPARE_WORDS, type Compare } from '@beluga/core/sentinel/metrics.js';
import { type MetricSeries, type Sentinel, type SentinelState, lastRunOf } from '@beluga/core/sentinel/model.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import type { Args } from '@beluga/ipc/api.js';
import { Markdown } from '../../chat/Markdown.js';
import { Icon } from '../../components/Icon.js';
import { type ActionItem, ActionsDropdown } from '../../components/SpecMenu.js';
import { IconButton, Tip } from '../../components/ui.js';
import { useApi } from '../../lib/beluga.js';
import { openSheet } from '../../lib/sheets.js';
import { keyPlatform } from '../../lib/shortcuts-model.js';
import { SHOW_TILE } from '../../lib/widget-links.js';
import { ago } from '../../tasks/tasks-model.js';
import { Creature } from '../bot/Creature.js';
import { FillChart, MetricChart, NumberTile, RowsTable, SeriesChart } from '../NumberParts.js';
import { jsonFence, numberWords, outputTable, tileCaption, tileNote } from '../numbers-model.js';
import { goToStep, stepOfTile } from '../step-parts.js';
import { TINTS, setTintChoice, tintChoiceOf, useProjectTint } from '../tint.js';
import { useSentinelActions } from '../use-sentinel.js';
import { GAP } from './grid.js';
import type { TileSource } from './tile-source.js';
import n from '../numbers.module.css';

const noop = (): void => undefined;
const SHOW_WORDS: Readonly<Record<OutputShow, string>> = { auto: 'As it reads', markdown: 'Markdown', tree: 'A JSON tree', table: 'A table', text: 'Plain text' };

export interface TileCellProps {
  readonly d: Dashboard;
  readonly tile: Tile;
  readonly state: SentinelState;
  readonly source: TileSource | undefined;
  readonly movable: boolean;
  /** Its spot on the grid, 1-based (none: it flows). */
  readonly col?: number | undefined;
  readonly row?: number | undefined;
  /** In the air: its place shows where it would land. */
  readonly lifted: boolean;
  readonly onSize: (id: string, size: TileSize | undefined) => void;
  /** Moved by the arrow keys. */
  readonly onStep: (id: string, dx: number, dy: number) => void;
}
export type TileSize = { readonly w: TileWidth; readonly h: TileHeight };

/**
 * One tile: who fills it (its face, a click opens its chat), its title, what it shows, its menu, and
 * its edges to drag for a size. Drawn again only when something of it changes, never while a tile moves.
 */
export const TileCell = memo(function TileCell({ d, tile, state, source, movable, col, row, lifted, onSize, onStep }: TileCellProps) {
  // Its project's soft wash, changeable from ⋯ › Tint.
  const tint = useProjectTint(source?.id, source?.name ?? '');
  const feeder = source?.sentinel;
  const place = col !== undefined && row !== undefined ? ({ '--col': col, '--row': row } as React.CSSProperties) : undefined;
  const mark = feeder ? <Filler sentinel={feeder} where={source.name} state={state} /> : null;
  const api = useApi();
  const a = useSentinelActions();
  const [renaming, setRenaming] = useState(false);
  // Dragging its corner: the size it takes, live, while the pointer moves (it and its neighbours glide).
  const [sizing, setSizing] = useState<{ readonly w: TileWidth; readonly h: TileHeight }>();
  // Let go: the new size holds until the saved board comes back with it (no jump back and forth).
  const [kept, setKept] = useState<{ readonly w: TileWidth; readonly h: TileHeight; readonly was: string }>();
  // The size the board has saved: `tile` already carries a size the grid holds for it (`sized`),
  // and checking against that would flip each render (held, so it isn't saved, so let go, so held…).
  const board = d.tiles.find((x) => x.id === tile.id) ?? tile;
  const saved = `${board.width}:${board.height ?? 1}`;
  const size = sizing ?? (kept && kept.was === saved ? kept : { w: tile.width, h: tile.height ?? 1 });
  // The board makes room for it while its corner is dragged, and until the new size is saved.
  const resizing = sizing ?? (kept && kept.was === saved ? kept : undefined);
  useEffect(() => {
    onSize(tile.id, resizing ? { w: resizing.w, h: resizing.h } : undefined);
  }, [resizing?.w, resizing?.h]);
  // A desktop widget of this tile was clicked: the board scrolls to it and marks it for a moment.
  const [shown, setShown] = useState(false);
  const cellRef = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const on = (e: Event): void => {
      if ((e as CustomEvent<string>).detail !== tile.id) return;
      cellRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      setShown(true);
      setTimeout(() => setShown(false), 1600);
    };
    document.addEventListener(SHOW_TILE, on);
    return () => document.removeEventListener(SHOW_TILE, on);
  }, [tile.id]);
  const onRename = (): void => setRenaming(true);
  const cap = tileCaption(state, tile);
  const note = tileNote(cap.state);
  const compare = tileCompare(d, tile);
  const update = (patch: Args<'dashboard.updateTile'>[2]): void => void a.act(() => api.dashboard.updateTile(d.id, tile.id, patch));
  const sentinelId = tile.metric?.sentinelId ?? tile.metrics?.[0]?.sentinelId ?? tile.sentinelId ?? tile.step?.sentinelId;
  // The step it shows, in a pipeline you can change: the way back from a dashboard.
  const feeds = feeder && feeder.from?.edit !== false ? stepOfTile(tile, feeder) : undefined;
  const output = tile.kind === 'output' ? tileOutput(state, tile) : undefined;
  const menu: ActionItem[] = [
    { label: 'Rename…', icon: 'pencil', onSelect: () => onRename?.() },
    ...(tile.kind === 'divider'
      ? []
      : [
          { label: 'Width', icon: 'columns' as const, onSelect: noop, submenu: TILE_WIDTHS.map((w) => ({ label: WIDTH_WORDS[w], checked: tile.width === w, onSelect: () => update({ width: w }) })) },
          { label: 'Height', icon: 'rows' as const, onSelect: noop, submenu: [{ label: 'Normal', checked: tile.height !== 2, onSelect: () => update({ height: 1 }) }, { label: 'Tall', checked: tile.height === 2, onSelect: () => update({ height: 2 }) }] },
          ...(tile.kind === 'number' || tile.kind === 'series'
            ? [{ label: 'Compare', icon: 'clock' as const, onSelect: noop, submenu: [{ label: `As the dashboard (${COMPARE_WORDS[d.compare]})`, checked: !tile.compare, onSelect: () => update({ compare: null }) }, ...COMPARE.map((c) => ({ label: `Pin: ${COMPARE_LABEL[c]}`, checked: tile.compare === c, onSelect: () => update({ compare: c }) }))] }]
            : []),
          ...(tile.kind === 'series' ? [{ label: 'Draw as', icon: 'chartLine' as const, onSelect: noop, submenu: CHART_TILE_KINDS.map((k) => ({ label: k === 'line' ? 'Lines' : k === 'area' ? 'Areas' : 'Bars', checked: (tile.chart ?? 'line') === k, onSelect: () => update({ chart: k }) })) }] : []),
          ...(tile.kind === 'output' ? [{ label: 'Show as', icon: 'eye' as const, onSelect: noop, submenu: OUTPUT_SHOWS.map((k) => ({ label: SHOW_WORDS[k], checked: (tile.show ?? 'auto') === k, onSelect: () => update({ show: k }) })) }] : []),
          ...(tile.kind === 'text' ? [{ label: 'Shows', icon: 'eye' as const, onSelect: noop, submenu: [{ label: 'Its last headline', checked: tile.text !== 'report', onSelect: () => update({ text: 'headline' }) }, { label: 'Its last report', checked: tile.text === 'report', onSelect: () => update({ text: 'report' }) }] }] : []),
          ...(output?.runId ? [{ label: 'Open the Run', icon: 'arrowRight' as const, separate: true, onSelect: () => a.openRun(output.runId) }] : []),
          ...(sentinelId && cap.state !== 'gone' ? [{ label: feeds ? `Open Its Step, “${feeds.name}”` : 'Open Its Sentinel', icon: 'sentinel' as const, ...(output?.runId ? {} : { separate: true }), onSelect: () => (feeds && goToStep(sentinelId, feeds.id), a.open(sentinelId)) }] : []),
        ]),
    // Desktop widgets are macOS's (WidgetKit): only a Mac offers them.
    ...(tile.kind === 'divider' || keyPlatform() !== 'mac'
      ? []
      : [
          {
            label: 'Add to Desktop…',
            icon: 'laptop' as const,
            hint: 'As a macOS widget that updates when its sentinel runs',
            separate: true,
            onSelect: () =>
              openSheet({
                kind: 'confirm',
                title: `Put “${cap.title}” on your desktop`,
                message: `Right-click your desktop and choose Edit Widgets, search for Beluga, and drag Board tile where you want it (small, medium or large). Then right-click the widget, choose Edit “Board tile”, and pick “${cap.title}” (${d.name}). It updates each time its sentinel runs, and clicking it opens this board. macOS doesn’t let an app place a widget itself.`,
                confirm: 'Got It',
                run: noop,
              }),
          },
        ]),
    ...(source?.id
      ? [
          {
            label: 'Tint',
            icon: 'palette' as const,
            hint: `For every tile from ${source.name}`,
            separate: true,
            onSelect: noop,
            submenu: [
              { label: 'From its icon', checked: tintChoiceOf(source.id) === 'auto', onSelect: () => setTintChoice(source.id!, 'auto') },
              ...TINTS.map((t) => ({ label: t.label, swatch: t.color, checked: tintChoiceOf(source.id!) === t.id, onSelect: () => setTintChoice(source.id!, t.id) })),
              { label: 'None', checked: tintChoiceOf(source.id) === 'none', onSelect: () => setTintChoice(source.id!, 'none') },
            ],
          },
        ]
      : []),
    { label: 'Remove Tile', danger: true, separate: true, onSelect: () => void a.act(() => api.dashboard.removeTile(d.id, tile.id)) },
  ];
  /**
   * An edge or the corner, dragged: a frame follows the pointer to the pixel, while the tile takes
   * the nearest size there is (1, 2, 3, 4 or 6 of 6 columns; normal or tall) and the others make
   * room. Saved when you let go. Escape puts it back as it was.
   */
  const resize = (how: 'x' | 'y' | 'xy') => (e: React.PointerEvent<HTMLElement>): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const cell = e.currentTarget.closest<HTMLElement>('[data-tile]');
    const grid = cell?.parentElement;
    if (!cell || !grid) return;
    const box = cell.getBoundingClientRect();
    const column = (grid.getBoundingClientRect().width + GAP) / GRID_COLUMNS;
    const from: TileSize = { w: tile.width, h: tile.height ?? 1 };
    let to = from;
    const move = (ev: PointerEvent): void => {
      const width = how === 'y' ? box.width : Math.max(column * 0.7, ev.clientX - box.left);
      const height = how === 'x' ? box.height : Math.max(80, ev.clientY - box.top);
      if (frame.current) Object.assign(frame.current.style, { width: `${width}px`, height: `${height}px` });
      const tall = from.h === 2 ? height > box.height * 0.7 : height > box.height * 1.4;
      const next = { w: how === 'y' ? from.w : snapWidth((width + GAP) / column), h: how === 'x' ? from.h : tall ? 2 : 1 } as const;
      if (next.w === to.w && next.h === to.h) return;
      to = next;
      setSizing(to);
    };
    const stop = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('keydown', key);
      delete document.documentElement.dataset.dragging;
      setSizing(undefined);
    };
    const up = (): void => {
      stop();
      if (to.w === from.w && to.h === from.h) return;
      setKept({ ...to, was: saved });
      update({ width: to.w, height: to.h });
    };
    const key = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      stop();
    };
    document.documentElement.dataset.dragging = `resize-${how}`;
    setSizing(from);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
    window.addEventListener('keydown', key);
  };
  const handles = movable ? (
    <>
      <span className={n.edgeX} data-resize="" onPointerDown={resize('x')} aria-hidden="true" />
      <span className={n.edgeY} data-resize="" onPointerDown={resize('y')} aria-hidden="true" />
      <span className={n.resize} data-resize="" onPointerDown={resize('xy')} role="separator" aria-label={`Resize ${cap.title || 'this tile'}: drag the corner`} title="Drag to resize">
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M9 3.5 3.5 9M9 7 7 9" />
        </svg>
      </span>
      {sizing ? (
        <span ref={frame} className={n.frame} aria-hidden="true">
          <span className={n.sizing}>
            {WIDTH_WORDS[sizing.w].replace(/ \(.*\)$/, '')}
            {sizing.h === 2 ? ' · tall' : ''}
          </span>
        </span>
      ) : null}
    </>
  ) : null;
  /** The keyboard's way: the arrows with Option move it a cell, with Shift they size it. */
  const onKey = (e: React.KeyboardEvent<HTMLElement>): void => {
    if (!movable || e.target !== e.currentTarget) return;
    const [dx, dy] = e.key === 'ArrowLeft' ? [-1, 0] : e.key === 'ArrowRight' ? [1, 0] : e.key === 'ArrowUp' ? [0, -1] : e.key === 'ArrowDown' ? [0, 1] : [0, 0];
    if (!dx && !dy) return;
    if (e.altKey) onStep(tile.id, dx, dy);
    else if (e.shiftKey && tile.kind !== 'divider') {
      const width = TILE_WIDTHS[Math.max(0, Math.min(TILE_WIDTHS.length - 1, TILE_WIDTHS.indexOf(tile.width) + dx))]!;
      const height = dy ? (dy > 0 ? 2 : 1) : (tile.height ?? 1);
      if (width !== tile.width || height !== (tile.height ?? 1)) update({ width, height });
    } else return;
    e.preventDefault();
  };
  const own = { 'data-tile': tile.id, 'data-movable': movable ? '' : undefined, 'data-lifted': lifted || undefined, role: 'listitem', tabIndex: movable ? 0 : undefined, onKeyDown: onKey } as const;
  const more = (
    <ActionsDropdown items={menu}>
      <IconButton size="small" icon="more" label={`More for ${cap.title || 'this tile'}`} className={n.cellMore} />
    </ActionsDropdown>
  );
  if (tile.kind === 'divider') {
    return (
      <div {...own} className={n.cell} data-kind="divider" style={place}>
        <div className={n.divider}>
          {renaming ? <TitleInput title={tile.title ?? ''} done={(title) => (setRenaming(false), title !== (tile.title ?? '') && update({ title }))} /> : <span className={n.dividerTitle}>{tile.title || 'Divider'}</span>}
        </div>
        <div className={n.dividerMore}>{more}</div>
      </div>
    );
  }
  // A number tile has no head: its label is where the title is renamed.
  const titleInput = renaming ? <TitleInput title={tile.title ?? cap.title} done={(title) => (setRenaming(false), title !== (tile.title ?? cap.title) && update({ title }))} /> : null;
  const head = (
    <div className={n.cellHead}>
      {mark}
      {titleInput ?? <span className={n.cellTitle}>{cap.title}</span>}
      {cap.from && tile.kind !== 'text' && cap.from !== cap.title ? <span className={n.cellFrom}>{cap.from}</span> : null}
      {note ? <span className={n.note}>{note}</span> : tile.compare && tile.kind !== 'number' ? <span className={n.note}>{COMPARE_WORDS[tile.compare]}</span> : null}
      {more}
    </div>
  );
  return (
    <div ref={cellRef} {...own} className={n.cell} data-shown={shown || undefined} data-kind={tile.kind} data-w={size.w} data-h={size.h} data-sizing={sizing ? '' : undefined} data-state={cap.state} data-tinted={!tint ? undefined : source?.id && tintChoiceOf(source.id) !== 'auto' ? 'picked' : ''} aria-label={cap.title} style={{ ...place, ...(tint ? ({ '--tint': tint } as React.CSSProperties) : {}) }}>
      {tile.kind === 'number' ? null : head}
      <div className={n.cellBody}>
        <TileBody d={d} tile={tile} state={state} compare={compare} note={note} lead={tile.kind === 'number' ? mark : null} more={tile.kind === 'number' ? more : null} titleInput={tile.kind === 'number' ? titleInput : null} />
      </div>
      {handles}
    </div>
  );
});

/** Who fills it: its small face; a click opens its chat. */
function Filler({ sentinel, where, state }: { sentinel: Sentinel; where: string; state: SentinelState }) {
  const a = useSentinelActions();
  const me = botOf(sentinel);
  const last = lastRunOf(state, sentinel.id);
  return (
    <Tip label={`${me.name} fills it: ${sentinel.name} · ${where}${last?.endedAt ? ` · ${ago(last.endedAt)}` : ''}`}>
      <button type="button" className={n.filler} aria-label={`Filled by ${me.name}, ${sentinel.name}`} onClick={() => a.open(sentinel.id)}>
        <Creature bot={me} mood={sentinel.paused ? 'asleep' : last?.state === 'failed' ? 'sorry' : 'idle'} size={24} still />
      </button>
    </Tip>
  );
}

function TileBody({ d, tile, state, compare, note, lead, more, titleInput }: { d: Dashboard; tile: Tile; state: SentinelState; compare: Compare; note: string | undefined; lead?: React.ReactNode; more: React.ReactNode; titleInput?: React.ReactNode }) {
  const a = useSentinelActions();
  if (tile.kind === 'number') {
    const m = metricOf(state, tile.metric);
    if (!m)
      return (
        <div className={n.waiting}>
          {titleInput ?? <span className={n.cellTitle}>{tileCaption(state, tile).title}</span>}
          <span className={n.quiet}>{note ?? 'gone'}</span>
          {more}
        </div>
      );
    return <NumberFit m={m} compare={compare} title={tileCaption(state, tile).title} note={note} lead={lead} more={more} titleInput={titleInput} onRun={(runId) => a.openRun(runId)} />;
  }
  const tall = tile.height === 2;
  if (tile.kind === 'series') {
    const ms = tileMetrics(state, tile);
    if (!ms.length) return <div className={n.quiet}>{note ?? 'gone'}</div>;
    const height = (tile.width === 1 ? 140 : 200) + (tall ? 200 : 0);
    // A series metric draws its latest array; numbers draw their points over time.
    if (ms[0]!.kind === 'series') return <SeriesChart metric={ms[0]!} kind={tile.chart ?? 'bar'} height={height} />;
    return <MetricChart series={ms} kind={tile.chart ?? 'line'} height={height} onRun={(runId) => a.openRun(runId)} />;
  }
  if (tile.kind === 'table') {
    const m = metricOf(state, tile.metric);
    if (!m?.rows) return <div className={n.quiet}>{note ?? 'gone'}</div>;
    return <RowsTable metric={m} pageSize={tall ? 14 : 6} {...(tile.columns ? { columns: tile.columns } : {})} />;
  }
  if (tile.kind === 'output') return <OutputTile tile={tile} state={state} note={note} />;
  return <TextTile tile={tile} state={state} />;
}

/**
 * A number that fits its tile: the value, its change and a sparkline when small; given more room
 * (taller or wider), its points over time fill the rest and the sparkline steps aside. The value
 * grows with the tile.
 */
function NumberFit({ m, compare, title, note, lead, more, titleInput, onRun }: { m: MetricSeries; compare: Compare; title: string; note: string | undefined; lead?: React.ReactNode; more: React.ReactNode; titleInput?: React.ReactNode; onRun: (runId: string) => void }) {
  const [filled, setFilled] = useState(false);
  const series = useMemo(() => [m], [m]);
  return (
    <div className={n.numberFit} data-look={filled ? 'chart' : 'number'}>
      <NumberTile w={numberWords(m, compare, title)} spark={!filled} lead={lead} label={titleInput} {...(note ? { note } : {})}>
        {more}
      </NumberTile>
      <FillChart series={series} onRun={onRun} onFit={setFilled} />
    </div>
  );
}

/** A tile's title, renamed in place (empty: its metric's or step's name again). */
function TitleInput({ title, done }: { title: string; done: (title: string) => void }) {
  const [text, setText] = useState(title);
  return (
    <input
      className={n.tileTitleInput}
      value={text}
      aria-label="Tile title"
      autoFocus
      maxLength={80}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => done(text.trim())}
      onKeyDown={(e) => {
        if (e.key === 'Enter') done(text.trim());
        if (e.key === 'Escape') done(title);
      }}
    />
  );
}

/**
 * A step's export, always the latest run's: what Claude wrote (the chat's Markdown), a service's
 * answer (the chat's JSON tree, or a table when it's a list), or plain text; with when it came and a
 * link to that run.
 */
function OutputTile({ tile, state, note }: { tile: Tile; state: SentinelState; note: string | undefined }) {
  const a = useSentinelActions();
  const o = tileOutput(state, tile);
  if (!o) return <div className={n.quiet}>{note ?? 'No output yet: it shows after its step runs'}</div>;
  const look = outputLook(o, tile.show);
  let body: React.ReactNode;
  if (look === 'table') {
    let rows: Array<Record<string, unknown>> | undefined;
    try {
      rows = outputRows(JSON.parse(o.text));
    } catch {
      rows = undefined;
    }
    body = rows ? <RowsTable metric={outputTable(rows)} pageSize={tile.height === 2 ? 14 : 6} /> : <pre className={n.outputText}>{o.text}</pre>;
  } else if (look === 'tree') body = <Markdown text={jsonFence(o.text)} />;
  else if (look === 'markdown') body = <Markdown text={o.text} tasks />;
  else body = <pre className={n.outputText}>{o.text}</pre>;
  return (
    <div className={n.output} data-look={look}>
      <div className={n.outputBody}>{body}</div>
      <div className={n.outputFoot}>
        {o.at ? <span>{ago(o.at)}</span> : null}
        {o.cut ? <span>· shortened: the run has all of it</span> : null}
        {o.runId ? (
          <button type="button" className={n.outputRun} onClick={() => a.openRun(o.runId)}>
            Open the run
            <Icon name="arrowRight" size={10} />
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** A sentinel's last headline, or its last report (the chat's Markdown). */
function TextTile({ tile, state }: { tile: Tile; state: SentinelState }) {
  const api = useApi();
  const last = useMemo(() => [...state.runs].reverse().find((r) => r.sentinelId === tile.sentinelId && r.endedAt), [state.runs, tile.sentinelId]);
  const [report, setReport] = useState<string>();
  useEffect(() => {
    if (tile.text !== 'report' || !last) return;
    let alive = true;
    api.sentinel.runGet(last.id).then(
      (r) => alive && setReport(r.report),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [api, tile.text, last?.id]);
  if (tileStateIn(state, tile) === 'gone') return <div className={n.quiet}>gone</div>;
  if (tileStateIn(state, tile) === 'draft') return <div className={n.quiet}>A draft: it runs once you turn it on</div>;
  if (!last) return <div className={n.quiet}>No runs yet</div>;
  return (
    <div className={n.text}>
      {tile.text === 'report' && report ? <Markdown text={report} tasks /> : <p style={{ margin: 0 }}>{last.headline || 'It ran'}</p>}
      <div style={{ marginTop: 6, fontSize: 11.5, color: 'var(--text-3)' }}>{ago(last.endedAt ?? last.startedAt)}</div>
    </div>
  );
}
