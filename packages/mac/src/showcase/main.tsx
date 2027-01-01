import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { motion } from 'motion/react';
import * as Tooltip from '@radix-ui/react-tooltip';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { BelugaProvider } from '../lib/beluga.js';
import { apply, setPrefs } from '../lib/prefs.js';
import { EASE_OUT } from '../onboarding/fx.js';
import { LookStep } from '../onboarding/LookStep.js';
import type { Step } from '../onboarding/onboarding-model.js';
import { Earnings } from '../onboarding/scenes/Earnings.js';
import { Friends } from '../onboarding/scenes/Friends.js';
import { Machines } from '../onboarding/scenes/Machines.js';
import { Parallel } from '../onboarding/scenes/Parallel.js';
import { Sentinel } from '../onboarding/scenes/Sentinel.js';
import { Scratch } from '../onboarding/scenes/Scratch.js';
import { Tables } from '../onboarding/scenes/Tables.js';
import { Together } from '../onboarding/scenes/Together.js';
import o from '../onboarding/onboarding.module.css';
import { type Act, Pointer } from './Pointer.js';
import { Sea } from './Sea.js';
import { STAGING, Staged } from './staging.js';
import '../styles/tokens.css';
import '../styles/base.css';
import './showcase.css';

/**
 * The onboarding's scenes on a page of their own. The README's Make it yours is recorded from here (scripts/readme-scenes.mjs):
 * `/showcase.html?scene=look&theme=dark&bg=%230d1117&w=880&h=600`.
 *
 * It alone has the onboarding's sea behind it. Only in development.
 */

const params = new URLSearchParams(location.search);
const theme = params.get('theme') === 'light' ? 'light' : 'dark';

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
  /** On the sea: the step whose place the beluga takes. */
  readonly sea?: Step;
}

const SCENES: Record<string, Scene> = {
  look: { draw: () => <Look />, sea: 'look' },
  friends: { draw: () => <Friends /> },
  tables: { draw: () => <Tables /> },
  parallel: { draw: () => <Parallel /> },
  scratch: { draw: () => <Scratch /> },
  whale: { draw: () => <Sentinel /> },
  machines: { draw: () => <Machines /> },
  together: { draw: () => <Together /> },
  earnings: { draw: () => <Earnings /> },
};

const asked = params.get('scene') ?? '';
const name = asked in SCENES ? asked : 'look';
const scene = SCENES[name]!;
const staging = STAGING[name];
const width = Number(params.get('w') ?? 880);
const height = Number(params.get('h') ?? 560);

setPrefs({ appearance: theme });
apply();
document.body.style.cssText = `margin:0;background:${params.get('bg') ?? 'transparent'}`;

// Nothing here talks to Beluga: the scenes only need the providers, and what they ask for is never there.
const missing = (): unknown => new Proxy(() => Promise.reject(new Error('no daemon')), { get: (_, key) => (key === 'then' ? undefined : missing()) });
const client = { api: missing() } as SocketClient;

const act = (
  <motion.main className={`${o.page} act`} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.6, ease: EASE_OUT }}>
    {staging ? <Staged staging={staging}>{scene.draw()}</Staged> : scene.draw()}
  </motion.main>
);

createRoot(document.getElementById('root')!).render(
  <BelugaProvider client={client}>
    <Tooltip.Provider>
      <div className="frame" data-scene={name} style={{ width, height }}>
        {scene.sea ? <Sea step={scene.sea}>{act}</Sea> : act}
      </div>
    </Tooltip.Provider>
  </BelugaProvider>,
);
