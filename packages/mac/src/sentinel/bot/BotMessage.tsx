import { memo, useLayoutEffect, useRef, useState } from 'react';
import type { LogItem } from '@beluga/core/store.js';
import { botOf, sentinelOfBotChannel } from '@beluga/core/sentinel/bot.js';
import type { RunSummary, Sentinel, Thought } from '@beluga/core/sentinel/model.js';
import { Icon } from '../../components/Icon.js';
import { Button } from '../../components/ui.js';
import { Markdown } from '../../chat/Markdown.js';
import { useApp } from '../../lib/beluga.js';
import { durationText } from '../sentinel-model.js';
import { useSentinelActions } from '../use-sentinel.js';
import { CoveredMark } from '../CoveredMark.js';
import { CreatureFace } from './Creature.js';
import { Found } from './Found.js';
import { HowIDidIt, HowIThought } from './How.js';
import c from '../../chat/chat.module.css';
import s from './bot.module.css';

/**
 * What a sentinel wrote in its own chat by itself (core/sentinel/bot-voice.ts): hello, what a run
 * found (with the run one click away, and Merge when it waits for you), or a question with its
 * answers as buttons.
 */
type Said = Extract<LogItem, { type: 'chat' }>;

const time = (ts: number): string => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const day = (ts: number): string => (new Date(ts).toDateString() === new Date().toDateString() ? time(ts) : `${new Date(ts).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}, ${time(ts)}`);

export const BotMessage = memo(function BotMessage({ item }: { item: Said }) {
  const sentinel = useApp((st) => sentinelOfBotChannel(st.sentinel.items, item.channel));
  const thought = useApp((st) => (item.bot?.thoughtId ? st.sentinel.chats?.chats.find((x) => x.channel === item.channel)?.mind?.thoughts.find((t) => t.id === item.bot!.thoughtId) : undefined));
  const [why, setWhy] = useState(false);
  const run = useApp((st) => (item.bot?.runId ? st.sentinel.runs.find((r) => r.id === item.bot!.runId) : undefined));
  if (!sentinel) return null;
  const me = botOf(sentinel);
  const mood = item.bot?.kind === 'ask' ? 'asking' : run?.state === 'failed' ? 'sorry' : run?.state === 'needs-you' ? 'asking' : 'idle';
  return (
    <div className={`${c.message} ${c.agent}`} data-bot-message={item.bot?.kind}>
      <div className={c.gutter}>
        <span className={s.face}>
          <CreatureFace bot={me} mood={mood} size={30} />
        </span>
      </div>
      <div className={c.body}>
        <div className={c.meta}>
          <span className={c.author}>{me.name}</span>
          <span className={c.time}>{day(item.ts)}</span>
          <CoveredMark run={run} />
        </div>
        {item.bot?.thought ? <ThoughtLine text={item.bot.thought} {...(thought ? { open: why, onOpen: () => setWhy(!why) } : {})} /> : null}
        {thought && why && !run ? <HowIThought thought={thought} when={day(item.ts)} /> : null}
        <Folded>
          <Markdown text={item.text} tasks />
        </Folded>
        {item.bot?.kind === 'run' || item.bot?.metric ? <Found item={sentinel} {...(item.bot.runId ? { runId: item.bot.runId } : {})} {...(item.bot.metric ? { metric: item.bot.metric } : {})} /> : null}
        {item.bot?.kind === 'ask' ? <Answers sentinel={sentinel} askId={item.bot.askId} /> : null}
        {run && (item.bot?.kind === 'run' || item.bot?.thoughtId) ? <RunFoot item={sentinel} run={run} when={day(item.ts)} after={thought} open={why} onOpen={setWhy} /> : null}
      </div>
    </div>
  );
});

/** Why it says this now: the thought that led to it, small, over its words. `onOpen`: how it got to it is a click away. */
export function ThoughtLine({ text, open, onOpen }: { text: string; open?: boolean; onOpen?: () => void }) {
  return (
    <p className={s.thought}>
      <i aria-hidden="true" />
      {onOpen ? (
        <button type="button" aria-expanded={open} title={open ? 'Fold it away' : 'How I got there'} onClick={onOpen}>
          {text}
          <Icon name={open ? 'chevronDown' : 'chevronRight'} size={9} />
        </button>
      ) : (
        text
      )}
    </p>
  );
}

/** A long report shows its first lines, the rest a click away. */
function Folded({ children }: { children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (el && !open) setLong(el.scrollHeight > el.clientHeight + 24);
  }, [children, open]);
  return (
    <>
      <div ref={box} className={s.said} data-folded={!open || undefined}>
        {children}
      </div>
      {long || open ? (
        <button type="button" className={s.link} aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Show Less' : 'Show All of It'}
        </button>
      ) : null}
    </>
  );
}

function RunFoot({ item, run, when, after, open, onOpen }: { item: Sentinel; run: RunSummary; when: string; after: Thought | undefined; open: boolean; onOpen: (open: boolean) => void }) {
  const a = useSentinelActions();
  const took = run.endedAt ? durationText(run.endedAt - run.startedAt) : undefined;
  return (
    <>
      {run.state === 'needs-you' ? (
        <div className={s.answers}>
          <Button size="small" variant="merge" icon="merge" onClick={() => void a.act(() => a.api.decide(run.id, 'merge'), run.pr ? `Merged #${run.pr.number}` : 'Merged')}>
            Merge
          </Button>
          <Button size="small" onClick={() => void a.act(() => a.api.decide(run.id, 'skip'), run.pr ? `#${run.pr.number} stays open` : 'Not now')}>
            Not Now
          </Button>
        </div>
      ) : null}
      <div className={s.foot}>
        <button type="button" className={s.link} aria-expanded={open} onClick={() => onOpen(!open)}>
          {run.state === 'failed' ? 'What Happened' : 'How I Did It'}
          <Icon name={open ? 'chevronDown' : 'chevronRight'} size={10} />
        </button>
        {took ? <span>{took}</span> : null}
        {run.pr ? <span>#{run.pr.number}</span> : null}
        {run.tasks.length ? <span>{run.tasks.length === 1 ? '1 task' : `${run.tasks.length} tasks`}</span> : null}
      </div>
      {open ? <HowIDidIt item={item} run={run} when={when} after={after} /> : null}
    </>
  );
}

/** The answers, while the question is open; once it is, nothing (what you said is the next message). */
export function Answers({ sentinel, askId, small }: { sentinel: Sentinel; askId: string | undefined; small?: boolean }) {
  const a = useSentinelActions();
  const [sent, setSent] = useState(false);
  const ask = useApp((st) => st.sentinel.chats?.chats.find((x) => x.sentinelId === sentinel.id)?.ask);
  if (!ask || ask.id !== askId) return null;
  const answer = (choice: string): void => {
    setSent(true);
    void a.act(() => a.api.answer(sentinel.id, ask.id, choice)).finally(() => setSent(false));
  };
  return (
    <div className={s.answers} role="group" aria-label={ask.text}>
      {ask.choices.map((choice, i) => (
        <Button key={choice} size="small" variant={i === 0 && !small ? 'primary' : 'plain'} disabled={sent} onClick={(e: React.MouseEvent) => (e.stopPropagation(), answer(choice))}>
          {choice}
        </Button>
      ))}
    </div>
  );
}
