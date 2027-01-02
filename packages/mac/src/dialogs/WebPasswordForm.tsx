import { type FormEvent, useEffect, useRef, useState } from 'react';
import type { BelugaClient } from '@beluga/ipc/client.js';
import { Button, IconButton } from '../components/ui.js';
import s from './settings.module.css';
import w from './web-password.module.css';

interface WebPasswordFormProps {
  readonly api: BelugaClient['api']['web'];
  readonly changing: boolean;
  /** What saving goes on with ("Save and Open the Link"). */
  readonly saveLabel?: string;
  readonly onSaved: () => void;
  readonly onCancel: () => void;
}

/** Settings › Advanced › Web access › Password: one field, a strong one to take, Save. What's wrong with it is said under it. */
export function WebPasswordForm({ api, changing, saveLabel = 'Save', onSaved, onCancel }: WebPasswordFormProps) {
  const [value, setValue] = useState('');
  const [shown, setShown] = useState(false);
  const [suggested, setSuggested] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);

  const fail = (err: unknown): void => setError(err instanceof Error ? err.message : String(err));
  const save = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy || !value) return;
    setBusy(true);
    setError(undefined);
    try {
      await api['password.set'](value);
      onSaved();
    } catch (err) {
      fail(err);
      setBusy(false);
    }
  };
  const suggest = (): void => {
    setError(undefined);
    api['password.suggest']().then((next) => {
      setValue(next);
      setShown(true);
      setSuggested(true);
      field.current?.focus();
    }, fail);
  };

  return (
    <form className={w.form} onSubmit={(e) => void save(e)}>
      <label className={w.label} htmlFor="web-password">
        {changing ? 'New password' : 'Password for browsers'}
      </label>
      <div className={w.line}>
        <input
          id="web-password"
          ref={field}
          className={`${s.text} ${w.field}`}
          type={shown ? 'text' : 'password'}
          value={value}
          autoComplete="new-password"
          spellCheck={false}
          maxLength={200}
          aria-describedby="web-password-note"
          aria-invalid={Boolean(error)}
          onChange={(e) => {
            setValue(e.target.value);
            setSuggested(false);
            setError(undefined);
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            e.stopPropagation();
            onCancel();
          }}
        />
        <IconButton icon={shown ? 'eyeOff' : 'eye'} label={shown ? 'Hide the password' : 'Show the password'} onClick={() => setShown(!shown)} />
        <Button size="small" variant="quiet" type="button" onClick={suggest}>
          Suggest One
        </Button>
      </div>
      <div id="web-password-note" className={error ? w.error : w.note} role={error ? 'alert' : undefined}>
        {error ?? (suggested ? 'Save it in your password manager now: Beluga keeps only a scrambled form and can’t show it again.' : 'At least 10 characters. Use one you use nowhere else.')}
      </div>
      <div className={s.endpointBar}>
        <Button type="button" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={busy || !value}>
          {busy ? 'Saving…' : saveLabel}
        </Button>
      </div>
    </form>
  );
}
