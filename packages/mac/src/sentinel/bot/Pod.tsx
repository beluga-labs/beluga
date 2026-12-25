import { useMemo } from 'react';
import { botChannel, botOf, isNewborn } from '@beluga/core/sentinel/bot.js';
import { CLAUDE_CHANGED, type RunSummary, type Sentinel, type SentinelState, firstLine, lastRunOf, scheduleSentence } from '@beluga/core/sentinel/model.js';
import { Icon } from '../../components/Icon.js';
import { ProjectIcon } from '../../components/ProjectIcon.js';
import { ActionsContext } from '../../components/SpecMenu.js';
import { Button, IconButton, Tip, cx } from '../../components/ui.js';
import { useApp } from '../../lib/beluga.js';
import { useDark } from '../../lib/use-dark.js';
import { ago } from '../../tasks/tasks-model.js';
import { PlaceTag, useShareItem } from '../place.js';
import { TRIGGER_ICON, headlineOf, needsOf, nextText, type Need } from '../sentinel-model.js';
import { projectsOf } from '../step-parts.js';
import { sentinelMenu, useSentinelActions } from '../use-sentinel.js';
import { Answers } from './BotMessage.js';
import { AtAGlance } from './AtAGlance.js';
import { Creature, coatStyle } from './Creature.js';
import { glanceOf, splitSaid } from './glance.js';
import { fitting, sharesOf, useWidth } from './rows.js';
import { useLastSaid, useMood } from './use-mood.js';
import s from './pod.module.css';

type Projects = ReadonlyArray<{ readonly id: string; readonly name: string }>;

/** The least a card can be wide, and the room between two. */
const BIG = 430;
const SMALL = 236;
const GAP = 12;
const FEW = 2;

/**
 * Every sentinel as itself. Who waits for you comes first and big, with what it asks and the answer
 * right there. The ones that are awake are small: a picture of what they do, and when they are next.
 * The sleeping ones are a line of faces. Every row is full, whatever the window's width.
 */
export function Pod({ items, state, now, projects }: { items: readonly Sentinel[]; state: SentinelState; now: number; projects: Projects }) {
  const { waiting, awake, asleep } = useMemo(() => {
    const needs = new Map(needsOf(state).map((n) => [n.sentinel.id, n]));
    const soon = (x: Sentinel): number => state.nextAt[x.id] ?? Infinity;
    const calls = (x: Sentinel): boolean => needs.has(x.id);
    const asleep = items.filter((x) => !calls(x) && x.paused);
    return {
      waiting: items.filter(calls).map((x) => ({ item: x, need: needs.get(x.id)! })),
      // One or two that sleep lie down among the others; more have rows of their own.
      awake: [...items.filter((x) => !calls(x) && !x.paused).sort((x, y) => soon(x) - soon(y)), ...(asleep.length <= FEW ? asleep : [])],
      asleep: asleep.length <= FEW ? [] : asleep,
    };
  }, [items, state]);
  const [box, width] = useWidth();
  const big = sharesOf(waiting.length, fitting(width, BIG, GAP));
  const small = sharesOf(awake.length, fitting(width, SMALL, GAP));
  const beds = sharesOf(asleep.length, fitting(width, SMALL, GAP));
  return (
    <div ref={box} className={s.pod}>
      {waiting.length ? (
        <div className={s.rows} role="list" aria-label="Needs you">
          {waiting.map(({ item, need }, i) => (
            <Waits key={item.id} item={item} need={need} state={state} now={now} share={big[i] ?? 1} />
          ))}
        </div>
      ) : null}
      {awake.length ? (
        <div className={s.rows} role="list" aria-label="Awake">
          {awake.map((item, i) => (
            <Awake key={item.id} item={item} state={state} now={now} projects={projects} share={small[i] ?? 1} />
          ))}
        </div>
      ) : null}
      {asleep.length ? (
        <div className={s.rows} role="list" aria-label="Asleep">
          {asleep.map((item, i) => (
            <Asleep key={item.id} item={item} state={state} share={beds[i] ?? 1} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** A card opens its chat, by a click or the keyboard; what is on it does its own thing. */
function Card({ item, state, need, share, className, children }: { item: Sentinel; state: SentinelState; need?: Need['kind']; share?: number; className: string | undefined; children: React.ReactNode }) {
  const a = useSentinelActions();
  const shares = useShareItem();
  const dark = useDark();
  const me = botOf(item);
  return (
    <ActionsContext items={() => sentinelMenu(item, lastRunOf(state, item.id), a, shares(item))}>
      <div
        role="listitem"
        tabIndex={0}
        className={cx(s.card, className)}
        style={{ ...coatStyle(me.tint, dark), ...(share ? ({ '--share': share } as React.CSSProperties) : {}) }}
        data-perk
        data-sentinel={item.id}
        data-need={need}
        data-alone={share === 1 || undefined}
        data-asleep={item.paused || undefined}
        aria-label={`${me.name}: ${item.name}`}
        onClick={() => a.open(item.id)}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            a.open(item.id);
          }
        }}
      >
        {children}
      </div>
    </ActionsContext>
  );
}

const Unread = ({ item }: { item: Sentinel }) => {
  const n = useApp((st) => st.unread[botChannel(item.id)] ?? 0);
  return n ? (
    <span className={s.unread} aria-label={`${n} new`}>
      {n > 9 ? '9+' : n}
    </span>
  ) : null;
};

/** One that waits for you: what it asks, large; why, small; what it is about, as a picture; and the answers. */
function Waits({ item, need, state, now, share }: { item: Sentinel; need: Need; state: SentinelState; now: number; share: number }) {
  const a = useSentinelActions();
  const me = botOf(item);
  const mood = useMood(item);
  const last = lastRunOf(state, item.id);
  const said = useOwnWords(item, last);
  const ask = need.kind === 'ask' ? need.ask : undefined;
  // It says itself why it stopped, when it looked into it.
  const { main, rest } = splitSaid(need.kind === 'failing' && said && said.at >= (last?.endedAt ?? 0) ? plainOf(said.text) : need.kind === 'draft' ? 'I’m ready. Look me over, and turn me on.' : need.detail);
  const review = need.kind === 'merge' ? need.run.steps.find((x) => x.state === 'running')?.why : undefined;
  // Only what helps to answer: the number it asks about, or how often it went wrong.
  const about = ask ? (ask.metric ? glanceOf(state, item, now, ask.metric) : undefined) : need.kind === 'failing' ? glanceOf(state, item, now) : undefined;
  const asks = /\?["”]?$/.test(main);
  const why = ask?.thought ?? rest;
  const at = ask?.at ?? (need.kind === 'merge' ? need.run.waitingSince : last?.endedAt);
  return (
    <Card item={item} state={state} need={need.kind} share={share} className={s.waits}>
      <Water />
      <span className={s.stage}>
        <Creature bot={me} mood={mood} size={share === 1 ? 172 : 148} />
        <Unread item={item} />
      </span>
      <div className={s.asks}>
        <span className={s.names}>
          <strong>{me.name}</strong>
          <span className={s.job}>{item.name}</span>
          <PlaceTag item={item} />
          {at ? <time>{ago(at, now)}</time> : null}
        </span>
        {/* What leads to a question comes before it; what adds to a statement, after. */}
        {why && asks ? <span className={s.why}>{why}</span> : null}
        <span className={s.main}>{main}</span>
        {why && !asks ? <span className={s.why}>{why}</span> : null}
        {review ? (
          <ul className={s.trail} aria-label="What is done">
            {[...item.steps.filter((_, i) => last?.steps[i]?.state === 'done').map((x) => x.name), review.replace(/ · .*$/, '')].map((x) => (
              <li key={x}>
                <Icon name="check" size={11} />
                {x}
              </li>
            ))}
          </ul>
        ) : null}
        {about ? <AtAGlance of={about} big onRun={a.openRun} /> : null}
        <Settle need={need} />
      </div>
    </Card>
  );
}

/** One at its job: what it brings back as a picture, when it is next, and the two things people do with it. */
function Awake({ item, state, now, projects, share }: { item: Sentinel; state: SentinelState; now: number; projects: Projects; share: number }) {
  const a = useSentinelActions();
  const me = botOf(item);
  const mood = useMood(item);
  const last = lastRunOf(state, item.id);
  const said = useOwnWords(item, last);
  const about = glanceOf(state, item, now);
  const thinking = state.thinking?.[item.id] !== undefined;
  const theirs = item.from?.edit === false;
  // A number says it all; else its last words, on a line or two.
  const words = isNewborn(item) ? 'What should I do for you?' : thinking ? 'Thinking…' : about && about.kind !== 'runs' && !(about.kind === 'bars' && said) ? undefined : said ? splitSaid(plainOf(said.text)).main : last ? headlineOf(last) : undefined;
  const works = projectsOf(item, projects).flatMap((id) => projects.find((p) => p.id === id) ?? []);
  const stop = (run: () => void) => (e: React.MouseEvent) => (e.stopPropagation(), run());
  return (
    <Card item={item} state={state} share={share} className={s.awake}>
      <span className={s.top}>
        <span className={s.small}>
          <Creature bot={me} mood={mood} size={66} />
          <Unread item={item} />
        </span>
        <span className={s.who}>
          <strong>{me.name}</strong>
          <span className={s.job}>{isNewborn(item) ? 'New' : item.name}</span>
        </span>
        <PlaceTag item={item} />
        {works.slice(0, 2).map((p) => (
          <Tip key={p.id} label={`Works in ${p.name}`}>
            <span className={s.project}>
              <ProjectIcon id={p.id} name={p.name} size={14} />
            </span>
          </Tip>
        ))}
      </span>
      <span className={s.shows}>
        {words ? <span className={s.words}>{words}</span> : null}
        {about ? <AtAGlance of={about} onRun={a.openRun} /> : null}
      </span>
      <span className={s.foot}>
        <Next item={item} state={state} now={now} />
        {theirs || isNewborn(item) ? null : item.paused ? (
          <Button size="small" onClick={stop(() => void a.setPaused(item, false))}>
            Wake
          </Button>
        ) : (
          <>
            <IconButton size="small" icon="play" label="Run Now" disabled={mood === 'working'} onClick={stop(() => void a.runNow(item))} />
            <IconButton size="small" icon="pause" label={`Let ${me.name} Sleep`} onClick={stop(() => void a.setPaused(item, true))} />
          </>
        )}
      </span>
    </Card>
  );
}

/** One that sleeps: its face and name. Point at it to wake it. */
function Asleep({ item, state, share }: { item: Sentinel; state: SentinelState; share: number }) {
  const a = useSentinelActions();
  const me = botOf(item);
  return (
    <Card item={item} state={state} share={share} className={s.bunk}>
      <Creature bot={me} mood="asleep" size={48} />
      <span className={s.who}>
        <strong>{me.name}</strong>
        <span className={s.job}>{item.name}</span>
      </span>
      {item.from?.edit === false ? null : (
        <Button size="small" onClick={(e: React.MouseEvent) => (e.stopPropagation(), void a.setPaused(item, false))}>
          Wake
        </Button>
      )}
    </Card>
  );
}

/** Its own last words, unless a run has found something since (one that only keeps a number says nothing in its chat). */
function useOwnWords(item: Sentinel, last: RunSummary | undefined): { readonly text: string; readonly at: number } | undefined {
  const said = useLastSaid(item.id);
  return said && !said.you && !(last?.endedAt && last.state === 'done' && last.endedAt > said.at + 60_000) ? said : undefined;
}

/** The first line of a message with its marks taken off. */
const plainOf = (text: string): string => firstLine(text, 280).replace(/[*_`]+/g, '');

/** When it is next: a ring that closes as the time comes, or what it waits for. */
function Next({ item, state, now }: { item: Sentinel; state: SentinelState; now: number }) {
  const next = state.nextAt[item.id];
  const last = lastRunOf(state, item.id);
  if (item.paused) return <span className={s.next}>Asleep</span>;
  if (next === undefined) {
    return (
      <span className={s.next}>
        <Icon name={TRIGGER_ICON[item.trigger.kind]} size={12} />
        <span>{isNewborn(item) ? 'No job yet' : scheduleSentence(item.trigger, (id) => state.items.find((x) => x.id === id)?.name)}</span>
      </span>
    );
  }
  const from = last?.startedAt ?? next - 86_400_000;
  const gone = Math.min(1, Math.max(0, (now - from) / Math.max(1, next - from)));
  return (
    <span className={s.next} title={`Next ${nextText(next, now)}`}>
      <svg className={s.ring} viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="6" />
        <circle cx="8" cy="8" r="6" pathLength={100} strokeDasharray={`${Math.max(3, gone * 100)} 100`} />
      </svg>
      <span>{nextText(next, now)}</span>
    </span>
  );
}

/** The water a waiting one floats on: one slow swell in its own colour. */
const Water = () => (
  <svg className={s.water} viewBox="0 0 600 60" preserveAspectRatio="none" aria-hidden="true">
    <path d="M0 26C70 8 130 8 200 22S340 44 420 28 540 8 600 20V60H0Z" />
    <path d="M0 40C90 26 150 28 230 38S380 52 460 40 560 28 600 36V60H0Z" />
  </svg>
);

/** What it needs from you, answered in place. */
function Settle({ need }: { need: Need }) {
  const a = useSentinelActions();
  if (need.kind === 'ask') return <Answers sentinel={need.sentinel} askId={need.ask.id} />;
  const stop = (run: () => void) => (e: React.MouseEvent) => (e.stopPropagation(), run());
  if (need.kind === 'merge') {
    const { run } = need;
    return (
      <span className={s.settle}>
        <Button size="small" variant="merge" icon="merge" onClick={stop(() => void a.act(() => a.api.decide(run.id, 'merge'), run.pr ? `Merged #${run.pr.number}` : 'Merged'))}>
          Merge
        </Button>
        <Button size="small" onClick={stop(() => void a.act(() => a.api.decide(run.id, 'skip'), run.pr ? `#${run.pr.number} stays open` : 'Not now'))}>
          Not Now
        </Button>
      </span>
    );
  }
  if (need.kind === 'trouble' || isNewborn(need.sentinel)) return null;
  return (
    <span className={s.settle}>
      <Button size="small" icon="play" onClick={stop(() => void a.setPaused(need.sentinel, false))}>
        {need.sentinel.pausedWhy && need.sentinel.pausedWhy !== CLAUDE_CHANGED ? 'Resume' : 'Turn On'}
      </Button>
    </span>
  );
}
