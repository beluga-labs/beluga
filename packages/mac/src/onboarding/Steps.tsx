import type { ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { Icon } from '../components/Icon.js';
import { Rise, Words } from './fx.js';
import { JOIN_DEVICES } from './onboarding-model.js';
import { Creature } from '../sentinel/bot/Creature.js';
import { HIT_S, guideOn } from './voyage-model.js';
import s from './onboarding.module.css';

/** How each letter lies as the splash throws it up. */
const TURNS = [-38, 26, -18, 32, -28, 40] as const;

/** The name, thrown up out of the water by the splash, letter by letter, and afloat in the air. */
function Wordmark({ at }: { readonly at: number }) {
  const still = useReducedMotion() ?? false;
  return (
    <h1 className={s.name} aria-label="Beluga">
      {[...'Beluga'].map((letter, i) => (
        <motion.span
          key={i}
          aria-hidden="true"
          className={s.letter}
          initial={still ? false : { opacity: 0, y: '2.4em', x: `${(2.5 - i) * 0.32}em`, rotate: TURNS[i], scale: 0.3 }}
          animate={{ opacity: 1, y: 0, x: 0, rotate: 0, scale: 1 }}
          transition={{ type: 'spring', stiffness: 150, damping: 12, mass: 0.9, delay: at + Math.abs(2.5 - i) * 0.05, opacity: { duration: 0.12, delay: at + Math.abs(2.5 - i) * 0.05 } }}
        >
          <span className={s.afloat} style={{ animationDelay: `${-i * 0.7}s` }}>
            {letter}
          </span>
        </motion.span>
      ))}
    </h1>
  );
}

/** The welcome. `falling`: it waits for the splash (Voyage.tsx). */
export function Hello({ falling, onStart, onJoin }: { readonly falling: boolean; readonly onStart: () => void; readonly onJoin: () => void }) {
  const at = falling ? HIT_S : 0.15;
  return (
    <div className={s.hello}>
      <Wordmark at={at} />
      <Rise delay={at + 0.5} className={s.tagline}>
        An agent for every task.
      </Rise>
      <Rise delay={at + 0.62} className={s.heroBody}>
        Hand them your coding tasks. They work side by side, and you decide what lands.
      </Rise>
      <Rise delay={at + 0.75} className={s.heroActions}>
        <BigButton onClick={onStart}>
          Get Started <Icon name="arrowRight" size={13} />
        </BigButton>
        <button type="button" className={s.textLink} title={JOIN_DEVICES.detail} onClick={onJoin}>
          {JOIN_DEVICES.label}
        </button>
      </Rise>
    </div>
  );
}

/** A step's one main button. */
export function BigButton({ children, onClick }: { readonly children: ReactNode; readonly onClick: () => void }) {
  return (
    <motion.button type="button" className={s.bigButton} onClick={onClick} whileHover={{ scale: 1.03 }} whileTap={{ scale: 0.97 }}>
      {children}
    </motion.button>
  );
}

/** Nothing to look around in yet: the last step asks for a project. `loading`: still finding them, so into the app. */
export const needsProject = (projects: number, loading: boolean): boolean => projects === 0 && !loading;

/** The last step: your first project (or the ones already here), then through the wormhole into the app. The whales over it are Drifters.tsx. */
export function Ready({ projects, loading, onAddProject, onOpen }: { readonly projects: number; readonly loading: boolean; readonly onAddProject: () => void; readonly onOpen: () => void }) {
  const add = needsProject(projects, loading);
  // Without motion there is no wormhole to float in: the beluga is simply here.
  const still = useReducedMotion() ?? false;
  return (
    <div className={s.ready} data-still={still || undefined}>
      {still ? <Creature bot={guideOn('ready')} mood="happy" size={210} still /> : null}
      <h1 className={s.heroTitle}>{add ? <Words text="Now add a project." delay={0.4} /> : <Words text="You’re all set." delay={0.4} />}</h1>
      <Rise delay={0.65} className={s.heroBody}>
        {add
          ? 'Pick a folder with your code. Then tell your agent what you want done in it.'
          : projects
            ? `Your ${projects === 1 ? 'project is' : `${projects} projects are`} in the sidebar. Pick one and say what you want done.`
            : 'Beluga is finding your projects. They show up in the sidebar in a moment.'}
      </Rise>
      <Rise delay={0.85} className={s.heroActions}>
        {add ? (
          <>
            <BigButton onClick={onAddProject}>
              <Icon name="folder" size={14} /> Add a Project…
            </BigButton>
            <button type="button" className={s.textLink} onClick={onOpen}>
              Look Around First
            </button>
          </>
        ) : (
          <BigButton onClick={onOpen}>
            Open Beluga <Icon name="arrowRight" size={13} />
          </BigButton>
        )}
      </Rise>
    </div>
  );
}
