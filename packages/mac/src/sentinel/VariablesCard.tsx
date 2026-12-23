import { type ClipboardEvent, type FormEvent, type KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';
import type { Sentinel } from '@beluga/core/sentinel/model.js';
import { type SentinelEnvNames, envKeyProblem, parseEnvText } from '@beluga/shared/env-vars.js';
import { Icon } from '../components/Icon.js';
import { openSheet } from '../lib/sheets.js';
import { useSentinelActions } from './use-sentinel.js';
import s from './variables-card.module.css';

/**
 * The variables a sentinel holds itself (docs/sentinel-bots.md): a name and a hidden value a row,
 * and one quiet row to add another. Values go in and never come back out. Plain rows: what is
 * around them is the page's.
 */
export function VariablesCard({ item }: { readonly item: Sentinel }) {
  const { api, act } = useSentinelActions();
  const [names, setNames] = useState<SentinelEnvNames>();
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    let alive = true;
    setNames(undefined);
    setAdding(false);
    api.envGet(item.id).then(
      (got) => alive && setNames(got),
      () => alive && setNames({ own: [], yours: [] }),
    );
    return () => {
      alive = false;
    };
  }, [api, item.id, item.projectId]);
  const save = useCallback(
    async (key: string, value: string | null): Promise<boolean> => {
      const next = await act(() => api.envSet(item.id, key, value));
      if (next) setNames(next);
      return next !== undefined;
    },
    [act, api, item.id],
  );
  const remove = (key: string): void =>
    openSheet({
      kind: 'confirm',
      title: `Remove ${key}?`,
      message: 'What it runs stops getting it. Beluga forgets the value, so keep a copy if you need one.',
      confirm: 'Remove',
      destructive: true,
      run: () => void save(key, null),
    });
  if (!names) return null;
  if (names.livesOn) return <p className={s.line}>I live on {names.livesOn} and use the variables there. An admin sets them on the factory’s page.</p>;
  return (
    <div className={s.root} data-testid="sentinel-variables">
      <p className={s.line} title={alsoNames(names)}>
        {alsoWords(names)}
      </p>
      {names.own.length ? (
        <ul className={s.rows}>
          {names.own.map((key) => (
            <li key={key} className={s.row}>
              <span className={s.name} title={key}>
                {key}
              </span>
              <span className={s.value} aria-label="Hidden value">
                ••••••••
              </span>
              <button type="button" className={s.remove} aria-label={`Remove ${key}`} title="Remove" onClick={() => remove(key)}>
                <Icon name="trash" size={13} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {adding ? (
        <AddRow taken={names.own} save={save} close={() => setAdding(false)} />
      ) : (
        <button type="button" className={s.add} onClick={() => setAdding(true)}>
          <Icon name="plus" size={12} />
          Add a Variable
        </button>
      )}
    </div>
  );
}

/** A name and its value, saved together. A pasted NAME=value fills both. */
function AddRow({ taken, save, close }: { readonly taken: readonly string[]; readonly save: (key: string, value: string) => Promise<boolean>; readonly close: () => void }) {
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const valueInput = useRef<HTMLInputElement>(null);
  const name = key.trim();
  const problem = name ? envKeyProblem(name) : undefined;
  const submit = (e: FormEvent): void => {
    e.preventDefault();
    if (!name || problem || !value || busy) return;
    setBusy(true);
    void save(name, value).then((ok) => {
      setBusy(false);
      if (ok) close();
    });
  };
  const pasted = (e: ClipboardEvent<HTMLInputElement>): void => {
    const [first] = parseEnvText(e.clipboardData.getData('text')).vars;
    if (!first?.value) return;
    e.preventDefault();
    setKey(first.key);
    setValue(first.value);
    valueInput.current?.focus();
  };
  const keys = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    close();
  };
  return (
    <form className={s.form} onSubmit={submit} onKeyDown={keys}>
      <div className={s.fields}>
        <input className={s.keyInput} value={key} onChange={(e) => setKey(e.target.value)} onPaste={pasted} placeholder="API_KEY" aria-label="Name" aria-invalid={Boolean(problem)} autoFocus autoComplete="off" autoCapitalize="off" spellCheck={false} />
        <input ref={valueInput} className={s.valueInput} type="password" value={value} onChange={(e) => setValue(e.target.value)} placeholder="Value" aria-label="Value" autoComplete="new-password" spellCheck={false} />
      </div>
      <div className={s.foot}>
        <span className={s.hint} role={problem ? 'alert' : undefined}>
          {problem ?? (taken.includes(name) ? `Takes the place of the ${name} I have` : 'Stays on this computer, hidden. I use it by its name.')}
        </span>
        <button type="button" className={s.quiet} onClick={close}>
          Cancel
        </button>
        <button type="submit" className={s.save} disabled={!name || Boolean(problem) || !value || busy}>
          Add
        </button>
      </div>
    </form>
  );
}

const count = (n: number): string => `${n} variable${n === 1 ? '' : 's'}`;

/** What it has without any of its own, in one line. */
function alsoWords({ project, yours }: SentinelEnvNames): string {
  if (project?.keys.length) return `I have ${project.name}’s ${count(project.keys.length)} too${yours.length ? ', and yours' : ''}.`;
  if (yours.length) return `I have your ${count(yours.length)} too.`;
  return project ? `I get ${project.name}’s variables too, when it has some.` : 'I get your variables too, when you add some in Settings.';
}

/** Their names, for the line's tooltip. */
const alsoNames = ({ project, yours }: SentinelEnvNames): string | undefined => [...new Set([...(project?.keys ?? []), ...yours])].slice(0, 40).join(', ') || undefined;
