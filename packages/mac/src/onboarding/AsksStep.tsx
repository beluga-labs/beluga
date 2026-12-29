import { AnimatePresence, motion } from 'motion/react';
import { Icon } from '../components/Icon.js';
import { cx } from '../components/ui.js';
import { useApi, useApp } from '../lib/beluga.js';
import { Rise, SPRING, Words } from './fx.js';
import { useGuide } from './guide.js';
import s from './onboarding.module.css';

type Asks = 'never' | 'ask';

const CHOICES: ReadonlyArray<{ readonly value: Asks; readonly title: string; readonly body: string }> = [
  { value: 'never', title: 'Work on its own', body: 'It edits files and runs commands without stopping. It still comes to you with questions.' },
  { value: 'ask', title: 'Ask me first', body: 'You allow its actions before they happen. Safer, and slower.' },
];

/** What the choice looks like in a chat: the steps going by, or the card that waits for you. */
function Example({ asks }: { readonly asks: Asks }) {
  return (
    <div className={s.example} aria-hidden="true">
      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={asks} className={s.exampleBody} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.22 }}>
          <span className={s.exampleStep}>
            <Icon name="search" size={12} /> Read <code>theme.css</code>
          </span>
          {asks === 'ask' ? (
            <span className={s.exampleCard}>
              <span>Your agent wants to run</span>
              <code>npm test</code>
              <span className={s.exampleButtons}>
                <i>Decline</i>
                <i data-main="">Allow</i>
              </span>
            </span>
          ) : (
            <>
              <span className={s.exampleStep}>
                <Icon name="terminal" size={12} /> Ran <code>npm test</code>
              </span>
              <span className={s.exampleStep}>
                <Icon name="check" size={12} /> Tests pass
              </span>
              <span className={s.exampleStep}>
                <Icon name="chat" size={12} /> Dark mode is ready. Want to take a look?
              </span>
            </>
          )}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

/** How much your agent asks (Settings › Agent › Ask before running commands): one calm choice, shown as it will look. */
export function AsksStep() {
  const api = useApi();
  const asks = useApp((st) => st.prefs.selfApproval);
  useGuide({ says: asks === 'ask' ? 'I’ll knock first.' : 'Full steam ahead!', cheer: asks });
  return (
    <div className={s.narrow}>
      <h2 className={s.title}>
        <Words text="How should your agent work?" />
      </h2>
      <Rise delay={0.15} className={s.body}>
        Choose how often it stops for you. Your secret files stay blocked either way.
      </Rise>
      <Rise delay={0.25} className={s.card}>
        <div role="radiogroup" aria-label="How your agent works">
          {CHOICES.map((c) => {
            const on = asks === c.value;
            return (
              <button key={c.value} type="button" role="radio" aria-checked={on} aria-label={c.title} className={cx(s.row, s.option)} onClick={() => void api.session.setPrefs({ selfApproval: c.value })}>
                <span className={s.radio}>{on ? <motion.span layoutId="asks-on" className={s.radioOn} transition={SPRING} /> : null}</span>
                <span className={s.rowText}>
                  <span className={s.rowLabel}>{c.title}</span>
                  <span className={s.rowDetail}>{c.body}</span>
                </span>
              </button>
            );
          })}
        </div>
        <Example asks={asks} />
      </Rise>
      <Rise delay={0.4} className={s.foot}>
        Change it any time in Settings › Agent.
      </Rise>
    </div>
  );
}
