import { useMemo } from 'react';
import { type Tile, metricOf, tileDays, tileMetrics, tileParts } from '@beluga/core/sentinel/dashboard-model.js';
import { formatMetric } from '@beluga/core/sentinel/metrics.js';
import { type Sentinel, type SentinelState, firstLine, lastRunOf } from '@beluga/core/sentinel/model.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { CREATURE_TINTS, type CreatureTint } from '@beluga/shared/creature.js';
import { useDark } from '../../lib/use-dark.js';
import { useClock } from '../../lib/window-active.js';
import { ago } from '../../tasks/tasks-model.js';
import { AtAGlance } from '../bot/AtAGlance.js';
import { Answers } from '../bot/BotMessage.js';
import { Creature, CreatureFace, coatStyle, swatchOf } from '../bot/Creature.js';
import { RUNS_SHOWN, type Glance, glanceOf, splitSaid } from '../bot/glance.js';
import { useLastSaid, useMood } from '../bot/use-mood.js';
import { headlineOf, nextText } from '../sentinel-model.js';
import { useSentinelActions } from '../use-sentinel.js';
import s from './kinds.module.css';

/**
 * The tiles that are pictures (docs/sentinel.md §10): a goal's ring, shares, a ranking, a calendar,
 * how the runs went, a sentinel speaking, what comes next. Each reads at a glance, in the colours of
 * its board or of who fills it (--coat, --coat-line).
 */
interface KindProps {
  readonly tile: Tile;
  readonly state: SentinelState;
}
const Nothing = ({ children }: { children: string }) => <p className={s.nothing}>{children}</p>;

/** A number on its way: the ring closes, and past the goal it is full. */
export function Goal({ tile, state }: KindProps) {
  const m = metricOf(state, tile.metric);
  const now = m?.points.at(-1)?.value;
  if (!m || now === undefined || !tile.goal) return <Nothing>Waiting for its first number</Nothing>;
  const share = now / tile.goal;
  const left = tile.goal - now;
  return (
    <div className={s.goal} data-small={tile.width === 1 || undefined} data-there={share >= 1 || undefined}>
      <span className={s.ring}>
        <svg viewBox="0 0 100 100" aria-hidden="true">
          <circle cx="50" cy="50" r="42" />
          <circle cx="50" cy="50" r="42" pathLength={100} strokeDasharray={`${Math.max(1.5, Math.min(100, share * 100))} 100`} />
        </svg>
        <b>{Math.round(share * 100)}%</b>
      </span>
      <span className={s.goalWords}>
        <strong>{formatMetric(now, m.unit)}</strong>
        <small>{left > 0 ? `${formatMetric(left, m.unit)} to go` : 'There'}</small>
        <small>of {formatMetric(tile.goal, m.unit)}</small>
      </span>
    </div>
  );
}

/** Parts past this are one, the rest. */
const SLICES = 6;
/** Each part in a creature's colour, the board's own first. */
function useSlices(first: CreatureTint | undefined): (i: number) => { readonly body: string; readonly line: string } {
  const dark = useDark();
  return useMemo(() => {
    // An order that keeps neighbours apart: warm beside cool, light beside dark.
    const order: readonly CreatureTint[] = CREATURE_TINTS.filter((_, i) => i % 2 === 0).concat(CREATURE_TINTS.filter((_, i) => i % 2 === 1));
    const tints = first ? [first, ...order.filter((t) => t !== first)] : order;
    return (i) => {
      const c = swatchOf(tints[i % tints.length]!, dark) as { background: string; borderColor: string };
      return { body: c.background, line: c.borderColor };
    };
  }, [first, dark]);
}

const R = 38;
/** What makes up the whole: a ring, and each part named beside it. */
export function Share({ tile, state, tint }: KindProps & { tint: CreatureTint | undefined }) {
  const parts = tileParts(state, tile);
  const colour = useSlices(tint);
  const all = parts.reduce((n, p) => n + p.value, 0);
  if (!parts.length || all <= 0) return <Nothing>Nothing to share out yet</Nothing>;
  const unit = tileMetrics(state, tile)[0]?.unit ?? 'plain';
  const rest = parts.slice(SLICES - 1);
  const slices = parts.length > SLICES ? [...parts.slice(0, SLICES - 1), { label: `${rest.length} more`, value: rest.reduce((n, p) => n + p.value, 0) }] : parts;
  let from = 0;
  return (
    <div className={s.share}>
      <span className={s.pie}>
        <svg viewBox="0 0 100 100" aria-hidden="true">
          {slices.map((p, i) => {
            const size = (p.value / all) * 100;
            const at = from;
            from += size;
            // A hair of the card between two.
            return <circle key={p.label} cx="50" cy="50" r={R} pathLength={100} stroke={colour(i).body} strokeDasharray={`${Math.max(0.6, size - (slices.length > 1 ? 1.2 : 0))} 100`} strokeDashoffset={-at} />;
          })}
        </svg>
        <span>
          <strong>{formatMetric(all, unit)}</strong>
          <small>in all</small>
        </span>
      </span>
      <ul>
        {slices.map((p, i) => (
          <li key={p.label} title={formatMetric(p.value, unit)}>
            <i style={{ background: colour(i).body }} />
            <span>{p.label}</span>
            <b>{Math.round((p.value / all) * 100)}%</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The largest first, each as long as it is large. */
export function Rank({ tile, state }: KindProps) {
  const parts = tileParts(state, tile);
  if (!parts.length) return <Nothing>Nothing to rank yet</Nothing>;
  const unit = tileMetrics(state, tile)[0]?.unit ?? 'plain';
  const most = Math.max(...parts.map((p) => Math.abs(p.value))) || 1;
  return (
    <ol className={s.rank}>
      {parts.slice(0, tile.height === 2 ? 8 : 3).map((p) => (
        <li key={p.label}>
          <span>
            <i style={{ width: `${Math.max(3, (Math.abs(p.value) / most) * 100)}%` }} aria-hidden="true" />
            <em>{p.label}</em>
          </span>
          <b>{formatMetric(p.value, unit)}</b>
        </li>
      ))}
    </ol>
  );
}

const WEEKDAYS = ['Mon', '', 'Wed', '', 'Fri', '', ''];
/** A calendar, a square a day: the stronger the colour, the higher the number. */
export function Days({ tile, state }: KindProps) {
  const now = useClock(true, 300_000);
  const weeks = tile.width >= 6 ? 26 : tile.width >= 3 ? 14 : 9;
  const days = tileDays(state, tile, now, weeks);
  const m = metricOf(state, tile.metric);
  const values = days.flatMap((d) => (d.value === undefined ? [] : [d.value]));
  const low = Math.min(...values);
  const span = Math.max(...values) - low || 1;
  return (
    <div className={s.days} style={{ '--weeks': weeks } as React.CSSProperties}>
      <span className={s.weekdays} aria-hidden="true">
        {WEEKDAYS.map((d, i) => (
          <i key={i}>{d}</i>
        ))}
      </span>
      <div role="img" aria-label={`${values.length} days with something in the last ${weeks} weeks`}>
        {days.map((d) => (
          <i
            key={d.at}
            data-ahead={d.at > now ? '' : undefined}
            data-bad={d.bad ? '' : undefined}
            style={d.value === undefined ? undefined : ({ '--much': `${Math.round(28 + ((d.value - low) / span) * 72)}%` } as React.CSSProperties)}
            data-some={d.value === undefined ? undefined : ''}
            title={`${new Date(d.at).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}${d.value === undefined ? '' : `: ${m ? formatMetric(d.value, m.unit) : `${d.value} ${d.value === 1 ? 'run' : 'runs'}`}`}`}
          />
        ))}
      </div>
    </div>
  );
}

const runsOf = (state: SentinelState, x: Sentinel): Extract<Glance, { kind: 'runs' }> | undefined => {
  // Its runs whatever else it keeps: this tile is about how they went.
  const g = glanceOf({ runs: state.runs, live: {}, metrics: {} }, { ...x, trigger: { kind: 'schedule', every: 'day', at: '00:00', missed: 'skip' }, steps: x.steps.slice(0, 1) }, Date.now());
  return g?.kind === 'runs' ? g : undefined;
};

/** How the last runs of each went, a line each: one look says whether all is well. */
export function Status({ tile, state }: KindProps) {
  const a = useSentinelActions();
  const dark = useDark();
  const rows = state.items.filter((x) => !tile.sentinelId || x.id === tile.sentinelId).flatMap((x) => { const g = runsOf(state, x); return g ? [{ x, g }] : []; });
  if (!rows.length) return <Nothing>Nobody has run yet</Nothing>;
  const shown = rows.slice(0, 7);
  return (
    <div className={s.status}>
      {shown.map(({ x, g }) => {
        const ended = g.runs.filter((r) => r.tone === 'ok' || r.tone === 'error');
        const good = ended.filter((r) => r.tone === 'ok').length;
        return (
          <div key={x.id} style={coatStyle(botOf(x).tint, dark)}>
            <button type="button" onClick={() => a.open(x.id)}>
              <CreatureFace bot={botOf(x)} mood={x.paused ? 'asleep' : 'idle'} size={24} />
              <span>{x.name}</span>
            </button>
            <AtAGlance of={{ ...g, runs: g.runs.slice(-RUNS_SHOWN) }} onRun={a.openRun} />
            <b data-bad={ended.length && good < ended.length ? '' : undefined}>{ended.length ? `${Math.round((good / ended.length) * 100)}%` : '–'}</b>
          </div>
        );
      })}
      {rows.length > shown.length ? <small>and {rows.length - shown.length} more</small> : null}
    </div>
  );
}

/** A sentinel, here in person: what it said last, or what it asks, with the answers. */
export function Says({ item, state, small }: { item: Sentinel; state: SentinelState; small: boolean }) {
  const me = botOf(item);
  const mood = useMood(item);
  const said = useLastSaid(item.id);
  const last = lastRunOf(state, item.id);
  const ask = state.chats?.chats.find((c) => c.sentinelId === item.id)?.ask;
  const words = ask?.text ?? (said && !said.you ? firstLine(said.text, 280).replace(/[*_`]+/g, '') : last ? headlineOf(last) : 'I haven’t run yet.');
  const { main, rest } = splitSaid(words);
  const at = ask?.at ?? said?.at ?? last?.endedAt;
  return (
    <div className={s.says}>
      <Creature bot={me} mood={mood} size={small ? 92 : 118} />
      <div>
        {rest && ask ? <small>{rest}</small> : null}
        <p>{main}</p>
        {ask ? <Answers sentinel={item} askId={ask.id} size="small" /> : at ? <time>{ago(at)}</time> : null}
      </div>
    </div>
  );
}

/** Who runs next, soonest first. */
export function Next({ tile, state }: KindProps) {
  const now = useClock(true, 30_000);
  const a = useSentinelActions();
  const rows = state.items
    .flatMap((x) => (state.nextAt[x.id] !== undefined && !x.paused ? [{ x, at: state.nextAt[x.id]! }] : []))
    .sort((p, q) => p.at - q.at)
    .slice(0, tile.height === 2 ? 6 : 2);
  if (!rows.length) return <Nothing>Nobody has a time to run</Nothing>;
  return (
    <ol className={s.next}>
      {rows.map(({ x, at }) => (
        <li key={x.id}>
          <button type="button" onClick={() => a.open(x.id)}>
            <CreatureFace bot={botOf(x)} mood="idle" size={28} />
            <span>
              {botOf(x).name}
              <small>{x.name}</small>
            </span>
            <time>{nextText(at, now)}</time>
          </button>
        </li>
      ))}
    </ol>
  );
}
