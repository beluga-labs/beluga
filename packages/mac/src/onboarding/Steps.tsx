import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import { Icon } from '../components/Icon.js';
import { Rise, Words } from './fx.js';
import { Mark } from './Mark.js';
import { JOIN_DEVICES } from './onboarding-model.js';
import s from './onboarding.module.css';

/** The welcome: the beluga leaps in, one promise, one button. */
export function Hello({ onStart, onJoin }: { readonly onStart: () => void; readonly onJoin: () => void }) {
  return (
    <div className={s.hello}>
      <Mark size={112} />
      <h1 className={s.heroTitle}>
        <Words text="Welcome to Beluga." delay={0.7} />
      </h1>
      <Rise delay={1} className={s.heroBody}>
        Hand your coding tasks to AI agents and let them work side by side. Setup takes about a minute.
      </Rise>
      <Rise delay={1.2} className={s.heroActions}>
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
    <motion.button type="button" className={s.bigButton} onClick={onClick} whileTap={{ scale: 0.97 }}>
      {children}
    </motion.button>
  );
}

/** Nothing to look around in yet: the last step asks for a project. `loading`: still finding them, so into the app. */
export const needsProject = (projects: number, loading: boolean): boolean => projects === 0 && !loading;

/** The last step: your first project (or the ones already here), then into the app. */
export function Ready({ projects, loading, onAddProject, onOpen }: { readonly projects: number; readonly loading: boolean; readonly onAddProject: () => void; readonly onOpen: () => void }) {
  const add = needsProject(projects, loading);
  return (
    <div className={s.hello}>
      <Mark size={88} />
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
