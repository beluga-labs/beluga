import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { RunsOnRow } from '../../chat/RunsOn.js';
import { Icon, type IconName } from '../../components/Icon.js';
import { ProjectIcon } from '../../components/ProjectIcon.js';
import { Button, IconButton } from '../../components/ui.js';
import { useApp } from '../../lib/beluga.js';
import { openSheet } from '../../lib/sheets.js';
import { Creature } from './Creature.js';
import { heard, namedProject } from './heard.js';
import { LookPicker, roll } from './LookPicker.js';
import { useMakeOne } from './make-one.js';
import s from './new.module.css';

/** What people ask for, by what starts it. Point at one and the box shows how it is said; a click writes it there. */
const IDEAS: ReadonlyArray<{ readonly label: string; readonly icon: IconName; readonly all: ReadonlyArray<{ readonly label: string; readonly say: string }> }> = [
  {
    label: 'At a time',
    icon: 'clock',
    all: [
      { label: 'A morning brief', say: 'Every weekday at 8, tell me what changed in my projects and what needs me first' },
      { label: 'The week, summed up', say: 'Every Friday at 16:00, sum up the week: what shipped, what is stuck and what is next' },
      { label: 'Tidy my tasks', say: 'Every Monday at 9, look through my open tasks and tell me which are done, stale or stuck' },
    ],
  },
  {
    label: 'When something happens',
    icon: 'bolt',
    all: [
      { label: 'My site goes down', say: 'When my website stops answering, tell me at once, and again when it is back' },
      { label: 'The tests fail', say: 'When the tests fail on GitHub, find out why, fix it and open a pull request for me' },
      { label: 'A file lands in Downloads', say: 'When a PDF lands in Downloads, tell me in one line what it is and where it belongs' },
    ],
  },
  {
    label: 'To keep a number',
    icon: 'chartLine',
    all: [
      { label: 'Revenue, each day', say: 'Every morning at 8, keep yesterday’s Stripe revenue and show it on my dashboard' },
      { label: 'How fast my site is', say: 'Every hour, measure how fast my home page loads and show it on my desktop' },
      { label: 'Stars on GitHub', say: 'Every day at 18:00, keep how many GitHub stars my repository has' },
    ],
  },
];

/**
 * Making a sentinel: you meet the next one (or pick its name, look and personality), and say what it should do. Your words are all it needs;
 * under them it says what it heard, and nothing runs before you turn it on. `first`: nobody is here
 * yet, so the page says what they are. `children`: more ways in, under the ideas.
 */
export function NewOne({ projectId, first, children, onClose }: { projectId?: string | undefined; first?: boolean; children?: ReactNode; onClose?: () => void }) {
  const make = useMakeOne();
  const items = useApp((st) => st.sentinel.items);
  const all = useApp((st) => st.projects);
  const projects = useMemo(() => all.filter((p) => p.root && !p.error), [all]);
  const others = useMemo(() => items.map(botOf), [items]);
  const [who, setWho] = useState(() => roll(others));
  // Counts who swam in: a look you pick changes in place.
  const [turn, setTurn] = useState(0);
  const [words, setWords] = useState('');
  const [shown, setShown] = useState<string>();
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const change = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const got = heard(words);
  // The project is in your words, or the one you came from; nobody is asked for it.
  const project = namedProject(words, projects) ?? projects.find((p) => p.id === projectId);
  useEffect(() => box.current?.focus(), []);
  // Another one swims in: never the one you just passed by.
  const another = (): void => {
    setWho((was) => roll([...others, was]));
    setTurn((n) => n + 1);
    box.current?.focus();
  };
  const say = (text: string): void => {
    setWords(text);
    setShown(undefined);
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(text.length, text.length);
    });
  };
  const send = (): void => {
    if (!words.trim() || busy) return;
    setBusy(true);
    void make({ words, projectId: project?.id, bot: who }).finally(() => setBusy(false));
  };
  return (
    <div className={s.page} data-testid={first ? 'sentinel-first' : 'sentinel-new'}>
      {onClose ? <IconButton icon="x" label="Close" className={s.close} onClick={onClose} /> : null}
      <div className={s.who}>
        {/* A click on it opens what the button under it opens; the same click closes it. */}
        <div className={s.stage} onPointerDown={() => (wasOpen.current = change.current?.getAttribute('aria-expanded') === 'true')} onClick={() => wasOpen.current || change.current?.click()}>
          <span key={turn} className={s.swim} data-perk>
            <Creature bot={who} mood={busy ? 'working' : words.trim() ? 'happy' : 'idle'} size={208} />
          </span>
        </div>
        <div className={s.pick}>
          <LookPicker bot={who} others={others} align="center" onChange={(bot) => setWho((was) => ({ ...was, ...bot }))}>
            <button ref={change} type="button" className={s.change}>
              <Icon name="palette" size={12} />
              Name, Look and Personality
            </button>
          </LookPicker>
          <IconButton size="small" icon="refresh" label="Meet Another One" onClick={another} />
        </div>
      </div>
      <h1 className={s.title}>{first ? 'Someone to keep an eye on things' : `What should ${who.name} do?`}</h1>
      <p className={s.line}>{first ? `This is ${who.name}. Say what you want done: ${who.name} sets itself up, works while you don’t, and tells you what it found.` : `Say it in your own words. ${who.name} sets itself up and shows you the plan.`}</p>
      <div className={s.box}>
        <textarea
          ref={box}
          className={s.words}
          value={words}
          rows={2}
          maxLength={8000}
          placeholder={shown ?? 'Every weekday at 8, tell me what changed and what needs me first…'}
          data-shown={shown !== undefined || undefined}
          aria-label="What should a new sentinel do?"
          onChange={(e) => setWords(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
        />
        <div className={s.foot}>
          {/* One place to pick, and only with more than one computer. */}
          <RunsOnRow {...(project ? { project: project.id } : {})} className={s.runsOn!} />
          <span className={s.grow} />
          <Button variant="primary" disabled={!words.trim() || busy} onClick={send}>
            Make It
          </Button>
        </div>
      </div>
      <p className={s.heard} role="status">
        {got ? (
          <>
            <Icon name={got.by === 'time' ? 'clock' : 'bolt'} size={12} />
            <span>{got.words}</span>
          </>
        ) : null}
        {project ? (
          <span className={s.project}>
            <ProjectIcon id={project.id} name={project.name} size={14} />
            in {project.name}
          </span>
        ) : null}
        {got ? (
          <span className={s.quiet}>asleep until you turn it on</span>
        ) : (
          <span className={s.quiet}>{words.trim() ? `${who.name} asks you when, if your words don’t say. Nothing runs until you turn it on.` : 'Nothing runs until you turn it on.'}</span>
        )}
      </p>
      <div className={s.ideas} onMouseLeave={() => setShown(undefined)}>
        {IDEAS.map((g) => (
          <div key={g.label} role="group" aria-label={g.label} className={s.group}>
            <h2 className={s.groupName}>
              <Icon name={g.icon} size={12} />
              {g.label}
            </h2>
            {g.all.map((x) => (
              <button key={x.label} type="button" className={s.idea} title={x.say} onMouseEnter={() => words || setShown(x.say)} onFocus={() => words || setShown(x.say)} onBlur={() => setShown(undefined)} onClick={() => say(x.say)}>
                {x.label}
              </button>
            ))}
          </div>
        ))}
      </div>
      <div className={s.more}>
        {children}
        <button type="button" className={s.link} onClick={() => openSheet({ kind: 'new_sentinel', way: 'recipe', ...(project ? { projectId: project.id } : {}) })}>
          Every recipe
        </button>
        <button type="button" className={s.link} onClick={() => openSheet({ kind: 'new_sentinel', way: 'build', ...(project ? { projectId: project.id } : {}) })}>
          Build one step by step
        </button>
      </div>
    </div>
  );
}
