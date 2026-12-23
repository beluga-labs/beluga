import type { Access, Sentinel, SentinelPatch } from '@beluga/core/sentinel/model.js';
import { accessRank } from '@beluga/core/sentinel/model.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { Creature } from '../bot/Creature.js';
import { useSentinelActions } from '../use-sentinel.js';
import s from './inside.module.css';

const STOPS: ReadonlyArray<{ readonly value: Access; readonly label: string; readonly may: string }> = [
  { value: 'look', label: 'Near the shore', may: 'I look around and tell you what I see. I never change anything.' },
  { value: 'work', label: 'Out in the bay', may: 'I can also change code in a copy, start worktrees and chats, and open pull requests. You see it before it’s in.' },
  { value: 'ship', label: 'The open sea', may: 'I can finish the job too: merge when the checks pass and you said yes.' },
];

/** What it may do, as how far out it swims: drag it nowhere, just pick a place in the water. */
export function Depth({ item, save }: { item: Sentinel; save: (patch: SentinelPatch) => void }) {
  const a = useSentinelActions();
  const at = STOPS.findIndex((x) => x.value === item.access);
  const alone = item.access === 'ship' && item.steps.some((x) => x.kind === 'merge' && !x.require.approval);
  const go = (access: Access): void => {
    if (access === item.access) return;
    // Closer in than its steps need: say which one, before it is refused.
    if (accessRank(access) < accessRank(item.access)) {
      const needs = item.steps.find((st) => (st.kind === 'merge' && access !== 'ship') || ((st.kind === 'pr' || (st.kind === 'claude' && st.where === 'worktree')) && access === 'look'));
      if (needs) return void a.act(() => Promise.reject(new Error(`“${needs.name}” needs to go further out than that: remove that step first`)));
    }
    save({ access });
  };
  return (
    <section className={s.block} aria-label="How far I go">
      <h3 className={s.title}>How far I go</h3>
      <div className={s.sea} data-at={at} role="radiogroup" aria-label="How far it may go">
        <span className={s.surface} aria-hidden="true">
          <svg viewBox="0 0 400 12" preserveAspectRatio="none">
            <path d="M0 7C25 1 45 1 66 6S110 12 133 7 178 1 200 6 245 12 267 7 312 1 333 6 378 12 400 6V12H0Z" />
          </svg>
        </span>
        <span className={s.swimmer} aria-hidden="true" data-perk>
          <Creature bot={botOf(item)} mood={item.paused ? 'asleep' : 'idle'} size={82} still />
        </span>
        {STOPS.map((x) => (
          <button key={x.value} type="button" role="radio" aria-checked={x.value === item.access} aria-label={`${x.label}: ${x.may}`} className={s.stop} onClick={() => go(x.value)}>
            <span>{x.label}</span>
          </button>
        ))}
      </div>
      <p className={s.may}>{alone ? 'I can finish the job by myself: I merge as soon as the checks pass.' : STOPS[at]?.may}</p>
    </section>
  );
}
