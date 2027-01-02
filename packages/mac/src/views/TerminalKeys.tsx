import { useEffect, useRef } from 'react';
import { Icon, type IconName } from '../components/Icon.js';
import { cx } from '../components/ui.js';
import s from './terminal-keys.module.css';

/**
 * The keys a phone's keyboard doesn't have, under a terminal on a phone: Esc, Tab, Ctrl (lit until the next key uses
 * it), the arrows (held, they repeat) and the shell's signs. They fire as they're touched, and never take the focus
 * from the terminal, so the keyboard stays as it is. The phone app has the same row (companion/components/KeyBar.tsx).
 */

const REPEAT_AFTER_MS = 380;
const REPEAT_MS = 55;

interface KeyDef {
  readonly name: string;
  readonly send: string;
  readonly text?: string;
  readonly icon?: IconName;
  readonly repeat?: boolean;
}

const BEFORE: readonly KeyDef[] = [
  { name: 'Escape', text: 'esc', send: '\x1b' },
  { name: 'Tab', text: 'tab', send: '\t' },
];
const AFTER: readonly KeyDef[] = [
  { name: 'Up', icon: 'chevronUp', send: '\x1b[A', repeat: true },
  { name: 'Down', icon: 'chevronDown', send: '\x1b[B', repeat: true },
  { name: 'Left', icon: 'back', send: '\x1b[D', repeat: true },
  { name: 'Right', icon: 'forward', send: '\x1b[C', repeat: true },
  { name: 'Interrupt', text: '^C', send: '\x03' },
  { name: 'Slash', text: '/', send: '/' },
  { name: 'Dash', text: '-', send: '-' },
  { name: 'Pipe', text: '|', send: '|' },
  { name: 'Tilde', text: '~', send: '~' },
];

/** What a key is with Ctrl held: a letter's control code, else the key itself. */
export const withCtrl = (data: string): string => (/^[a-z@[\\\]^_]$/i.test(data) ? String.fromCharCode(data.toUpperCase().charCodeAt(0) & 0x1f) : data);

function Key({ def, onSend }: { readonly def: KeyDef; readonly onSend: (data: string) => void }) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stop = (): void => clearTimeout(timer.current);
  useEffect(() => stop, []);
  const fire = (): void => onSend(def.send);
  const again = (): void => {
    fire();
    timer.current = setTimeout(again, REPEAT_MS);
  };
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={def.name}
      className={s.key}
      onPointerDown={(e) => {
        // The finger may be swiping the row: a repeat waits, a plain key goes on release (onClick).
        if (!def.repeat) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        fire();
        timer.current = setTimeout(again, REPEAT_AFTER_MS);
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      // The terminal keeps the focus, so the keyboard doesn't go away.
      onMouseDown={(e) => e.preventDefault()}
      // A screen reader's press has no pointer: it comes as a click with no detail.
      onClick={(e) => (!def.repeat || e.detail === 0 ? fire() : undefined)}
    >
      {def.icon ? <Icon name={def.icon} size={14} /> : def.text}
    </button>
  );
}

export function TerminalKeys({ ctrl, onCtrl, onSend }: { readonly ctrl: boolean; readonly onCtrl: () => void; readonly onSend: (data: string) => void }) {
  return (
    <div className={s.keys} role="toolbar" aria-label="Terminal keys">
      {BEFORE.map((k) => (
        <Key key={k.name} def={k} onSend={onSend} />
      ))}
      <button type="button" tabIndex={-1} aria-label="Control" aria-pressed={ctrl} className={cx(s.key, ctrl && s.on)} onMouseDown={(e) => e.preventDefault()} onClick={onCtrl}>
        ctrl
      </button>
      {AFTER.map((k) => (
        <Key key={k.name} def={k} onSend={onSend} />
      ))}
    </div>
  );
}
