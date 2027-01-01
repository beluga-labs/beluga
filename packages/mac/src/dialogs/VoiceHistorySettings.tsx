import { ShortcutField } from '../components/ShortcutField.js';
import { Button } from '../components/ui.js';
import { inApp } from '../lib/boot.js';
import { DEFAULT_HISTORY_SHORTCUT, forgetAllDictations, HISTORY_ID, useDictationHistory } from '../lib/dictation-history.js';
import { KEEP_DAYS } from '../lib/dictation-history-model.js';
import { thisComputer } from '../lib/os-words.js';
import { setPrefs, usePrefs } from '../lib/prefs.js';
import { ownersOf } from '../lib/shortcut-owners.js';
import { chordOfAccel } from '../lib/shortcuts-model.js';
import { showUndo } from '../lib/undo.js';
import { KEEP_LABELS } from '../voicepill/history-words.js';
import { Group, Row, Select, Switch } from './settings-controls.js';

/** On, its keys are its own only when nothing else took them while it was off. */
function turn(on: boolean, shortcut: string): void {
  const chord = on && shortcut ? chordOfAccel(shortcut) : undefined;
  setPrefs({ voiceHistory: on, ...(chord && ownersOf(HISTORY_ID, chord).length ? { voiceHistoryShortcut: '' } : {}) });
}

/** Settings › Voice › History: past dictations, off until you turn them on, how long they stay and what opens them. */
export function VoiceHistorySettings() {
  const prefs = usePrefs();
  const kept = useDictationHistory().length;
  return (
    <Group title="History">
      <Row
        label="Keep what you dictate"
        detail={
          prefs.voiceHistory
            ? `The words stay on ${thisComputer()}, also the ones you discard. The sound is never kept.`
            : 'Find past dictations, and copy or paste them again. Nothing is kept while this is off.'
        }
      >
        <Switch label="Keep what you dictate" on={prefs.voiceHistory} onChange={(on) => turn(on, prefs.voiceHistoryShortcut)} />
      </Row>
      {prefs.voiceHistory ? (
        <>
          <Row label="Keep for" detail="Older ones are deleted by themselves. The newest 500 are kept at most.">
            <Select label="Keep for" value={String(prefs.voiceHistoryKeep)} onChange={(v) => setPrefs({ voiceHistoryKeep: KEEP_DAYS.find((d) => String(d) === v)! })} options={KEEP_DAYS.map((d) => ({ value: String(d), label: KEEP_LABELS[d] }))} />
          </Row>
          <Row label="Open it with" detail={`${inApp() && prefs.voiceAnyApp ? 'Works from any app.' : 'Works in Beluga.'} The clock beside the message box while you speak opens it too, and so does History after esc.`}>
            <ShortcutField id={HISTORY_ID} label="Dictation history" value={prefs.voiceHistoryShortcut} usual={DEFAULT_HISTORY_SHORTCUT} onChange={(voiceHistoryShortcut) => setPrefs({ voiceHistoryShortcut })} />
          </Row>
        </>
      ) : null}
      {kept ? (
        <Row label="Kept now" detail={kept === 1 ? '1 dictation' : `${kept} dictations`}>
          <Button onClick={() => showUndo('Deleted your dictation history', forgetAllDictations(), { bar: true })}>Delete All</Button>
        </Row>
      ) : null}
    </Group>
  );
}
