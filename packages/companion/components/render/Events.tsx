import { Check, TriangleAlert, X } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import Svg, { G, Line, Path } from 'react-native-svg';
import { type Column, type EventMark, type EventMetrics, type EventPlan, type EventTone, type PlannedEvent, type Row, type View as ViewSpec, eventWords, isFeed, layoutEvents, planEvents, showsMark, timesWidth } from '../../lib/render';
import { color, ink, tint, type } from '../../lib/theme';
import { haptic, Press, T } from '../ui';

/**
 * An events view on the phone: the Mac's own plan and layout (src/shared/render/events-model.ts)
 * with the phone's pieces. Lanes side by side with time running down, sideways when they don't
 * fit; tap an event for all of its words and to follow its arrows. One lane is a plain history.
 */

const METRICS: EventMetrics = { char: 7, noteChar: 6.2, line: 17, noteLine: 15, gap: 28, minLane: 104 };
const MARK: Record<EventMark, typeof Check> = { ok: Check, fail: X, warn: TriangleAlert };

function toneColors(tone: EventTone): { readonly fill: string; readonly line: string } {
  return tone === 'neutral' ? { fill: color.bg, line: color.hairlineStrong } : { fill: tint[tone], line: ink[tone] };
}

function Mark({ event, size }: { readonly event: PlannedEvent; readonly size: number }) {
  if (!event.mark || !showsMark(event)) return null;
  const Icon = MARK[event.mark];
  return <Icon size={size} color={toneColors(event.tone).line} />;
}

export function EventsView({ view, rows, columns }: { readonly view: ViewSpec; readonly rows: readonly Row[]; readonly columns: readonly Column[] }) {
  const plan = useMemo(() => planEvents(view, rows, columns), [view, rows, columns]);
  if (!plan) {
    return (
      <T v="callout" style={{ paddingHorizontal: 14, paddingVertical: 8 }}>
        No events to show.
      </T>
    );
  }
  return isFeed(plan) ? <Feed plan={plan} /> : <Lanes plan={plan} />;
}

function Lanes({ plan }: { readonly plan: EventPlan }) {
  const [space, setSpace] = useState(0);
  const [picked, setPicked] = useState<number | undefined>();
  const at = useMemo(() => layoutEvents(plan, Math.max(space, 1), METRICS), [plan, space]);
  const chosen = picked === undefined ? undefined : plan.events[picked];
  return (
    <View onLayout={(e) => setSpace(e.nativeEvent.layout.width)}>
      {space ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View style={{ width: at.width }}>
            <View style={{ height: 30, borderBottomWidth: 1, borderBottomColor: color.hairline }}>
              {plan.lanes.map((name, i) => (
                <Text key={name} numberOfLines={1} style={{ ...type.caption, position: 'absolute', top: 6, left: at.lanes[i]! - at.laneWidth / 2, width: at.laneWidth, paddingHorizontal: 6, textAlign: 'center', fontWeight: '700', color: color.text }}>
                  {name || 'Other'}
                </Text>
              ))}
            </View>
            <View style={{ height: at.height }}>
              {at.lanes.map((x, i) => (
                <View key={i} pointerEvents="none" style={{ position: 'absolute', left: x, top: 0, bottom: 0, width: 1, backgroundColor: color.hairlineStrong }} />
              ))}
              <View pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0 }}>
                <Svg width={at.width} height={at.height}>
                  {at.lines.map((l, i) => {
                    const on = picked !== undefined && l.events.includes(picked);
                    const c = l.failed ? color.error : on ? color.text : color.text3;
                    return (
                      <G key={i} stroke={c} strokeWidth={on ? 2 : 1.25} strokeLinecap="round" strokeLinejoin="round" fill="none">
                        <Line x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} {...(l.kind === 'reply' ? { strokeDasharray: '4 4' } : {})} />
                        <Path d={l.head} fill={l.kind === 'async' ? 'none' : c} />
                      </G>
                    );
                  })}
                </Svg>
              </View>
              {plan.rows.map((r, i) => {
                const row = at.rows[i]!;
                if (r.section !== undefined) return <Section key={i} words={r.section} top={row.y} height={row.h} />;
                return r.label ? (
                  <View key={i} pointerEvents="none" style={{ position: 'absolute', left: 12, top: row.y, height: row.h, justifyContent: 'center' }}>
                    <Text style={{ ...type.caption, fontSize: 11, color: color.text3 }}>{r.label}</Text>
                  </View>
                ) : null;
              })}
              {plan.events.map((e) => (
                <EventMarkup key={e.index} plan={plan} event={e} box={at.boxes[e.index]!} on={picked === e.index} onPress={() => (haptic.tap(), setPicked(picked === e.index ? undefined : e.index))} />
              ))}
            </View>
          </View>
        </ScrollView>
      ) : null}
      {chosen ? (
        <View style={{ marginHorizontal: 12, marginTop: 8, paddingHorizontal: 12, paddingVertical: 9, borderRadius: 12, backgroundColor: color.sunken, gap: 2 }}>
          <T v="callout" c={color.text} style={{ fontWeight: '700' }}>
            {eventWords(plan, chosen)}
          </T>
          {chosen.note ? <T v="caption">{chosen.note}</T> : null}
        </View>
      ) : null}
    </View>
  );
}

function Section({ words, top, height }: { readonly words: string; readonly top: number; readonly height: number }) {
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top, height, justifyContent: 'center', alignItems: 'flex-start', paddingLeft: 10 }}>
      <View style={{ position: 'absolute', left: 0, right: 0, top: height / 2, height: 1, backgroundColor: color.hairlineStrong }} />
      {words ? (
        <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6, backgroundColor: color.card, borderWidth: 1, borderColor: color.hairlineStrong }}>
          <Text style={{ ...type.caption, fontSize: 11, fontWeight: '700', color: color.text2 }}>{words}</Text>
        </View>
      ) : null}
    </View>
  );
}

interface EventMarkupProps {
  readonly plan: EventPlan;
  readonly event: PlannedEvent;
  readonly box: ReturnType<typeof layoutEvents>['boxes'][number];
  readonly on: boolean;
  readonly onPress: () => void;
}

function EventMarkup({ plan, event: e, box: b, on, onPress }: EventMarkupProps) {
  const message = e.to.length > 0;
  const c = toneColors(e.kind === 'note' ? 'butter' : e.tone);
  const look = message ? { justifyContent: 'space-between' as const } : { justifyContent: 'center' as const, paddingHorizontal: 9, borderRadius: 8, borderWidth: on ? 1.5 : 1, borderColor: on ? color.text : c.line, backgroundColor: color.card, overflow: 'hidden' as const };
  return (
    <Press haptics={false} scaleTo={0.98} onPress={onPress} accessibilityLabel={eventWords(plan, e)} style={{ position: 'absolute', left: b.x, top: b.y, width: b.w, height: b.h, ...look }}>
      {/* The pastels are see-through: over the card's own color, so lanes and arrows stay behind. */}
      {message || e.kind === 'arrival' ? null : <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: c.fill }} />}
      <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 4 }}>
        <Mark event={e} size={12} />
        <Text numberOfLines={b.lines} style={{ ...type.caption, fontSize: 12.5, lineHeight: METRICS.line, flexShrink: 1, textAlign: 'center', color: color.text, ...(message ? { backgroundColor: color.card } : {}) }}>
          {e.text}
        </Text>
      </View>
      {e.note ? (
        <Text numberOfLines={b.noteLines} style={{ ...type.caption, fontSize: 11, lineHeight: METRICS.noteLine, textAlign: 'center', color: color.text2 }}>
          {e.note}
        </Text>
      ) : null}
    </Press>
  );
}

function Feed({ plan }: { readonly plan: EventPlan }) {
  const byRow = new Map(plan.events.map((e) => [e.row, e]));
  const times = timesWidth(plan, 6.6);
  return (
    <View style={{ paddingHorizontal: 14, paddingTop: 4 }}>
      {plan.rows.map((r, i) => {
        if (r.section !== undefined) {
          return r.section ? (
            <T key={i} v="caption" style={{ fontWeight: '700', paddingBottom: 8 }}>
              {r.section}
            </T>
          ) : null;
        }
        const e = byRow.get(i);
        if (!e) return null;
        const c = toneColors(e.tone);
        const last = i === plan.rows.length - 1;
        return (
          <View key={i} accessible accessibilityLabel={eventWords(plan, e)} style={{ flexDirection: 'row', gap: 10 }}>
            {times ? <Text style={{ ...type.caption, fontSize: 11, width: times, paddingTop: 2, textAlign: 'right', color: color.text3 }}>{r.label ?? ''}</Text> : null}
            <View style={{ width: 20, alignItems: 'center' }}>
              {last ? null : <View style={{ position: 'absolute', top: 10, bottom: -10, width: 1, backgroundColor: color.hairlineStrong }} />}
              <View style={{ marginTop: e.mark ? 0 : 5, width: e.mark ? 20 : 10, height: e.mark ? 20 : 10, borderRadius: 10, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', backgroundColor: e.mark ? color.card : e.tone === 'neutral' ? color.text3 : c.line }}>
                {e.mark ? <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: c.fill }} /> : null}
                <Mark event={e} size={11} />
              </View>
            </View>
            <View style={{ flex: 1, paddingBottom: last ? 0 : 12 }}>
              <T v="callout" c={color.text}>
                {e.text}
              </T>
              {e.note || (e.status && e.mark !== 'ok') ? <T v="caption">{[e.mark === 'ok' ? undefined : e.status, e.note].filter(Boolean).join(' · ')}</T> : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}
