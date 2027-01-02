import { AnimatePresence, MotionConfig, motion, useReducedMotion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { APP_VERSION, webServed } from '../lib/boot.js';
import { toast, useApi, useApp, useBeluga } from '../lib/beluga.js';
import { useProjectsState } from '../lib/projects-state.js';
import { stillLoading } from '../lib/projects-state-model.js';
import { levelOnLeave } from '@beluga/core/telemetry-store.js';
import { usePrefs } from '../lib/prefs.js';
import { AgentsStep } from './AgentsStep.js';
import { hasPermissions } from '../dialogs/MacPermissions.js';
import { AccessStep } from './AccessStep.js';
import { AsksStep } from './AsksStep.js';
import { agentRows } from './agent-setup.js';
import { type Prepared, prepareWormhole } from './finale-sound.js';
import { WORMHOLE, WORMHOLE_TOTAL, Wormhole } from './Wormhole.js';
import { EASE_OUT, SPRING } from './fx.js';
import { useSignInWithFile } from '../dialogs/AccountSettings.js';
import { JoinYourDevices } from '../machines/JoinYourDevices.js';
import { HowStep } from './HowStep.js';
import { LookStep } from './LookStep.js';
import { ReachStep } from './ReachStep.js';
import { SHOW_WELCOME, type Step, afterAccountFile, clearPlace, resumeAt, saveMark, savePlace, shouldShow, stepBy, stepIndex, stepsFor, wasDone } from './onboarding-model.js';
import { type Cue, GuideContext } from './guide.js';
import { Drifters } from './Drifters.js';
import { Voyage } from './Voyage.js';
import { ShareStep } from './ShareStep.js';
import { Hello, Ready, needsProject } from './Steps.js';
import s from './onboarding.module.css';

/** How long the app takes to settle into place as the wormhole clears (Shell.module.css, `arrive`). */
const ARRIVE_S = 1.6;

const systemDark = (): boolean => window.matchMedia('(prefers-color-scheme: dark)').matches;

/** Whether it's showing, and the way to show it again on purpose. */
/**
 * The app settling into place as the wormhole clears to it (Shell.module.css, [data-arriving]).
 * Set on the element itself: re-rendering the whole app for it would cost a frame mid-flight.
 */
function arrive(): void {
  const app = document.querySelector<HTMLElement>('[data-app-root]');
  if (!app) return;
  app.dataset.arriving = '';
  setTimeout(() => delete app.dataset.arriving, 2000);
}

export function useOnboarding(): { open: boolean; start: Step; fade: boolean; close: (how: 'finished' | 'skipped') => void; arrive: () => void; picked: () => void } {
  const api = useApi();
  const telemetry = useApp((st) => st.telemetry);
  // A browser on a computer where Beluga is already in use (it has projects): been through there, or never needed.
  const inUse = useApp((st) => st.projects.length > 0);
  // A level clicked in this onboarding (ShareStep): known here at once, before the daemon's copy comes back.
  const pickedHere = useRef(false);
  const [open, setOpen] = useState(() => shouldShow(localStorage, window.location.search) && !(webServed() && inUse));
  // Where it opens: the step it was left on the first time through, or the welcome.
  const [start, setStart] = useState<Step>(() => resumeAt(localStorage) ?? 'hello');
  // Shown at launch it covers the window from its first frame (fading in, the app showed through
  // for a moment); asked for again from the menu, it fades in over the app.
  const [fade, setFade] = useState(false);
  useEffect(() => {
    // The first time only: quit halfway and it's back next launch. Seeing it again from Help
    // leaves the mark as it was, so a replay you leave never brings it back on its own.
    if (open && !wasDone(localStorage)) saveMark(localStorage, APP_VERSION, 'started');
  }, []);
  useEffect(() => {
    const show = (): void => {
      pickedHere.current = false;
      setStart('hello');
      setFade(true);
      setOpen(true);
    };
    document.addEventListener(SHOW_WELCOME, show);
    return () => document.removeEventListener(SHOW_WELCOME, show);
  }, []);
  return {
    open,
    start,
    fade,
    arrive,
    picked: () => {
      pickedHere.current = true;
    },
    close: (how) => {
      saveMark(localStorage, APP_VERSION, how);
      // Finished or skipped with no level picked: usage statistics are Off. Only a click shares (BLG-922).
      // A pick made here counts even if the daemon hasn't told the store yet: Off never follows it.
      const kept = levelOnLeave(telemetry, pickedHere.current);
      if (kept) void api.telemetry.choose(kept, 'onboarding').catch(() => undefined);
      void api.telemetry.mark('onboarding_done', how).catch(() => undefined);
      // A server has no app to say it's done: this browser does, for the next one that opens.
      if (webServed()) void api.web.welcomed(how).catch(() => undefined);
      clearPlace(localStorage);
      setOpen(false);
    },
  };
}

/** The dots under the steps between the welcome and the end: where you are, each past one a way back. */
function Progress({ step, steps, go }: { readonly step: Step; readonly steps: readonly Step[]; readonly go: (to: Step) => void }) {
  const at = stepIndex(step, steps);
  return (
    <div className={s.progress} role="group" aria-label="Steps">
      {steps.map((st, i) => (
        <button key={st} type="button" aria-current={st === step ? 'step' : undefined} aria-label={`Step ${i + 1} of ${steps.length}`} className={s.progressDot} data-past={i < at} disabled={i > at} onClick={() => go(st)}>
          {st === step ? <motion.span layoutId="progress-on" className={s.progressOn} transition={SPRING} /> : null}
        </button>
      ))}
    </div>
  );
}

/**
 * The first time Beluga opens: a welcome, how it works, your agent, how it looks, how much it asks,
 * how it reaches you, the macOS permissions, usage statistics, your first project. One idea and one main button a step; everything else has a good
 * default and waits in Settings. The beluga goes with you, from the sky to the wormhole
 * (Voyage.tsx, Drifters.tsx). A full window of its own over the app (which is already there
 * underneath, so finishing simply lifts this away).
 */
export function Onboarding({ start = 'hello', fade = false, onClose, onArrive, onPick }: { readonly start?: Step; readonly fade?: boolean; readonly onClose: (how: 'finished' | 'skipped') => void; readonly onArrive?: () => void; readonly onPick?: () => void }) {
  const { ui, client } = useBeluga();
  const api = useApi();
  const prefs = usePrefs();
  const projects = useApp((st) => st.projects.filter((p) => p.root).length);
  const loadingProjects = stillLoading(useProjectsState());
  const agentReady = useApp((st) => agentRows(st.runtimes, true).some((r) => r.state === 'ready'));
  // Usage statistics only in a build that can send them (BLG-922), the permissions only on a Mac.
  const share = useApp((st) => st.telemetry.available);
  const steps = stepsFor({ share, access: hasPermissions() });
  const still = (useReducedMotion() ?? false) || prefs.reduceMotion;
  const [step, setStep] = useState<Step>(start);
  // Kept as it goes: quitting halfway the first time brings you back to this step.
  useEffect(() => savePlace(localStorage, step), [step]);
  const [dir, setDir] = useState(1);
  // Out of the sky, the first time the welcome shows; coming back to it, everyone is in the water already.
  const [falling, setFalling] = useState(start === 'hello' && !still);
  // What the step tells the beluga behind it (guide.ts).
  const [cue, setCue] = useState<Cue>({});
  const [leaving, setLeaving] = useState<'finished' | 'skipped'>();
  // Finishing (not skipping) ends in the wormhole: through it, out into the light, onto the app.
  // When the warp began (performance.now()); the tunnel waits behind the last step until then.
  const [warpAt, setWarpAt] = useState<number>();
  const finale = warpAt !== undefined;
  // In the tunnel: the welcome behind it is gone (and its backdrop stops drawing).
  const [inside, setInside] = useState(false);
  // Out in the light: the tunnel clears to the app.
  const [out, setOut] = useState(false);
  const theme = prefs.appearance === 'system' ? (systemDark() ? 'dark' : 'light') : prefs.appearance;

  const go = (to: Step): void => {
    setDir(stepIndex(to) >= stepIndex(step) ? 1 : -1);
    setFalling(false);
    setCue({});
    setStep(to);
    void api.telemetry.mark('onboarding_step', to).catch(() => undefined);
  };
  const addProject = (): void => finish('finished', () => ui.patch({ addProject: true }));
  // On the last step, Return does what its main button does.
  const next = (): void => (step !== 'ready' ? go(stepBy(step, 1, steps)) : needsProject(projects, loadingProjects) ? addProject() : finish('finished'));
  // I Have an Account File (BLG-1346): signed in with it, the setup goes on from your agents.
  const accountFile = useSignInWithFile(() => go(afterAccountFile()));
  // I Already Use Beluga (BLG-1398): joined your devices from another Mac or PC, the setup goes on the same way.
  const [joining, setJoining] = useState(false);
  const back = (): void => go(stepBy(step, -1, steps));
  const exit = useRef<ReturnType<typeof setTimeout>>(undefined);
  const beats = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  // The wormhole's sound, readied once the last step has settled (so the click doesn't wait on it).
  const sound = useRef<Prepared>(undefined);
  useEffect(() => {
    if (step !== 'ready' || still) return;
    const t = setTimeout(() => (sound.current ??= prepareWormhole()), 1600);
    return () => clearTimeout(t);
  }, [step, still]);
  useEffect(() => () => sound.current?.discard(), []);
  useEffect(
    () => () => {
      clearTimeout(exit.current);
      beats.current.forEach(clearTimeout);
    },
    [],
  );
  const finish = (how: 'finished' | 'skipped', then?: () => void): void => {
    if (leaving) return;
    setLeaving(how);
    const travel = how === 'finished' && !still;
    if (travel) {
      setWarpAt(performance.now());
      (sound.current ?? prepareWormhole())?.play(WORMHOLE.whiteout, WORMHOLE_TOTAL);
      sound.current = undefined;
      beats.current = [
        setTimeout(() => setInside(true), WORMHOLE.enter * 1000),
        setTimeout(() => {
          setOut(true);
          onArrive?.();
        }, WORMHOLE.whiteout * 1000),
      ];
    }
    // Skipping: the window lifts away. Finishing: the wormhole, then the app underneath is
    // yours (and the next sheet opens on it).
    exit.current = setTimeout(
      () => {
        onClose(how);
        then?.();
      },
      // After a wormhole, only once the app has settled: taking the welcome down costs a frame or
      // two, which nobody sees once nothing is moving.
      still ? 0 : travel ? (WORMHOLE.whiteout + ARRIVE_S + 0.1) * 1000 : 650,
    );
  };

  // Return goes on, ⌘[ and ⌘] go back and forth; the arrow keys too, when you're not in a field
  // or a choice. Listened for first (capture), so the app's own keys underneath (⌘K, ⌘N…) wait.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.metaKey || e.ctrlKey) e.stopPropagation();
      if (leaving) return;
      // Settings opened over it (Set Up… on Your agents) has the keys to itself.
      if (e.target instanceof Element && !e.target.closest('[data-welcome]') && e.target !== document.body) return;
      const field = e.target instanceof HTMLElement && e.target.closest('input, textarea, [role="combobox"], [role="listbox"], [role="radiogroup"], [role="switch"]');
      const onButton = e.target instanceof HTMLButtonElement && !e.target.closest('[role="radiogroup"]');
      if (e.key === 'Enter' && !e.metaKey && !onButton && !(field && e.target instanceof HTMLTextAreaElement)) {
        e.preventDefault();
        next();
      } else if ((e.metaKey && e.key === ']') || (!field && e.key === 'ArrowRight')) {
        e.preventDefault();
        if (step !== 'ready') next();
      } else if ((e.metaKey && e.key === '[') || (!field && e.key === 'ArrowLeft')) {
        e.preventDefault();
        back();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const showNav = step !== 'hello' && step !== 'ready';
  // No agent to pick yet: signing in leads, going on is the quiet way out.
  const later = step === 'yourAgents' && !agentReady;
  return (
    <MotionConfig reducedMotion={still ? 'always' : 'never'}>
      <motion.div
        className={s.overlay}
        role="dialog"
        aria-modal="true"
        aria-label="Welcome to Beluga"
        data-welcome=""
        // On the last step the welcome goes see-through: the wormhole waits behind it.
        data-clear={step === 'ready' && !still ? '' : undefined}
        initial={fade && !still ? { opacity: 0 } : false}
        animate={finale ? { opacity: inside ? 0 : 1 } : leaving ? { opacity: 0, scale: 1.04, filter: 'blur(14px)' } : { opacity: 1, scale: 1, filter: 'blur(0px)' }}
        transition={finale ? { duration: 0.12 } : { duration: leaving ? 0.6 : 0.8, ease: EASE_OUT }}
      >
        <Voyage step={step} cue={cue} falling={falling} still={still} />
        <div className={s.titlebar} data-tauri-drag-region />
        {step !== 'ready' ? (
          <button type="button" className={s.skip} onClick={() => finish('skipped')}>
            Skip Setup
          </button>
        ) : null}

        <motion.main className={s.content} animate={finale ? { scale: 1.7, opacity: 0 } : { scale: 1, opacity: 1 }} transition={{ duration: WORMHOLE.enter, ease: [0.55, 0, 0.8, 0.3] }}>
          {/* Not initial={false}: that would also skip the first step's own entrance (the beluga leaping in). */}
          <GuideContext.Provider value={setCue}>
          <AnimatePresence mode="wait" custom={dir}>
            <motion.section
              key={step}
              // Focus comes into each step (unless a button in it took it), so Tab stays in here.
              ref={(el) => void (el && !el.contains(document.activeElement) && el.focus({ preventScroll: true }))}
              tabIndex={-1}
              className={s.page}
              custom={dir}
              variants={{
                enter: (d: number) => ({ opacity: 0, x: d * 48, filter: 'blur(10px)' }),
                center: { opacity: 1, x: 0, filter: 'blur(0px)' },
                exit: (d: number) => ({ opacity: 0, x: d * -48, filter: 'blur(10px)' }),
              }}
              initial="enter"
              animate="center"
              exit="exit"
              transition={{ duration: 0.45, ease: EASE_OUT }}
            >
              {step === 'hello' ? <Hello falling={falling} onStart={next} onJoin={() => setJoining(true)} /> : null}
              {step === 'how' ? <HowStep /> : null}
              {step === 'yourAgents' ? <AgentsStep /> : null}
              {step === 'look' ? <LookStep /> : null}
              {step === 'asks' ? <AsksStep /> : null}
              {step === 'reach' ? <ReachStep /> : null}
              {step === 'access' ? <AccessStep /> : null}
              {step === 'share' ? <ShareStep onPick={onPick} /> : null}
              {step === 'ready' ? <Ready projects={projects} loading={loadingProjects} onOpen={() => finish('finished')} onAddProject={addProject} /> : null}
            </motion.section>
          </AnimatePresence>
          </GuideContext.Provider>
        </motion.main>

        <AnimatePresence>
          {showNav ? (
            <motion.footer className={s.footer} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 16 }} transition={{ duration: 0.45, ease: EASE_OUT }}>
              <button type="button" className={s.navBack} onClick={back}>
                Back
              </button>
              <Progress step={step} steps={steps.filter((st) => st !== 'hello' && st !== 'ready')} go={go} />
              <motion.button type="button" className={s.navNext} data-quiet={later ? '' : undefined} onClick={next} whileTap={{ scale: 0.97 }}>
                {later ? 'Do This Later' : 'Continue'}
              </motion.button>
            </motion.footer>
          ) : null}
        </AnimatePresence>
      </motion.div>
      {/* Under the welcome while it waits; over the app once the welcome is gone. */}
      {step === 'ready' && !still ? (
        <>
          <Wormhole theme={theme} since={warpAt} out={out} />
          <Drifters pulled={finale} />
        </>
      ) : null}
      {accountFile.sheet}
      {joining ? (
        <JoinYourDevices
          onJoined={(by) => {
            setJoining(false);
            toast(client, `Added to your devices from ${by}.`, 'success');
            go(afterAccountFile());
          }}
          onAccountFile={() => {
            setJoining(false);
            void accountFile.start();
          }}
          onClose={() => setJoining(false)}
        />
      ) : null}
    </MotionConfig>
  );
}
