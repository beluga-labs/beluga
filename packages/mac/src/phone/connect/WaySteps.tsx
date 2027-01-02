import type { WayStep, WayView } from '@beluga/shared/web-connect.js';
import { STEP_WORDS, aboutWords, clockWords, megabytes, troubleWords } from '@beluga/shared/web-connect-words.js';
import { DotMatrix } from '../../components/DotMatrix.js';
import { Icon } from '../../components/Icon.js';
import { Button, cx } from '../../components/ui.js';
import { useClock } from '../../lib/window-active.js';
import s from './connect.module.css';

/** One line of what happens: done with a tick, the one going on alive, the ones to come quiet. */
export interface StepLine {
  readonly key: string;
  readonly text: string;
  readonly state: 'done' | 'now' | 'later';
  /** Under it, while it goes on. */
  readonly note?: string | undefined;
  /** At its end: how long it has taken, or took. */
  readonly time?: string | undefined;
}

export function StepList({ lines, label }: { readonly lines: readonly StepLine[]; readonly label: string }) {
  return (
    <ol className={s.steps} aria-label={label}>
      {lines.map((l) => (
        <li key={l.key} className={cx(s.step, s[l.state])} {...(l.state === 'now' ? { 'aria-current': 'step' as const } : {})}>
          <span className={s.mark} aria-hidden="true">
            {l.state === 'done' ? <Icon name="check" size={12} /> : l.state === 'now' ? <DotMatrix size={16} /> : <i />}
          </span>
          <span className={s.stepText}>
            <span>{l.text}</span>
            {l.note ? <span className={s.note}>{l.note}</span> : null}
          </span>
          {l.time ? <span className={s.time}>{l.time}</span> : null}
        </li>
      ))}
    </ol>
  );
}

/** What a way in goes through, in order; the tool only the time it's fetched. */
const ORDER: Readonly<Record<WayView['way'], readonly WayStep[]>> = { public: ['tunnel', 'name'], funnel: ['serve'], tailscale: ['serve'] };

/** Opening a way in, as lines. Before its first word, the first step is about to begin. */
export function wayLines(way: WayView | undefined, now: number): StepLine[] {
  const order = [...(way?.steps.some((x) => x.step === 'tool') ? (['tool'] as const) : []), ...ORDER[way?.way ?? 'public']];
  const seen = new Map(way?.steps.map((x) => [x.step, x]));
  const first = order.find((x) => !seen.get(x)?.endedAt);
  return order.map((step) => {
    const at = seen.get(step);
    if (at?.endedAt) return { key: step, text: STEP_WORDS[step], state: 'done', time: clockWords(at.endedAt - at.startedAt) };
    if (way?.trouble || !at) return { key: step, text: STEP_WORDS[step], state: step === first ? 'now' : 'later' };
    const took = now - at.startedAt;
    const usually = took > at.usualMs * 2 + 4_000 ? 'Slower than usual. It’s still going.' : `Usually ${aboutWords(at.usualMs)}`;
    return { key: step, text: STEP_WORDS[step], state: 'now', note: `${way?.tries ? `${way.tries}${way.tries === 2 ? 'nd' : way.tries === 3 ? 'rd' : 'th'} try. ` : ''}${step === 'tool' && way?.bytes ? `${megabytes(way.bytes)} so far. ` : ''}${usually}`, time: clockWords(took) };
  });
}

/** It didn't work: what, that it goes on by itself, and the one thing to do once it has tried a few times. */
export function Trouble({ trouble, now, onNow }: { readonly trouble: NonNullable<WayView['trouble']>; readonly now: number; readonly onNow?: () => void }) {
  const { said, toDo } = troubleWords(trouble);
  const left = trouble.nextAt - now;
  return (
    <div className={s.trouble} role="status">
      <span>
        {said}
        {trouble.why !== 'offline' && left > 0 ? ` In ${clockWords(left + 999)}.` : ''}
      </span>
      {toDo ? <span className={s.toDo}>{toDo}</span> : null}
      {onNow && trouble.why !== 'offline' ? (
        <Button size="small" onClick={onNow}>
          Try Now
        </Button>
      ) : null}
    </div>
  );
}

/** A way in being opened from Settings › Web access: the same steps, in place of a word. */
export function OpeningWay({ way }: { readonly way: WayView }) {
  const now = useClock(true, 1000);
  return (
    <div className={s.inSettings}>
      <StepList lines={wayLines(way, now)} label="Opening a way in" />
      {way.trouble ? <Trouble trouble={way.trouble} now={now} /> : null}
    </div>
  );
}
