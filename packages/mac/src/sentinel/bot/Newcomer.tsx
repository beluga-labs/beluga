import { useEffect, useMemo, useRef, useState } from 'react';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { RunsOnRow } from '../../chat/RunsOn.js';
import { Icon } from '../../components/Icon.js';
import { ProjectIcon } from '../../components/ProjectIcon.js';
import { Button, IconButton } from '../../components/ui.js';
import { useActions } from '../../lib/actions.js';
import { useApp } from '../../lib/beluga.js';
import { openSheet } from '../../lib/sheets.js';
import { useDark } from '../../lib/use-dark.js';
import { Creature, coatStyle } from './Creature.js';
import { heard, namedProject } from './heard.js';
import { IDEAS } from './ideas.js';
import { Leap } from './Leap.js';
import { LookPicker, roll } from './LookPicker.js';
import { useMakeOne } from './make-one.js';
import { Water } from './Water.js';
import s from './newcomer.module.css';

/** The few to show at once: one of each kind first. */
const SHOWN = [0, 1, 2].flatMap((i) => IDEAS.map((g) => ({ ...g.all[i]!, icon: g.icon }))).slice(0, 6);

/**
 * The next one, already here: it waits at the top of the pod in its own water, and you tell it what
 * to do. Small until you turn to it; then the same card grows, with ideas, who it is, and what it
 * heard. There is no other place to make one, and no chat beside it: said, you are in its own chat.
 */
export function Newcomer() {
  const make = useMakeOne();
  const actions = useActions();
  const view = useApp((st) => st.view);
  const items = useApp((st) => st.sentinel.items);
  const all = useApp((st) => st.projects);
  const projects = useMemo(() => all.filter((p) => p.root && !p.error), [all]);
  const others = useMemo(() => items.map(botOf), [items]);
  const dark = useDark();
  const asked = view.kind === 'sentinel' && Boolean(view.making);
  const [open, setOpen] = useState(asked);
  const [who, setWho] = useState(() => roll(others));
  // Counts who came up: a look you pick changes in place, another one leaps out of the water.
  const [turn, setTurn] = useState(0);
  const [words, setWords] = useState('');
  const [shown, setShown] = useState<string>();
  const [busy, setBusy] = useState(false);
  const card = useRef<HTMLElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const got = heard(words);
  // The project is in your words, or the one you came from; nobody is asked for it.
  const project = namedProject(words, projects) ?? projects.find((p) => view.kind === 'sentinel' && p.id === view.projectId);

  const start = (): void => {
    setOpen(true);
    box.current?.focus({ preventScroll: true });
  };
  const close = (): void => {
    setOpen(false);
    setShown(undefined);
    box.current?.blur();
    if (asked) actions.run({ type: 'view', view: { kind: 'sentinel' } });
  };
  // ⌘N, ⌘K and the sidebar's + ask for a new one: this one.
  useEffect(() => {
    if (!asked) return;
    start();
    card.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [asked, view]);
  // Turned away without a word: small again. Its menus lie outside it, and are part of it.
  useEffect(() => {
    if (!open || words.trim()) return;
    const away = (e: PointerEvent): void => {
      const on = e.target as HTMLElement;
      if (!card.current?.contains(on) && !on.closest('[data-radix-popper-content-wrapper], [role="dialog"], [role="menu"]')) close();
    };
    window.addEventListener('pointerdown', away);
    return () => window.removeEventListener('pointerdown', away);
  }, [open, words, asked]);

  const another = (): void => {
    setWho((was) => roll([...others, was]));
    setTurn((n) => n + 1);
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
    void make({ words, projectId: project?.id, bot: who })
      .then((ok) => {
        if (!ok) return;
        setWords('');
        setOpen(false);
      })
      .finally(() => setBusy(false));
  };
  const more = (way: 'recipe' | 'build'): void => openSheet({ kind: 'new_sentinel', way, ...(project ? { projectId: project.id } : {}) });
  const only = open ? undefined : { inert: true };

  return (
    <section ref={card} className={s.card} style={coatStyle(who.tint, dark)} data-open={open || undefined} data-testid="sentinel-new" aria-label="New Whale" onClick={() => open || start()} onKeyDown={(e) => e.key === 'Escape' && !e.defaultPrevented && open && close()}>
      <Water />
      <span className={s.guest} data-perk>
        <span className={s.size}>
          <Leap key={turn}>
            <Creature bot={who} mood={busy ? 'working' : words.trim() ? 'happy' : 'idle'} size={150} />
          </Leap>
        </span>
      </span>
      <div className={s.talk}>
        <div className={s.fold} {...only}>
          <div>
            <div className={s.top}>
              <h2 className={s.title}>What should {who.name} do?</h2>
              <LookPicker bot={who} others={others} align="center" onChange={(bot) => setWho((was) => ({ ...was, ...bot }))}>
                <button type="button" className={s.pill}>
                  <Icon name="palette" size={12} />
                  Name, Look and Personality
                </button>
              </LookPicker>
              <IconButton icon="refresh" label="Meet Another One" onClick={another} />
              <IconButton icon="x" label="Close" onClick={(e) => (e.stopPropagation(), close())} />
            </div>
          </div>
        </div>
        <div className={s.box}>
          <textarea
            ref={box}
            className={s.words}
            value={words}
            rows={1}
            maxLength={8000}
            placeholder={shown ?? (open ? 'Every weekday at 8, tell me what changed and what needs me first…' : `Tell ${who.name} what to do…`)}
            data-shown={shown !== undefined || undefined}
            aria-label="What should a new whale do?"
            onFocus={() => setOpen(true)}
            onChange={(e) => setWords(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
          />
          {open ? (
            <Button variant="primary" size="large" className={s.go} disabled={!words.trim() || busy} onClick={send}>
              Make It
            </Button>
          ) : (
            <Button variant="primary" size="large" icon="plus" className={s.go} onClick={start}>
              New Whale
            </Button>
          )}
        </div>
        <div className={s.fold} {...only}>
          <div>
            <div className={s.heard} role="status">
              {got ? (
                <span>
                  <Icon name={got.by === 'time' ? 'clock' : 'bolt'} size={12} />
                  {got.words}
                </span>
              ) : null}
              {project ? (
                <span>
                  <ProjectIcon id={project.id} name={project.name} size={14} />
                  in {project.name}
                </span>
              ) : null}
              <span data-quiet="">{words.trim() && !got ? `${who.name} asks you when, if your words don’t say` : 'Nothing runs until you turn it on'}</span>
              <RunsOnRow {...(project ? { project: project.id } : {})} className={s.runsOn!} />
            </div>
            <div className={s.ideas} role="group" aria-label="Ideas" onMouseLeave={() => setShown(undefined)}>
              {SHOWN.map((x) => (
                <button key={x.label} type="button" className={s.idea} title={x.say} onMouseEnter={() => words || setShown(x.say)} onFocus={() => words || setShown(x.say)} onBlur={() => setShown(undefined)} onClick={() => say(x.say)}>
                  <Icon name={x.icon} size={12} />
                  {x.label}
                </button>
              ))}
              <button type="button" className={s.link} onClick={() => more('recipe')}>
                Every recipe
              </button>
              <button type="button" className={s.link} onClick={() => more('build')}>
                Build one step by step
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
