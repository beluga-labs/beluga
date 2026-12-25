import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { RunsOnRow } from '../../chat/RunsOn.js';
import { Icon } from '../../components/Icon.js';
import { ProjectIcon } from '../../components/ProjectIcon.js';
import { Button, IconButton } from '../../components/ui.js';
import { useApp } from '../../lib/beluga.js';
import { openSheet } from '../../lib/sheets.js';
import { Creature } from './Creature.js';
import { heard, namedProject } from './heard.js';
import { IDEAS } from './ideas.js';
import { LookPicker, roll } from './LookPicker.js';
import { useMakeOne } from './make-one.js';
import s from './new.module.css';

/**
 * The first one, with nobody here yet: you meet it (or pick its name, look and personality), read
 * what they are, and say what it should do. Your words are all it needs; under them it says what it
 * heard, and nothing runs before you turn it on. `children`: more ways in, under the ideas. The next
 * ones wait at the top of the pod (Newcomer.tsx).
 */
export function NewOne({ children }: { children?: ReactNode }) {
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
  // The project is in your words; nobody is asked for it.
  const project = namedProject(words, projects);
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
    <div className={s.page} data-testid="sentinel-first">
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
      <h1 className={s.title}>Someone to keep an eye on things</h1>
      <p className={s.line}>This is {who.name}. Say what you want done: {who.name} sets itself up, works while you don’t, and tells you what it found.</p>
      <div className={s.box}>
        <textarea
          ref={box}
          className={s.words}
          value={words}
          rows={2}
          maxLength={8000}
          placeholder={shown ?? 'Every weekday at 8, tell me what changed and what needs me first…'}
          data-shown={shown !== undefined || undefined}
          aria-label="What should a new whale do?"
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
