import { useState } from 'react';
import { LEARNED_AT_MOST, LEARNED_MAX, type Initiative, type Sentinel, type SentinelPatch } from '@beluga/core/sentinel/model.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { IconButton } from '../../components/ui.js';
import s from './inside.module.css';

const WAYS: ReadonlyArray<{ readonly value: Initiative; readonly label: string; readonly means: string }> = [
  { value: 'tell', label: 'Only tell you', means: 'I say what I see, and leave the rest to you.' },
  { value: 'suggest', label: 'Suggest something', means: 'I say what I see and what I could do about it. You tap what you want.' },
  { value: 'act', label: 'Look into it at once', means: 'I start looking by myself, once a day at most, and come back with what I found. I change nothing until you say so.' },
];

/** How it is with you: what it does when it notices something, and what it learned about you (yours to add to and take back). */
export function Knows({ item, save }: { item: Sentinel; save: (patch: SentinelPatch) => void }) {
  const [draft, setDraft] = useState('');
  const how = botOf(item).initiative ?? 'suggest';
  const learned = item.learned ?? [];
  const add = (): void => {
    const line = draft.trim();
    if (!line) return;
    save({ learned: [...learned, line] });
    setDraft('');
  };
  return (
    <section className={s.block} aria-label="You and me">
      <h3 className={s.title}>When I notice something</h3>
      <div className={s.pills} role="radiogroup" aria-label="When I notice something">
        {WAYS.map((w) => (
          <button key={w.value} type="button" role="radio" aria-checked={w.value === how} className={s.pill} data-on={w.value === how ? '' : undefined} onClick={() => save({ bot: { initiative: w.value } })}>
            {w.label}
          </button>
        ))}
      </div>
      <p className={s.may}>{WAYS.find((w) => w.value === how)?.means}</p>
      <h3 className={s.title} data-next="">
        What I know about you
      </h3>
      {learned.length ? (
        <ul className={s.knows}>
          {learned.map((line) => (
            <li key={line}>
              <span>{line}</span>
              <IconButton size="small" icon="x" label={`Forget “${line}”`} onClick={() => save({ learned: learned.filter((l) => l !== line) })} />
            </li>
          ))}
        </ul>
      ) : null}
      {learned.length < LEARNED_AT_MOST ? (
        <form
          className={s.teach}
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <input value={draft} maxLength={LEARNED_MAX} aria-label="Something to remember about you" placeholder={learned.length ? 'Something else to remember…' : 'Keep it short on Fridays…'} onChange={(e) => setDraft(e.target.value)} />
          {draft.trim() ? (
            <button type="submit" className={s.pill} data-on="">
              Remember
            </button>
          ) : null}
        </form>
      ) : null}
      <p className={s.quiet}>{learned.length ? 'I pick these up in our chat, too.' : 'Tell me how you like things, here or in our chat, and I’ll keep to it.'}</p>
    </section>
  );
}
