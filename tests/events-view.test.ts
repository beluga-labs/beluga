import { describe, expect, it } from 'vitest';
import { parseView, readView } from '../src/shared/view-spec.js';
import { type EventMetrics, layoutEvents, linesFor, planEvents } from '../src/shared/render/events-model.js';
import { mermaidToSpec } from '../src/shared/render/mermaid.js';

const METRICS: EventMetrics = { char: 6.5, noteChar: 5.7, line: 16, noteLine: 14, gap: 40, minLane: 132 };
const planOf = (spec: unknown) => {
  const r = readView(spec);
  if (!r.ok) throw new Error(r.error);
  return { ...r, plan: planEvents(r.view, r.view.rows, r.view.columns)! };
};

describe('reading an events view', () => {
  it('takes "timeline" as a gantt with dates, as events without', () => {
    const type = (spec: unknown): string | undefined => {
      const r = readView(spec);
      return r.ok ? r.view.type : undefined;
    };
    expect(type({ type: 'timeline', data: [{ task: 'Build', start: '2027-01-04', end: '2027-01-06' }] })).toBe('gantt');
    expect(type({ type: 'timeline', data: [{ lane: 'P0', event: 'W(x)2' }] })).toBe('events');
    expect(type({ type: 'chart', chart: 'timeline', data: [{ task: 'Build', start: '2027-01-04' }] })).toBe('gantt');
  });

  it('says what is wrong: no words, an arrow from nowhere, a block half written', () => {
    expect(readView({ type: 'events', data: [{ lane: 'P0', step: 1 }] })).toMatchObject({ ok: false, error: expect.stringContaining('"event"') });
    expect(planOf({ type: 'events', data: [{ lane: 'P0', event: 'x arrives', from: 'w9' }] }).warnings[0]).toContain('"w9"');
    expect(parseView('{"type": "events", "data": [{"lane": "P0", "ev', 'events')).toMatchObject({ ok: false, incomplete: true });
  });
});

describe('the plan', () => {
  it('orders by step, puts one step side by side, and links an arrival to its write', () => {
    const { plan } = planOf({
      type: 'events',
      lanes: ['P0', 'P1', 'P2'],
      data: [
        { lane: 'P0', event: 'W(x)2', id: 'a', step: 1 },
        { lane: 'P0', event: 'R(x)4', step: 3 },
        { lane: 'P1', event: 'W(y)1', step: 1 },
        { lane: 'P2', event: 'x=2 arrives', from: 'a', step: 2 },
      ],
    });
    expect(plan.events.map((e) => [e.text, e.row])).toEqual([['W(x)2', 0], ['W(y)1', 0], ['x=2 arrives', 1], ['R(x)4', 2]]);
    expect(plan.arrows).toEqual([{ from: 0, to: 2 }]);
    expect(plan.events[2]!.kind).toBe('arrival');
  });

  it('never puts two events of one lane in one place', () => {
    const { plan } = planOf({ type: 'events', data: [{ lane: 'A', event: 'one', step: 1 }, { lane: 'A', event: 'two', step: 1 }, { lane: 'B', event: 'three', step: 1 }] });
    expect(plan.events.map((e) => e.row)).toEqual([0, 1, 0]);
  });
});

describe('the layout', () => {
  it('keeps rows apart, fits the width, and draws a slow message as a long arrow', () => {
    const { plan } = planOf({
      type: 'events',
      data: [
        { lane: 'P0', event: 'send', id: 's' },
        { lane: 'P1', event: 'a long event that needs more than one line of words here' },
        { lane: 'P1', event: 'arrives', from: 's' },
      ],
    });
    const at = layoutEvents(plan, 600, METRICS);
    expect(at.width).toBe(600);
    at.rows.slice(1).forEach((r, i) => expect(r.y).toBeGreaterThanOrEqual(at.rows[i]!.y + at.rows[i]!.h));
    const arrow = at.lines[0]!;
    expect(arrow.x1).toBe(at.boxes[0]!.x + at.boxes[0]!.w);
    expect(arrow.y2 - arrow.y1).toBeGreaterThan(at.boxes[1]!.h);
    expect(layoutEvents(plan, 100, METRICS).width).toBe(264);
  });

  it('counts wrapped lines', () => {
    expect([linesFor('short', 10, 3), linesFor('two words here', 9, 3), linesFor('abcdefghijklmno', 5, 2)]).toEqual([1, 2, 2]);
  });
});

describe('a mermaid sequence diagram', () => {
  it('becomes events: lanes in order, messages, replies, lost ones, notes and parts', () => {
    const spec = mermaidToSpec(`sequenceDiagram
    title Pay
    actor U as User
    participant A as API
    participant D as Store
    U->>A: pay
    Note over A,D: one charge per id
    alt first time
      A-)D: save
      A-->>U: 200
    else retry
      A-xU: gone
    end
    A->>A: log`)!;
    expect(spec.kind).toBe('view');
    const { plan, view } = planOf(spec.spec);
    expect([view.title, plan.lanes]).toEqual(['Pay', ['User', 'API', 'Store']]);
    expect(plan.events.map((e) => [e.text, e.kind, e.lane, e.to, e.mark])).toEqual([
      ['pay', 'message', 0, [1], undefined],
      ['one charge per id', 'note', 1, [], undefined],
      ['save', 'async', 1, [2], undefined],
      ['200', 'reply', 1, [0], undefined],
      ['gone', 'message', 1, [0], 'fail'],
      ['log', 'event', 1, [], undefined],
    ]);
    expect(plan.rows.filter((r) => r.section !== undefined).map((r) => r.section)).toEqual(['If first time', 'Else retry', '']);
  });
});
