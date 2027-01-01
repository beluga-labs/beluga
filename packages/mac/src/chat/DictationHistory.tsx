import * as Dialog from '@radix-ui/react-dialog';
import { Command } from 'cmdk';
import { useRef, useState } from 'react';
import { Icon } from '../components/Icon.js';
import { Kbd, Tip } from '../components/ui.js';
import { useBeluga } from '../lib/beluga.js';
import { copyText } from '../lib/copy.js';
import { closeHistorySheet, forgetDictation, type HistoryOpen, useDictationHistory, useHistorySheet } from '../lib/dictation-history.js';
import { type Dictated, findDictated } from '../lib/dictation-history-model.js';
import { thisComputer } from '../lib/os-words.js';
import { usePrefs } from '../lib/prefs.js';
import { chordLabel, primaryKey } from '../lib/shortcuts-model.js';
import { keptFor } from '../voicepill/history-words.js';
import { fullDate, timeAgo } from '../views/history/history-model.js';
import p from '../dialogs/palette.module.css';
import s from './dictation-history.module.css';

/**
 * Your past dictations, over Beluga's window (Settings › Voice › History): find one, and it goes where
 * you were typing, or on the clipboard. Over other apps the pill shows them (voicepill/HistoryCard.tsx).
 */
export function DictationHistory() {
  const open = useHistorySheet();
  const on = usePrefs().voiceHistory;
  return open && on ? <Sheet spot={open.spot} /> : null;
}

function Sheet({ spot }: HistoryOpen) {
  const { ui, client } = useBeluga();
  const all = useDictationHistory();
  const keep = usePrefs().voiceHistoryKeep;
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  const [copied, setCopied] = useState<string | undefined>();
  /** Put in once the sheet has let go of the keyboard. */
  const picked = useRef<string | undefined>(undefined);
  const found = findDictated(all, query);
  const copy = (e: Dictated, then?: () => void): void =>
    void copyText(e.text).then(
      () => (setCopied(e.id), then?.()),
      () => client.store.dispatch({ type: 'toast', text: 'Couldn’t copy that', level: 'warn' }),
    );
  const pick = (e: Dictated): void => {
    if (!spot) return copy(e, closeHistorySheet);
    picked.current = e.text;
    closeHistorySheet();
  };
  const pasteIt = (ev: Event): void => {
    const words = picked.current;
    picked.current = undefined;
    if (words === undefined || !spot) return;
    ev.preventDefault();
    if (spot.put(words)) return;
    void copyText(words).then(
      () => client.store.dispatch({ type: 'toast', text: 'That text field is gone, so it’s on the clipboard', level: 'info' }),
      () => client.store.dispatch({ type: 'toast', text: 'Couldn’t paste that', level: 'warn' }),
    );
  };
  return (
    <Dialog.Root open onOpenChange={(v) => (v ? undefined : closeHistorySheet())}>
      <Dialog.Portal>
        <Dialog.Overlay className={p.overlay} />
        <Dialog.Content
          className={p.palette}
          aria-describedby={undefined}
          onCloseAutoFocus={pasteIt}
          onKeyDown={(e) => {
            // Words marked in the search field copy as ever.
            if (!primaryKey(e.nativeEvent) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'c' || (e.target instanceof HTMLInputElement && e.target.selectionStart !== e.target.selectionEnd)) return;
            const its = found.find((x) => x.id === selected);
            if (!its) return;
            e.preventDefault();
            copy(its);
          }}
        >
          <Dialog.Title className="visually-hidden">Dictation history</Dialog.Title>
          <Command label="Dictation history" loop shouldFilter={false} value={selected} onValueChange={setSelected}>
            <div className={p.inputRow}>
              <Icon name="mic" size={15} />
              <Command.Input className={p.input} autoFocus value={query} onValueChange={setQuery} placeholder="Find something you said" />
            </div>
            <Command.List className={p.list}>
              {found.length ? null : <div className={p.empty}>{all.length ? 'Nothing you said has that in it' : 'Nothing here yet. What you dictate from now on shows here.'}</div>}
              {found.map((e) => (
                <Command.Item key={e.id} value={e.id} className={s.item} onSelect={() => pick(e)}>
                  <span className={s.text} translate="no">
                    {e.text}
                  </span>
                  <span className={s.side}>
                    <time className={s.when} title={fullDate(e.at)}>
                      {copied === e.id ? 'Copied' : timeAgo(e.at)}
                    </time>
                    <span className={s.does} onClick={(ev) => ev.stopPropagation()}>
                      <Tip label="Copy">
                        <button type="button" tabIndex={-1} aria-label="Copy" onClick={() => copy(e)}>
                          <Icon name={copied === e.id ? 'check' : 'copy'} size={13} />
                        </button>
                      </Tip>
                      <Tip label="Delete">
                        <button type="button" tabIndex={-1} aria-label="Delete" onClick={() => forgetDictation(e.id)}>
                          <Icon name="trash" size={13} />
                        </button>
                      </Tip>
                    </span>
                  </span>
                </Command.Item>
              ))}
            </Command.List>
            <div className={s.foot}>
              <button
                type="button"
                onClick={() => {
                  closeHistorySheet();
                  ui.patch({ settings: 'voice' });
                }}
              >
                {keptFor(keep, thisComputer())}
              </button>
              <span>
                <Kbd>↩</Kbd> {spot ? 'Paste' : 'Copy'}
              </span>
              {spot ? (
                <span>
                  <Kbd>{chordLabel('Cmd+C')}</Kbd> Copy
                </span>
              ) : null}
            </div>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
