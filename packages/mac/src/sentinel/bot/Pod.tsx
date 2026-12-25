import { useMemo } from 'react';
import { botChannel, botOf, isNewborn } from '@beluga/core/sentinel/bot.js';
import { CLAUDE_CHANGED, type Sentinel, type SentinelState, firstLine, lastRunOf, scheduleSentence } from '@beluga/core/sentinel/model.js';
import { ProjectIcon } from '../../components/ProjectIcon.js';
import { ActionsContext, ActionsDropdown } from '../../components/SpecMenu.js';
import { Button, IconButton, Tip } from '../../components/ui.js';
import { useApp } from '../../lib/beluga.js';
import { ago } from '../../tasks/tasks-model.js';
import { PlaceTag, useShareItem } from '../place.js';
import { headlineOf, needsOf, nextText, type Need } from '../sentinel-model.js';
import { projectsOf } from '../step-parts.js';
import { sentinelMenu, useSentinelActions } from '../use-sentinel.js';
import { Answers } from './BotMessage.js';
import { Creature } from './Creature.js';
import { useLastSaid, useMood } from './use-mood.js';
import s from './pod.module.css';

type Projects = ReadonlyArray<{ readonly id: string; readonly name: string }>;

/**
 * Every sentinel as itself: its character, its name, what it does and when, and in its own words the
 * last thing it said. Who waits for you comes first, with the answer right there; then the ones that
 * are awake, soonest first; then the sleeping ones. A click opens its chat.
 */
export function Pod({ items, state, now, projects }: { items: readonly Sentinel[]; state: SentinelState; now: number; projects: Projects }) {
  const { waiting, awake, asleep } = useMemo(() => {
    const needs = new Map(needsOf(state).map((n) => [n.sentinel.id, n]));
    const soon = (x: Sentinel): number => state.nextAt[x.id] ?? Infinity;
    const calls = (x: Sentinel): boolean => needs.has(x.id);
    return {
      waiting: items.filter(calls).map((x) => ({ item: x, need: needs.get(x.id) })),
      awake: items.filter((x) => !calls(x) && !x.paused).sort((x, y) => soon(x) - soon(y)),
      asleep: items.filter((x) => !calls(x) && x.paused),
    };
  }, [items, state]);
  return (
    <>
      {waiting.length ? (
        <div className={s.pod} role="list" aria-label="Needs you">
          {waiting.map(({ item, need }) => (
            <One key={item.id} item={item} state={state} now={now} projects={projects} need={need} />
          ))}
        </div>
      ) : null}
      {awake.length ? (
        <div className={s.pod} role="list" aria-label="Awake">
          {awake.map((item) => (
            <One key={item.id} item={item} state={state} now={now} projects={projects} />
          ))}
        </div>
      ) : null}
      {asleep.length ? (
        <>
          <h3 className={s.podHead}>Asleep</h3>
          <div className={s.pod} role="list" aria-label="Asleep">
            {asleep.map((item) => (
              <One key={item.id} item={item} state={state} now={now} projects={projects} />
            ))}
          </div>
        </>
      ) : null}
    </>
  );
}

function One({ item, state, now, projects, need }: { item: Sentinel; state: SentinelState; now: number; projects: Projects; need?: Need | undefined }) {
  const a = useSentinelActions();
  const share = useShareItem();
  const me = botOf(item);
  const mood = useMood(item);
  const said = useLastSaid(item.id);
  const unread = useApp((st) => st.unread[botChannel(item.id)] ?? 0);
  const last = lastRunOf(state, item.id);
  const ask = need?.kind === 'ask' ? need.ask : undefined;
  const next = state.nextAt[item.id];
  const works = projectsOf(item, projects).flatMap((id) => projects.find((p) => p.id === id) ?? []);
  // Its own last words, unless a run has found something since (one that only keeps a number says nothing in its chat).
  const quoted = said && !said.you && !(last?.endedAt && last.state === 'done' && last.endedAt > said.at + 60_000) ? said : undefined;
  const words = need && need.kind !== 'merge' && need.kind !== 'draft' && !(need.kind === 'failing' && quoted && quoted.at >= (last?.endedAt ?? 0)) ? need.detail : mood === 'working' ? (state.thinking?.[item.id] ? 'Thinking…' : last?.state === 'running' ? workingWords(state, item, last.id) : 'Writing to you…') : quoted ? firstLine(quoted.text, 220) : last ? headlineOf(last) : isNewborn(item) ? 'What should I do for you?' : undefined;
  const at = mood === 'working' ? undefined : ask ? ask.at : quoted ? quoted.at : last?.endedAt;
  const when = isNewborn(item) ? 'No job yet' : scheduleSentence(item.trigger, (id) => state.items.find((x) => x.id === id)?.name);
  const items = () => sentinelMenu(item, last, a, share(item));
  return (
    <ActionsContext items={items}>
      <div
        role="listitem"
        tabIndex={0}
        className={s.one}
        data-perk
        data-sentinel={item.id}
        data-need={need?.kind}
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
        <span className={s.water}>
          <Creature bot={me} mood={mood} size={96} />
          {unread ? (
            <span className={s.unread} aria-label={`${unread} new`}>
              {unread > 9 ? '9+' : unread}
            </span>
          ) : null}
        </span>
        <span className={s.about}>
          <span className={s.names}>
            <strong>{me.name}</strong>
            <span className={s.job}>{isNewborn(item) ? '' : item.name}</span>
            {works.slice(0, 2).map((p) => (
              <Tip key={p.id} label={`Works in ${p.name}`}>
                <span className={s.project}>
                  <ProjectIcon id={p.id} name={p.name} size={14} />
                </span>
              </Tip>
            ))}
            <PlaceTag item={item} />
          </span>
          {words ? (
            <span className={s.bubble} data-working={mood === 'working' || undefined}>
              <span className={s.words}>{words}</span>
              {need ? <Settle need={need} /> : null}
            </span>
          ) : null}
          <span className={s.when}>
            {at ? <span>{ago(at, now)}</span> : null}
            <span>{next !== undefined && !item.paused ? `Next ${nextText(next, now)}` : when}</span>
          </span>
        </span>
        <span className={s.menu} onClick={(e) => e.stopPropagation()}>
          <ActionsDropdown items={items()}>
            <IconButton size="small" icon="more" label={`More for ${me.name}`} />
          </ActionsDropdown>
        </span>
      </div>
    </ActionsContext>
  );
}

/** The step a run is on, as it would say it. */
function workingWords(state: SentinelState, item: Sentinel, runId: string): string {
  const step = state.live[runId]?.stepId;
  const name = step ? item.steps.find((x) => x.id === step)?.name : undefined;
  return name ? `${name}…` : 'Working on it…';
}

/** What it needs from you, answered in place. */
function Settle({ need }: { need: Need }) {
  const a = useSentinelActions();
  if (need.kind === 'ask') return <Answers sentinel={need.sentinel} askId={need.ask.id} small />;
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
