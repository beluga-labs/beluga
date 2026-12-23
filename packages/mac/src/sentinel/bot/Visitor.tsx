import { useEffect, useMemo, useRef, useState } from 'react';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { dndActive } from '@beluga/shared/quiet.js';
import { IconButton } from '../../components/ui.js';
import { useApp } from '../../lib/beluga.js';
import { useWindowActive } from '../../lib/window-active.js';
import { useSentinelActions } from '../use-sentinel.js';
import { Answers, ThoughtLine } from './BotMessage.js';
import { Creature } from './Creature.js';
import { Found } from './Found.js';
import { useSpeaksUp } from './speak.js';
import { type Visit, amongThem, nextVisit } from './visits.js';
import s from './visitor.module.css';

/**
 * One of them comes by (docs/sentinel-bots.md, Alive): it swims into the corner of the window,
 * wherever you are, says one line with what it is about, and takes a tap for an answer. One at a
 * time. With nobody there to see it, it waits until you are back; during Do Not Disturb it stays
 * away. What you don't answer is still in its chat and in Needs You.
 */
const NEWS_MS = 9_000;
const ASK_MS = 45_000;
const LEAVE_MS = 850;
const BETWEEN_MS = 1_400;
const BEEN = 'sentinel.visits';
const KEPT = 200;

const readBeen = (): string[] => {
  try {
    const got = JSON.parse(localStorage.getItem(BEEN) ?? '[]') as unknown;
    return Array.isArray(got) ? got.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

export function Visitor() {
  // The ones with a voice say what is new, whoever comes by.
  useSpeaksUp();
  const [been, setBeen] = useState<ReadonlySet<string>>(() => new Set(readBeen()));
  const [since] = useState(Date.now);
  const [visit, setVisit] = useState<Visit>();
  const [leaving, setLeaving] = useState(false);
  const here = useWindowActive();
  const quiet = useApp((st) => dndActive(st.prefs.notify) || Boolean(st.network.self && (st.network.self.appearOffline || st.network.self.presence.state === 'dnd')));
  const log = useApp((st) => st.log);
  const sentinel = useApp((st) => st.sentinel);
  const view = useApp((st) => st.view);
  const next = useMemo(() => (visit || quiet || !sentinel.enabled ? undefined : nextVisit({ log, sentinel, view }, been, since, Date.now())), [visit, quiet, log, sentinel, view, been, since]);
  // It comes a moment after there is something, once somebody is here to see it.
  useEffect(() => {
    if (!next || !here || visit) return;
    const t = setTimeout(() => {
      const now = [...been, next.key].slice(-KEPT);
      setBeen(new Set(now));
      try {
        localStorage.setItem(BEEN, JSON.stringify(now));
      } catch {
        // Not kept: it may come by once more after a restart.
      }
      setVisit(next);
    }, BETWEEN_MS);
    return () => clearTimeout(t);
  }, [next?.key, here, Boolean(visit)]);
  // Gone from the window: the next one may come.
  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(() => {
      setVisit(undefined);
      setLeaving(false);
    }, LEAVE_MS);
    return () => clearTimeout(t);
  }, [leaving]);
  return visit ? <Comes key={visit.key} visit={visit} leaving={leaving} here={here} leave={() => setLeaving(true)} /> : null;
}

function Comes({ visit, leaving, here, leave }: { visit: Visit; leaving: boolean; here: boolean; leave: () => void }) {
  const a = useSentinelActions();
  const item = useApp((st) => st.sentinel.items.find((x) => x.id === visit.sentinelId));
  const open = useApp((st) => st.sentinel.chats?.chats.find((c) => c.sentinelId === visit.sentinelId)?.ask?.id);
  const theirs = useApp((st) => amongThem(st.view));
  const [held, setHeld] = useState(false);
  const goes = useRef(leave);
  goes.current = leave;
  // It stays while you point at it, or look at another window.
  useEffect(() => {
    if (held || leaving || !here) return;
    const t = setTimeout(() => goes.current(), visit.askId ? ASK_MS : NEWS_MS);
    return () => clearTimeout(t);
  }, [held, leaving, here]);
  // Answered (here, in its chat or on the phone), deleted, or you went to where they all are: nothing more to say here.
  const settled = !item || theirs || (visit.askId !== undefined && open !== visit.askId);
  useEffect(() => {
    if (settled) goes.current();
  }, [settled]);
  if (!item) return null;
  const me = botOf(item);
  return (
    <aside className={s.visitor} data-leaving={leaving || undefined} data-testid="sentinel-visit" aria-label={`${me.name} came by`} onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)}>
      <div
        className={s.says}
        role="status"
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('button')) return;
          a.open(item.id);
        }}
      >
        <header className={s.head}>
          <strong>{me.name}</strong>
          <span>{item.name}</span>
          <IconButton size="small" icon="x" label={`Bye, ${me.name}`} onClick={leave} />
        </header>
        {visit.thought ? <ThoughtLine text={visit.thought} /> : null}
        <p className={s.words}>{visit.text}</p>
        <Found item={item} {...(visit.runId ? { runId: visit.runId } : {})} {...(visit.metric ? { metric: visit.metric } : {})} most={2} />
        {visit.askId ? <Answers sentinel={item} askId={visit.askId} /> : null}
      </div>
      <button type="button" className={s.body} aria-label={`Open ${me.name}`} onClick={() => a.open(item.id)}>
        <Creature bot={me} mood={leaving ? 'working' : visit.askId ? 'asking' : 'happy'} size={122} />
      </button>
    </aside>
  );
}
