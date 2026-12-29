import { useRef, useState } from 'react';
import { STARTERS, presetOf, starterOf } from '../chat/fire-look.js';
import { Select } from '../components/Select.js';
import { useDocTheme } from '../components/markdown/use-doc-theme.js';
import { Preview } from '../dialogs/FireSettings.js';
import { type Before, TermPreview, before, importable, useTerminals, withImport } from '../dialogs/TerminalImport.js';
import { cmdReturn, returnName } from '../lib/os-words.js';
import { ACCENTS, type Accent, type UiPrefs, baseNow, getPrefs, pickTheme, setPrefs, usePrefs } from '../lib/prefs.js';
import { THEMES, themeFor } from '../lib/themes.js';
import { Rise, Words } from './fx.js';
import { useGuide } from './guide.js';
import { Choice, Dots, Line } from './parts.js';
import s from './onboarding.module.css';

const LOOKS: ReadonlyArray<{ readonly value: UiPrefs['appearance']; readonly label: string }> = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
];
/** Beluga's own terminal, among the ones to bring a look from. */
const OWN = 'beluga';

const title = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/**
 * Make it yours: every look in one small card, and beside it a chat that shows each pick at once (the
 * window, the sky and the guide's hat change too). All of it is Settings › Appearance, General and
 * Terminal; another terminal's look (BLG-212) is offered only when one is found here.
 */
export function LookStep() {
  const prefs = usePrefs();
  const base = useDocTheme();
  const theme = themeFor(base, prefs);
  const fire = starterOf(prefs.maxFire);
  const terminals = importable(useTerminals().found);
  // What the terminal looked like when the step opened: each pick goes over this, and Beluga's puts it back.
  const was = useRef<Before>(before(getPrefs()));
  const [from, setFrom] = useState(() => prefs.termTheme?.from ?? OWN);
  // The guide's word on the last pick.
  const [said, setSaid] = useState('Dress me up!');
  useGuide({ says: said, cheer: said });

  const accents = (Object.keys(ACCENTS) as Accent[]).filter((a) => a !== 'theme' || themeFor(baseNow(prefs), prefs).accent);
  const accentName = (a: Accent): string => (a === 'system' ? 'System' : a === 'theme' ? theme.name : title(a));
  const burn = (id: string): void => {
    const next = { ...getPrefs().maxFire, ...STARTERS.find((x) => x.id === id)!.set };
    setPrefs({ maxFire: { ...next, preset: presetOf(next) } });
    setSaid(id === 'none' ? 'Nice and cool.' : 'Toasty!');
  };
  const bring = (name: string): void => {
    const found = terminals.find((f) => f.name === name);
    setFrom(name);
    setPrefs(found ? withImport({ ...getPrefs(), ...was.current }, found) : { ...was.current, termTheme: null });
    setSaid('Feels like home.');
  };
  return (
    <div className={s.split} data-look="">
      <div className={s.splitText}>
        <h2 className={s.title}>
          <Words text="Make it yours." />
        </h2>
        <Rise delay={0.15} className={s.card}>
          <Line label="Look">
            <Choice
              label="Look"
              value={prefs.appearance}
              options={LOOKS}
              onChange={(appearance) => {
                setPrefs({ appearance });
                setSaid(appearance === 'light' ? 'Good morning!' : appearance === 'dark' ? 'Good night!' : 'I go with the sun.');
              }}
            />
          </Line>
          <Line label="Theme" detail={theme.name}>
            <Dots
              label="Theme"
              value={theme.id}
              options={THEMES.filter((t) => t.base === base).map((t) => ({ value: t.id, label: t.name, background: t.colors.bg, dot: t.accent ?? t.colors.text2 }))}
              onChange={(id) => {
                pickTheme(id);
                setSaid('Ooh, lovely.');
              }}
            />
          </Line>
          <Line label="Accent" detail={accentName(prefs.accent)}>
            <Dots
              label="Accent"
              value={prefs.accent}
              options={accents.map((a) => ({ value: a, label: accentName(a), background: a === 'system' ? 'conic-gradient(#3b82f6, #8b5cf6, #e11d48, #d97706, #059669, #3b82f6)' : ACCENTS[a] }))}
              onChange={(a) => {
                setPrefs({ accent: a as Accent });
                setSaid('New hat!');
              }}
            />
          </Line>
          <Line label="Fire" detail="On Max effort">
            <Choice label="Fire" value={fire} options={STARTERS.map((x) => ({ value: x.id, label: x.name }))} onChange={burn} />
          </Line>
          <Line label="Send with">
            <Choice
              label="Send with"
              value={prefs.sendWith}
              options={[
                { value: 'enter', label: returnName() },
                { value: 'cmd-enter', label: cmdReturn(' ') },
              ]}
              onChange={(sendWith) => setPrefs({ sendWith })}
            />
          </Line>
          {terminals.length ? (
            <Line label="Terminal">
              <Select label="Terminal look" value={terminals.some((x) => x.name === from) ? from : OWN} onChange={bring} options={[{ value: OWN, label: 'Beluga’s own look' }, ...terminals.map((x) => ({ value: x.name, label: `Like ${x.name}` }))]} />
            </Line>
          ) : null}
        </Rise>
      </div>
      <Rise delay={0.2} y={18} className={s.splitScene}>
        <div className={s.try}>
          <div className={s.tryChat}>
            <span className={s.tryAsk}>Add a dark mode to the settings page</span>
            <span className={s.tryAnswer}>Dark mode is ready. Want to take a look?</span>
          </div>
          <Preview look={prefs.maxFire} room={104} className={s.tryBox!} />
          <span className={s.tryKeys}>{prefs.sendWith === 'enter' ? `Shift+${returnName()} makes a new line.` : `${returnName()} makes a new line.`}</span>
          {terminals.length ? (
            <div className={s.tryTerminal}>
              <TermPreview prefs={prefs} compact />
            </div>
          ) : null}
        </div>
      </Rise>
    </div>
  );
}
