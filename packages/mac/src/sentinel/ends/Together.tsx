import { useMemo, useState } from 'react';
import type { LooseEnd } from '@beluga/core/sentinel/ends.js';
import type { SentinelState } from '@beluga/core/sentinel/model.js';
import { AWAY_MS, groupsOf, sinceYou } from '@beluga/core/sentinel/pod-sense.js';
import { Icon, type IconName } from '../../components/Icon.js';
import { End } from './End.js';
import s from './ends.module.css';

const SHOWN = 3;
const SEEN = 'sentinel.pod.seen';

/** When you looked at the pod last, before this visit (none: the first time), and that you look now. */
function lastLook(): number | undefined {
  try {
    const was = Number(localStorage.getItem(SEEN)) || undefined;
    localStorage.setItem(SEEN, String(Date.now()));
    return was;
  } catch {
    return undefined;
  }
}
/** While you are here, you see it: leaving counts from now. */
export function sawPod(): void {
  try {
    localStorage.setItem(SEEN, String(Date.now()));
  } catch {
    // Not kept: it says once more what happened.
  }
}

const some = (n: number, one: string, more: string): string => (n === 1 ? one : `${n} ${more}`);

/** What the pod did while you were away, in three lines at most; and what is open, the most pressing first. */
export function Together({ state, now }: { state: SentinelState; now: number }) {
  const [since] = useState(lastLook);
  const [all, setAll] = useState(false);
  const pod = state.pod;
  const groups = useMemo(() => groupsOf(pod?.ends, pod?.joined ?? [], now), [pod, now]);
  const back = since !== undefined && Date.now() - since > AWAY_MS ? sinceYou(pod?.ends, since, now) : undefined;
  const itemOf = (e: LooseEnd) => state.items.find((x) => x.id === e.sentinelId);
  if (!pod || (!groups.length && !back)) return null;
  const lines: ReadonlyArray<{ readonly icon: IconName; readonly text: string }> = back
    ? [
        ...(back.handled.length ? [{ icon: 'check' as const, text: `Settled without you: ${some(back.handled.length, back.handled[0]!.title, 'things')}` }] : []),
        ...(back.found.length ? [{ icon: 'eye' as const, text: `New: ${some(back.found.length, back.found[0]!.title, 'things')}` }] : []),
        ...(back.waits.length ? [{ icon: 'hand' as const, text: `${back.waits.length === 1 ? 'One waits' : `${back.waits.length} wait`} for you` }] : []),
      ]
    : [];
  return (
    <section className={s.together} aria-label="What is open">
      {back ? (
        <div className={s.back} role="status">
          {lines.length ? (
            lines.map((l) => (
              <span key={l.icon}>
                <Icon name={l.icon} size={13} />
                {l.text}
              </span>
            ))
          ) : (
            <span>
              <Icon name="check" size={13} />
              All quiet since you were here
            </span>
          )}
        </div>
      ) : null}
      {groups.length ? (
        <div className={s.list}>
          <header>
            <h2>Loose ends</h2>
            <span>{groups.reduce((n, g) => n + g.ends.length, 0)}</span>
          </header>
          {groups.slice(0, all ? undefined : SHOWN).map((g, i) => (
            <div key={g.ends[0]!.id} className={s.group} data-several={g.ends.length > 1 || undefined}>
              {g.ends.length > 1 ? <p className={s.say}>{g.say ?? 'These belong together'}</p> : null}
              <ul>
                {g.ends.map((e, n) => {
                  const item = itemOf(e);
                  return item ? <End key={e.id} e={e} item={item} lead={i === 0 && n === 0} /> : null;
                })}
              </ul>
            </div>
          ))}
          {groups.length > SHOWN ? (
            <button type="button" className={s.more} aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? 'Fewer' : 'Show All'}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
