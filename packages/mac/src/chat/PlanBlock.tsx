import { memo, useLayoutEffect, useRef, useState } from 'react';
import { Icon, type IconName } from '../components/Icon.js';
import { cx } from '../components/ui.js';
import { Markdown } from './Markdown.js';
import type { PlanItem } from './plan-model.js';
import s from './plan-block.module.css';

type PlanState = 'waiting' | 'approved' | 'changes';

const BADGE: Record<PlanState, { readonly label: string; readonly icon: IconName }> = {
  waiting: { label: 'Waiting for you', icon: 'clock' },
  approved: { label: 'Approved', icon: 'check' },
  changes: { label: 'Changes asked for', icon: 'pencil' },
};

interface PlanBlockProps {
  readonly plan: string;
  readonly state: PlanState;
  readonly title: string;
  /** What you asked to change (a plan you sent back). */
  readonly feedback?: string;
}

/**
 * An agent's plan in the chat, set apart from the messages around it: drawn in full while it
 * waits for you (you approve it on the card above the box), and kept afterwards as what you
 * approved or sent back. An answered plan shows its start, with Show all for the rest.
 */
export const PlanBlock = memo(function PlanBlock({ plan, state, title, feedback }: PlanBlockProps) {
  const body = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const clips = state !== 'waiting';
  const tall = useTaller(body, plan, clips && !open);
  const badge = BADGE[state];
  return (
    <section className={cx(s.block, s[state])} data-plan-block={state} aria-label={`${title}: ${badge.label}`}>
      <div className={s.card}>
        <header className={s.head}>
          <Icon name="wand" size={13} className={s.mark} />
          <span className={s.title}>{title}</span>
          <span className={s.badge}>
            <Icon name={badge.icon} size={11} />
            {badge.label}
          </span>
        </header>
        <div ref={body} className={cx(s.body, clips && !open && s.clipped, clips && !open && tall && s.faded, 'selectable')}>
          <Markdown text={plan} paths />
        </div>
        {feedback ? (
          <div className={s.feedback}>
            <span className={s.feedbackLabel}>You asked</span>
            <span className="selectable">{feedback}</span>
          </div>
        ) : null}
        {clips && (tall || open) ? (
          <button type="button" className={s.more} aria-expanded={open} onClick={() => setOpen(!open)}>
            <Icon name={open ? 'chevronUp' : 'chevronDown'} size={11} />
            {open ? 'Show less' : 'Show all'}
          </button>
        ) : null}
      </div>
    </section>
  );
});

/** A plan you answered, as the chat keeps it. */
export const AnsweredPlan = memo(function AnsweredPlan({ item }: { item: PlanItem }) {
  const m = item.plan;
  return <PlanBlock plan={m.plan} state={m.outcome} title="Plan" {...(m.feedback ? { feedback: m.feedback } : {})} />;
});

/** Whether the clipped body has more than it shows: measured while clipped, kept while open. */
function useTaller(ref: React.RefObject<HTMLElement | null>, text: string, clipped: boolean): boolean {
  const [tall, setTall] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !clipped) return;
    const measure = (): void => setTall(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    if (el.firstElementChild) watch.observe(el.firstElementChild);
    return () => watch.disconnect();
  }, [ref, text, clipped]);
  return tall;
}
