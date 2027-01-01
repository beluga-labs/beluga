import { useEffect, useRef } from 'react';
import { Icon } from '../components/Icon.js';
import { cx } from '../components/ui.js';
import { currentSheet } from '../lib/sheets.js';
import { primaryKey } from '../lib/shortcuts-model.js';
import t from '../tasks/tasks.module.css';
import s from './issues.module.css';

/** The search box in the bar of Issues and Pull Requests: ⌘F goes to it, Esc empties and leaves it. */
export function FindBox({ value, onChange, onEnter, placeholder, label }: { value: string; onChange: (words: string) => void; onEnter?: () => void; placeholder: string; label: string }) {
  const find = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || currentSheet() || !primaryKey(e) || e.key.toLowerCase() !== 'f') return;
      e.preventDefault();
      find.current?.focus();
      find.current?.select();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  return (
    <label className={cx(t.find, s.find)}>
      <Icon name="search" size={12} />
      <input
        ref={find}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={label}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onEnter?.();
          if (e.key === 'Escape') (onChange(''), e.currentTarget.blur());
        }}
      />
      {value ? (
        <button type="button" className={t.findClear} aria-label="Clear the search" onClick={() => onChange('')}>
          <Icon name="x" size={10} />
        </button>
      ) : null}
    </label>
  );
}
