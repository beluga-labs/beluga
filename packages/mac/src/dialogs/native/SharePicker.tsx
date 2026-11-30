import { useState } from 'react';
import { type MenuLevel, SECRETS_SWITCH, type ShareLevel, levelsFor, withSecrets } from '@beluga/shared/share-levels.js';
import { Checkbox } from '../../components/Alert.js';
import { Avatar, Button } from '../../components/ui.js';
import { Select, Switch } from '../settings-controls.js';
import s from './sharing.module.css';

/** A friend you could share with: why not yet, when their Beluga can't take it. */
export interface ShareCandidate {
  readonly peerId: string;
  readonly name: string;
  readonly why?: string;
  /** Under their name in the list: where they are ("In your room", "Friend · offline: it waits for them"). */
  readonly detail?: string;
}

/** What a row's pop-up says: a level as its menu shows it, or no access. Secrets are its switch. */
export type Access = MenuLevel | 'none';

/**
 * What someone you share with can do, as a row's pop-up offers it (BLG-1019): see, chat, fork
 * (`forks`: where there's a project to fork and they're a friend over the network), or remove them.
 */
export const accessOptions = (forks: boolean): ReadonlyArray<{ value: Access; label: string; description?: string }> => [...levelsFor(forks), { value: 'none', label: 'Remove access' }];

/**
 * "Include secrets", beside "Can fork": the secrets ticked in What Forks Bring go with their forks.
 * `name`: whose row it is, so each switch says whom it's for.
 */
export function SecretsSwitch({ on, onChange, name }: { readonly on: boolean; readonly onChange: (on: boolean) => void; readonly name?: string }) {
  return (
    <label className={s.secrets} title={SECRETS_SWITCH.detail}>
      <Switch on={on} onChange={onChange} label={name ? `${SECRETS_SWITCH.label} for ${name}` : SECRETS_SWITCH.label} />
      <span aria-hidden>{SECRETS_SWITCH.label}</span>
    </label>
  );
}

interface SharePickerProps {
  readonly candidates: readonly ShareCandidate[];
  /** `note`: also have your agent write a handoff note for them. */
  readonly onShare: (peerId: string, level: ShareLevel, note: boolean) => void;
  /** Offer "Can fork" and its secrets switch (a worktree or a project with a folder). */
  readonly forks?: boolean;
  readonly none: string;
  /** Offer "Write a handoff note" (a workspace's sheet, not a project's). */
  readonly canNote?: boolean;
}

/**
 * The share sheets' add row (BLG-623): pick one of your friends who doesn't have it yet, pick what
 * they can do, Share. "Can fork" has a switch for the secrets, and a handoff note can come with any
 * of them. Who already has it is listed under it, each with their level. Sending a worktree to
 * someone is its own action, beside this one (SendCopy, BLG-1086).
 */
export function SharePicker({ candidates, onShare, none, canNote, forks = false }: SharePickerProps) {
  const [who, setWho] = useState('');
  const [level, setLevel] = useState<MenuLevel>('contribute');
  const [note, setNote] = useState(false);
  const [secrets, setSecrets] = useState(false);
  const picked = candidates.find((c) => c.peerId === who);
  if (!candidates.length) return <div className={s.addNone}>{none}</div>;
  const share = (): void => {
    if (!picked || picked.why) return;
    onShare(picked.peerId, withSecrets(level, secrets), canNote === true && note);
    setWho('');
  };
  return (
    <div className={s.addWrap}>
      <div className={s.add}>
        <Select
          label="Friend to share with"
          placeholder="Choose a friend…"
          value={picked ? picked.peerId : ''}
          width="full"
          options={candidates.map((c) => ({ value: c.peerId, label: c.name, icon: <Avatar name={c.name} id={c.peerId} size={16} />, ...(c.why ? { description: 'Needs a newer Beluga' } : c.detail ? { description: c.detail } : {}) }))}
          onChange={setWho}
        />
        <Select<MenuLevel> label="What they can do" value={level} options={levelsFor(forks)} onChange={setLevel} />
        <Button onClick={share} disabled={!picked || Boolean(picked.why)}>
          Share
        </Button>
      </div>
      {picked?.why ? <p className={s.addWhy}>{picked.why}</p> : null}
      {level === 'fork' ? (
        <div className={s.addNote}>
          <SecretsSwitch on={secrets} onChange={setSecrets} />
          <p className={s.addWhy}>{SECRETS_SWITCH.detail}</p>
        </div>
      ) : null}
      {canNote ? (
        <div className={s.addNote}>
          <Checkbox checked={note} onChange={setNote} label="Write a handoff note" detail="Your agent sums up where it stands and what’s left, in the chat and as HANDOFF.md in Scratch" />
        </div>
      ) : null}
    </div>
  );
}
