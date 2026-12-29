import { AnimatePresence, motion } from 'motion/react';
import { Icon, type IconName } from '../../components/Icon.js';
import { EASE_OUT, SPRING } from '../fx.js';
import { CreatureFace } from '../../sentinel/bot/Creature.js';
import { TASK_MATES } from '../voyage-model.js';
import { DONE, EDITING, MERGED, READING, SENT, STARTS, TESTING } from './first-task-model.js';
import s from './first-task.module.css';

/**
 * One task in a small Beluga window: the sidebar with the project's tasks, the chat, the message
 * box. You ask, the agent works in its own copy, you merge (the button works). HowStep.tsx keeps
 * the time and says each part in words beside it.
 */
const ASK = 'Add a dark mode to the settings page';

const STEPS: ReadonlyArray<{ readonly from: number; readonly icon: IconName; readonly text: string; readonly code: string }> = [
  { from: READING, icon: 'search', text: 'Read', code: 'settings-page.tsx' },
  { from: EDITING, icon: 'pencil', text: 'Edited', code: 'theme.css' },
  { from: TESTING, icon: 'check', text: 'Tests pass', code: '42 of 42' },
];

/** More tasks that start while the first one runs. */
const OTHERS: ReadonlyArray<{ readonly from: number; readonly name: string }> = [
  { from: STARTS[1], name: 'Fix the sign-in bug' },
  { from: STARTS[2], name: 'Faster search' },
];

type State = 'working' | 'ready' | 'merged';
const ICON: Readonly<Record<State, IconName>> = { working: 'refresh', ready: 'eye', merged: 'check' };

/** Each task with its own whale: the same ones are in the water behind the step (Voyage.tsx). */
function Task({ name, state, on, whale }: { readonly name: string; readonly state: State; readonly on?: boolean; readonly whale: number }) {
  return (
    <motion.div layout className={s.task} data-on={on ? '' : undefined} data-state={state} initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={SPRING}>
      <CreatureFace bot={TASK_MATES[whale]!.who} size={20} />
      <span>{name}</span>
      <Icon name={ICON[state]} size={11} className={state === 'working' ? s.spin : undefined} />
    </motion.div>
  );
}

export function FirstTask({ beat, go }: { readonly beat: number; readonly go: (to: number) => void }) {
  const sent = beat >= SENT;
  const state: State = beat >= MERGED ? 'merged' : beat >= DONE ? 'ready' : 'working';
  return (
    <div className={s.window}>
      <div className={s.side}>
        <span className={s.lights}>
          <i />
          <i />
          <i />
        </span>
        <span className={s.project}>
          <Icon name="folder" size={12} /> my-app
        </span>
        <AnimatePresence initial={false}>
          {sent ? <Task key="first" name="Dark mode" state={state} on whale={0} /> : null}
          {OTHERS.filter((o) => beat >= o.from).map((o, i) => (
            <Task key={o.name} name={o.name} state="working" whale={i + 1} />
          ))}
        </AnimatePresence>
      </div>
      <div className={s.main}>
        <div className={s.chat}>
          <AnimatePresence initial={false}>
            {sent ? (
              <motion.div key="ask" className={s.ask} initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={SPRING}>
                {ASK}
              </motion.div>
            ) : null}
            {STEPS.filter((st) => beat >= st.from).map((st) => (
              <motion.div key={st.code} className={s.step} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={SPRING}>
                <Icon name={beat === st.from ? 'refresh' : st.icon} size={12} className={beat === st.from ? s.spin : undefined} />
                {st.text} <code>{st.code}</code>
              </motion.div>
            ))}
            {beat >= DONE ? (
              <motion.div key="result" className={s.result} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={SPRING}>
                <span className={s.resultText}>
                  <strong>{beat >= MERGED ? 'Merged into your project' : 'Dark mode is ready'}</strong>
                  <span className={s.counts}>
                    3 files <b data-tone="add">+84</b> <b data-tone="del">−12</b>
                  </span>
                </span>
                <button type="button" className={s.merge} data-done={beat >= MERGED ? '' : undefined} disabled={beat >= MERGED} onClick={() => go(MERGED)}>
                  <Icon name={beat >= MERGED ? 'check' : 'merge'} size={12} /> {beat >= MERGED ? 'Merged' : 'Merge'}
                </button>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
        <div className={s.box}>
          {sent ? (
            <span className={s.hint}>Ask for anything…</span>
          ) : (
            <motion.span className={s.typed} initial={{ clipPath: 'inset(0 100% 0 0)' }} animate={{ clipPath: 'inset(0 0% 0 0)' }} transition={{ duration: 1.7, delay: 0.4, ease: 'linear' }}>
              {ASK}
            </motion.span>
          )}
          <motion.span className={s.send} data-on={sent ? undefined : ''} animate={beat === SENT ? { scale: [1, 0.85, 1] } : { scale: 1 }} transition={{ duration: 0.35, ease: EASE_OUT }}>
            <Icon name="send" size={12} />
          </motion.span>
        </div>
      </div>
    </div>
  );
}
