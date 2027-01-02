import { type CSSProperties, useMemo, useState } from 'react';
import type { View } from '@beluga/shared/view-spec.js';
import { type EventMark, type EventMetrics, type EventPlan, type PlannedEvent, eventWords, isFeed, layoutEvents, planEvents, showsMark, timesWidth } from '@beluga/shared/render/events-model.js';
import { Icon, type IconName } from '../Icon.js';
import { cx } from '../ui.js';
import type { ViewData } from './use-view-data.js';
import { useHoverTip } from './HoverTip.js';
import { useWidth } from './use-width.js';
import v from './views.module.css';

/**
 * An events view (a timeline of what happened, in order): a lane per process or person, time
 * running down, an arrow for each thing that travelled from one to another (steep when it was
 * slow). Point at an event to follow its arrows. With one lane it reads as a plain history.
 */

const METRICS: EventMetrics = { char: 6.2, noteChar: 5.6, line: 16, noteLine: 14, gap: 40, minLane: 132 };
const MARK: Record<EventMark, IconName> = { ok: 'check', fail: 'x', warn: 'alert' };
/** Past this many steps the card scrolls. */
const SCROLL_OVER = 16;

interface HoverProps {
  readonly onMouseEnter: (e: React.MouseEvent) => void;
  readonly onMouseLeave: () => void;
}

export function EventsView({ view, data, full }: { view: View; data: ViewData; full: boolean }) {
  const plan = useMemo(() => planEvents(view, data.rows, data.columns), [view, data.rows, data.columns]);
  const [on, setOn] = useState<number | undefined>();
  const { show, hide, tip } = useHoverTip();
  if (!plan) return <div className={v.empty}>{data.loading ? 'Loading…' : 'No events to show'}</div>;
  const hover = (e: PlannedEvent): HoverProps => ({
    onMouseEnter: (ev) => {
      setOn(e.index);
      if (e.note || e.status || e.text.length > 24) show(ev.currentTarget, <Tip plan={plan} event={e} />);
    },
    onMouseLeave: () => {
      setOn(undefined);
      hide();
    },
  });
  return (
    <div className={cx(v.events, !full && plan.rows.length > SCROLL_OVER && v.eventsScroll)} onScroll={hide}>
      {isFeed(plan) ? <Feed plan={plan} /> : <Lanes plan={plan} on={on} hover={hover} />}
      {tip}
    </div>
  );
}

function Tip({ plan, event: e }: { plan: EventPlan; event: PlannedEvent }) {
  const where = e.to.length ? `${plan.lanes[e.lane]} → ${e.to.map((t) => plan.lanes[t]).join(', ')}` : plan.lanes[e.lane];
  return (
    <>
      <div className={v.tipHead}>{[where, e.time].filter(Boolean).join(' · ')}</div>
      <div className={v.eventTipText}>{e.text}</div>
      {e.note ? <div className={v.eventTipNote}>{e.note}</div> : null}
      {e.status ? (
        <div className={v.tipRow}>
          <span className={v.tipName}>Status</span>
          <span className={v.tipValue}>{e.status}</span>
        </div>
      ) : null}
    </>
  );
}

function Mark({ event }: { event: PlannedEvent }) {
  return event.mark && showsMark(event) ? (
    <span className={v.eventMark}>
      <Icon name={MARK[event.mark]} size={12} />
    </span>
  ) : null;
}

function Lanes({ plan, on, hover }: { plan: EventPlan; on: number | undefined; hover: (e: PlannedEvent) => HoverProps }) {
  const [ref, width] = useWidth<HTMLDivElement>(640);
  const at = useMemo(() => layoutEvents(plan, width, METRICS), [plan, width]);
  return (
    <div ref={ref}>
      <div style={{ width: at.width }}>
        <div className={v.eventLanes} aria-hidden="true">
          {plan.lanes.map((name, i) => (
            <span key={name} className={v.eventLane} style={{ left: at.lanes[i]! - at.laneWidth / 2, width: at.laneWidth }} title={name}>
              {name || 'Other'}
            </span>
          ))}
        </div>
        <div className={v.eventBoard} style={{ height: at.height }} role="list">
          {at.lanes.map((x, i) => (
            <span key={i} className={v.eventLine} style={{ left: x }} aria-hidden="true" />
          ))}
          <svg className={v.eventArrows} width={at.width} height={at.height} aria-hidden="true">
            {at.lines.map((l, i) => (
              <g key={i} data-kind={l.kind} data-failed={l.failed || undefined} data-on={on !== undefined && l.events.includes(on) ? true : undefined}>
                <line x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} />
                <path d={l.head} />
              </g>
            ))}
          </svg>
          {plan.rows.map((r, i) =>
            r.section !== undefined ? (
              <div key={i} className={v.eventSection} style={{ top: at.rows[i]!.y, height: at.rows[i]!.h }}>
                {r.section ? <span>{r.section}</span> : null}
              </div>
            ) : r.label ? (
              <span key={i} className={v.eventTime} style={{ top: at.rows[i]!.y, height: at.rows[i]!.h, width: at.gutter }}>
                {r.label}
              </span>
            ) : null,
          )}
          {plan.events.map((e) => {
            const b = at.boxes[e.index]!;
            return (
              <div
                key={e.index}
                role="listitem"
                aria-label={eventWords(plan, e)}
                className={e.to.length ? v.eventMessage : v.eventBox}
                data-kind={e.kind}
                data-tone={e.tone}
                style={{ left: b.x, top: b.y, width: b.w, height: b.h, '--lines': b.lines, '--note-lines': b.noteLines } as CSSProperties}
                {...hover(e)}
              >
                <span className={v.eventHead}>
                  <Mark event={e} />
                  <span className={v.eventText}>{e.text}</span>
                </span>
                {e.note ? <span className={v.eventNote}>{e.note}</span> : null}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function Feed({ plan }: { plan: EventPlan }) {
  const times = timesWidth(plan, 6.4);
  const byRow = new Map(plan.events.map((e) => [e.row, e]));
  return (
    <ol className={v.feed}>
      {plan.rows.map((r, i) => {
        if (r.section !== undefined) {
          return r.section ? (
            <li key={i} className={v.feedSection}>
              {r.section}
            </li>
          ) : null;
        }
        const e = byRow.get(i);
        if (!e) return null;
        return (
          <li key={i} className={v.feedItem} data-tone={e.tone}>
            {times ? <span className={v.feedTime} style={{ width: times }}>{r.label}</span> : null}
            <span className={v.feedDot}>{e.mark ? <Icon name={MARK[e.mark]} size={10} /> : null}</span>
            <span className={v.feedWords}>
              <span className={v.feedText}>{e.text}</span>
              {e.status && e.mark !== 'ok' ? <span className={v.feedStatus}>{e.status}</span> : null}
              {e.note ? <span className={v.feedNote}>{e.note}</span> : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
