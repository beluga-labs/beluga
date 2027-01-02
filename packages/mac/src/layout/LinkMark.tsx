import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Icon } from '../components/Icon.js';
import { Button, IconButton, cx } from '../components/ui.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { servedVersion, webServed } from '../lib/boot.js';
import { useOutbox, wordsOf } from '../lib/outbox.js';
import { computerWord } from '../lib/os-words.js';
import s from './link-mark.module.css';

/** A drop shorter than this isn't worth a word: most are over before you'd read it. */
const SHOW_AFTER_MS = 1_500;
/** How often it looks whether an update can be loaded now. */
const LOOK_EVERY_MS = 2_000;

const clock = (at: number): string => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** You're writing something: a reload would take it. */
function writing(): boolean {
  const el = document.activeElement;
  const boxes = [...document.querySelectorAll<HTMLTextAreaElement>('textarea:not(.xterm-helper-textarea)')];
  return boxes.some((b) => b.value.trim() !== '') || (el instanceof HTMLInputElement && el.value !== '') || (el instanceof HTMLElement && el.isContentEditable);
}

/**
 * A browser whose computer can't be reached now: a small mark over the page, which stays as it was. It says how old
 * what you see is, and what you wrote that waits to go. After Beluga was updated on the computer, the page loads the new
 * version by itself, unless you're writing. Nothing in the app.
 */
export function LinkMark() {
  return webServed() ? <Mark /> : null;
}

function Mark() {
  const { client } = useBeluga();
  const link = useSyncExternalStore(
    (l) => client.onLink(l),
    () => client.link,
  );
  const { box, list } = useOutbox(client);
  const [open, setOpen] = useState(false);
  const away = link.state === 'away';
  const since = away ? link.since : undefined;
  const [late, setLate] = useState(false);
  useEffect(() => {
    setLate(false);
    if (since === undefined) return;
    const timer = setTimeout(() => setLate(true), Math.max(0, SHOW_AFTER_MS - (Date.now() - since)));
    return () => clearTimeout(timer);
  }, [since]);

  const mine = servedVersion();
  const updated = !away && mine !== undefined && client.daemonVersion !== mine;
  useEffect(() => {
    if (!updated) return;
    const look = (): void => void (writing() || client.waiting.length ? undefined : location.reload());
    look();
    const timer = setInterval(look, LOOK_EVERY_MS);
    return () => clearInterval(timer);
  }, [updated, client]);

  const yours = list.filter((u) => !u.goes);
  const shown = (away && late) || updated || yours.length > 0;
  const going = list.length - yours.length;
  const said = away ? (link.trying && navigator.onLine ? 'Reconnecting…' : `Offline · as of ${clock(link.asOf)}`) : updated ? 'Update ready' : yours.length === 1 ? 'A message may not have arrived' : `${yours.length} messages may not have arrived`;
  useEffect(() => {
    if (!list.length) setOpen(false);
  }, [list.length]);

  // As it fades, it still says what it said.
  const last = useRef(said);
  if (shown) last.current = said;
  const words = last.current;
  // Right under the page's header, one row or two (a phone's chat), so it covers none of its buttons.
  const place = useRef<HTMLDivElement>(null);
  const view = useApp((st) => st.view);
  useLayoutEffect(() => {
    if (!shown) return;
    const header = document.querySelector('[data-region="center"] header')?.getBoundingClientRect();
    if (header && header.height > 0) place.current?.style.setProperty('--link-top', `${Math.round(header.bottom)}px`);
  }, [shown, view]);

  return (
    <div ref={place} className={s.place} data-shown={shown || undefined} inert={!shown}>
      <div className={s.mark} role="status">
        <span className={cx(s.dot, away && link.trying && s.trying)} aria-hidden="true" />
        <span>{words}</span>
        {away && going ? <span className={s.more}>{going === 1 ? '1 message waiting' : `${going} messages waiting`}</span> : null}
        {updated ? (
          <button type="button" className={s.act} onClick={() => location.reload()}>
            Reload
          </button>
        ) : null}
        {list.length ? (
          <button type="button" className={s.act} aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Hide' : 'Show'}
          </button>
        ) : null}
      </div>
      {open && list.length ? (
        <ul className={s.list} aria-label="Messages that haven’t gone">
          {list.map((u) => (
            <li key={u.key} className={s.item}>
              <span className={s.words}>{wordsOf(u)}</span>
              {u.goes ? (
                <span className={s.note}>
                  <Icon name="clock" size={11} />
                  Goes once your {computerWord()} can be reached
                </span>
              ) : (
                <span className={s.note}>
                  <span className={s.noteText}>Written at {clock(u.at)}. Look whether it arrived first.</span>
                  <Button size="small" onClick={() => box?.send(u)}>
                    Send
                  </Button>
                  <IconButton size="small" icon="x" label="Forget this message" onClick={() => box?.drop(u)} />
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
