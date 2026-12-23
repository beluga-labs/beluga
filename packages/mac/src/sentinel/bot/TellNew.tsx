import { useState } from 'react';
import { IconButton } from '../../components/ui.js';
import { useMakeOne } from './make-one.js';
import s from './pod.module.css';

/** The way in: say what a new one should do, and it takes over in a chat of its own. `large`: the first visit's. */
export function TellNew({ projectId, large }: { projectId?: string; large?: boolean }) {
  const make = useMakeOne();
  const [words, setWords] = useState('');
  const [busy, setBusy] = useState(false);
  const send = (): void => {
    if (!words.trim() || busy) return;
    setBusy(true);
    void make(words, projectId).then((ok) => {
      setBusy(false);
      if (ok) setWords('');
    });
  };
  return (
    <div className={s.tell} data-large={large || undefined}>
      <textarea
        className={s.tellText}
        value={words}
        rows={1}
        placeholder={large ? 'Every morning, tell me what changed and what needs me first…' : 'Tell a new one what to do: “every Friday, sum up the week”…'}
        aria-label="What should a new sentinel do?"
        onChange={(e) => setWords(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
      />
      <IconButton size="small" icon="send" label="Make It" className={s.tellSend} disabled={!words.trim() || busy} onClick={send} />
    </div>
  );
}
