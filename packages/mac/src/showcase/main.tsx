import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { motion } from 'motion/react';
import * as Tooltip from '@radix-ui/react-tooltip';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { BelugaProvider } from '../lib/beluga.js';
import { apply, setPrefs } from '../lib/prefs.js';
import { Drifters } from '../onboarding/Drifters.js';
import { EASE_OUT } from '../onboarding/fx.js';
import { LookStep } from '../onboarding/LookStep.js';
import type { Step } from '../onboarding/onboarding-model.js';
import { FirstTask } from '../onboarding/scenes/FirstTask.js';
import { FIRST_TASK_BEATS, MERGED, partOf, tasksAt } from '../onboarding/scenes/first-task-model.js';
import { Earnings } from '../onboarding/scenes/Earnings.js';
import { Friends } from '../onboarding/scenes/Friends.js';
import { Machines } from '../onboarding/scenes/Machines.js';
import { Parallel } from '../onboarding/scenes/Parallel.js';
import { Sentinel } from '../onboarding/scenes/Sentinel.js';
import { Scratch } from '../onboarding/scenes/Scratch.js';
import { Together } from '../onboarding/scenes/Together.js';
import { useBeats } from '../onboarding/scenes/use-beats.js';
import { useGuide } from '../onboarding/guide.js';
import { SAYS } from '../onboarding/HowStep.js';
import { Hello, Ready } from '../onboarding/Steps.js';
import { Wormhole } from '../onboarding/Wormhole.js';
import o from '../onboarding/onboarding.module.css';
import { type Act, Pointer } from './Pointer.js';
import { Sea } from './Sea.js';
import { STAGING, Staged } from './staging.js';
import { TablesTour } from './TablesTour.js';
import { VOYAGES } from './voyages.js';
import '../styles/tokens.css';
import '../styles/base.css';
import './showcase.css';

/**
 * The README's pictures, made of the onboarding (scripts/readme-scenes.mjs records them):
 * `/showcase.html?scene=friends&theme=dark&bg=%230d1117&w=880&h=560`.
 *
 * The README tells the onboarding's story: the fall and the splash at the top, then each scene over the
 * same sea with the beluga beside it, tilted in 3D (./staging), and the wormhole at the end. The corners
 * are GitHub's own page colour, so a picture sits on the page like a card. Only in development.
 */

const params = new URLSearchParams(location.search);
const theme = params.get('theme') === 'light' ? 'light' : 'dark';
const nothing = (): void => undefined;

/** How it works, on one task (HowStep.tsx, without its words): a whale falls in for each task that starts. */
function Task() {
  const beat = useBeats(FIRST_TASK_BEATS);
  useGuide({ says: SAYS[partOf(beat)]!, tasks: tasksAt(beat), cheer: beat >= MERGED ? 1 : 0 });
  return (
    <div style={{ width: 690 }}>
      <FirstTask beat={beat} go={nothing} />
    </div>
  );
}

const choice = (group: string, name: string) => (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>(`[role="radiogroup"][aria-label="${group}"] [role="radio"]`)].find((el) => (el.getAttribute('aria-label') ?? el.textContent)?.trim() === name);

/** Make it yours: an accent, the fire, the other look, and back to where it began. */
const other = theme === 'dark' ? 'Light' : 'Dark';
const LOOK_ACTS: readonly Act[] = [
  { at: 1900, find: choice('Accent', 'Teal'), then: 'click' },
  { at: 3700, find: choice('Fire', 'Pixel'), then: 'click' },
  { at: 6000, find: choice('Look', other), then: 'click' },
  { at: 8800, find: choice('Look', theme === 'dark' ? 'Dark' : 'Light'), then: 'click' },
];

function Look() {
  return (
    <div style={{ position: 'relative', width: '100%', padding: '0 44px' }}>
      <LookStep />
      <Pointer acts={LOOK_ACTS} from={{ x: 420, y: 420 }} />
    </div>
  );
}

interface Scene {
  readonly draw: () => ReactNode;
  /** A step of the onboarding as it is: its own place on the sea, and nothing tilted. */
  readonly step?: Step;
}

const SCENES: Record<string, Scene> = {
  hello: { draw: () => <Hello falling onStart={nothing} onJoin={nothing} />, step: 'hello' },
  task: { draw: () => <Task />, step: 'how' },
  look: { draw: () => <Look />, step: 'look' },
  ready: { draw: () => <Ready projects={1} loading={false} onOpen={nothing} onAddProject={nothing} />, step: 'ready' },
  parallel: { draw: () => <Parallel /> },
  scratch: { draw: () => <Scratch /> },
  tables: { draw: () => <TablesTour /> },
  friends: { draw: () => <Friends /> },
  pod: { draw: () => <Sentinel /> },
  machines: { draw: () => <Machines /> },
  together: { draw: () => <Together /> },
  earnings: { draw: () => <Earnings /> },
};

const asked = params.get('scene') ?? '';
const name = asked in SCENES ? asked : 'task';
const scene = SCENES[name]!;
const staging = STAGING[name];
const step = scene.step ?? VOYAGES[name]?.step ?? 'how';
const width = Number(params.get('w') ?? 880);
const height = Number(params.get('h') ?? 560);

setPrefs({ appearance: theme });
apply();
document.body.style.cssText = `margin:0;background:${params.get('bg') ?? 'transparent'}`;

// Nothing here talks to Beluga: the scenes only need the providers, and what they ask for is never there.
const missing = (): unknown => new Proxy(() => Promise.reject(new Error('no daemon')), { get: (_, key) => (key === 'then' ? undefined : missing()) });
const client = { api: missing() } as SocketClient;

const drawn = staging ? <Staged staging={staging}>{scene.draw()}</Staged> : scene.draw();

createRoot(document.getElementById('root')!).render(
  <BelugaProvider client={client}>
    <Tooltip.Provider>
      <div className="frame" data-scene={name} style={{ width, height }}>
        <Sea step={step} aboard={VOYAGES[name]} falling={name === 'hello'}>
          {name === 'ready' ? (
            <>
              <Wormhole theme={theme} since={undefined} out={false} />
              <Drifters pulled={false} />
            </>
          ) : null}
          <motion.main className={`${o.page} act`} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.6, ease: EASE_OUT }}>
            {drawn}
          </motion.main>
        </Sea>
      </div>
    </Tooltip.Provider>
  </BelugaProvider>,
);
