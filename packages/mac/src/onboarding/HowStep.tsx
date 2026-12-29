import { motion } from 'motion/react';
import { cx } from '../components/ui.js';
import { Rise, SPRING, Words } from './fx.js';
import { FirstTask } from './scenes/FirstTask.js';
import { useGuide } from './guide.js';
import { FIRST_TASK_BEATS, FIRST_TASK_REST, MERGED, PARTS, partOf, tasksAt } from './scenes/first-task-model.js';
import { useBeatControl } from './scenes/use-beats.js';
import s from './onboarding.module.css';

const COPY: ReadonlyArray<{ readonly title: string; readonly body: string }> = [
  { title: 'Say what you want', body: 'Write it the way you would tell a teammate.' },
  { title: 'An agent does the work', body: 'It works in its own copy of your project. Start more tasks and they run side by side.' },
  { title: 'You check it, then merge', body: 'Look at what changed. Your own files stay as they are until you merge.' },
];

/** The guide's word on each part. */
export const SAYS = ['Just tell us.', 'One whale per task!', 'Nothing lands without you.'] as const;

/** How Beluga works, on one task from the first words to the merge. The three parts light up as it plays; click one to see it. */
export function HowStep() {
  const { beat, go } = useBeatControl(FIRST_TASK_BEATS, { rest: FIRST_TASK_REST });
  const at = partOf(beat);
  useGuide({ says: SAYS[at]!, tasks: tasksAt(beat), cheer: beat >= MERGED ? 1 : 0 });
  return (
    <div className={s.split}>
      <div className={s.splitText}>
        <h2 className={s.title}>
          <Words text="Here’s how it works." />
        </h2>
        <Rise delay={0.2}>
          <ol className={s.parts}>
            {COPY.map((c, i) => (
              <li key={c.title}>
                <button type="button" className={cx(s.part, i === at && s.partOn)} aria-current={i === at ? 'step' : undefined} onClick={() => go(PARTS[i]!)}>
                  {i === at ? <motion.span layoutId="how-part" className={s.partCard} transition={SPRING} /> : null}
                  <span className={s.partNumber}>{i + 1}</span>
                  <span className={s.partText}>
                    <span className={s.partTitle}>{c.title}</span>
                    <span className={s.partBody}>{c.body}</span>
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </Rise>
      </div>
      <Rise delay={0.15} y={18} className={s.splitScene}>
        <FirstTask beat={beat} go={go} />
      </Rise>
    </div>
  );
}
