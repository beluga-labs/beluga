import { type MenuLevel, SECRETS_SWITCH, levelsFor } from '@beluga/shared/share-levels.js';
import { Avatar } from '../../components/ui.js';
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
 * "With secrets", beside "Can fork": the secrets ticked in What Forks Bring go with their forks.
 * `name`: whose row it is, so each switch says whom it's for.
 */
export function SecretsSwitch({ on, onChange, name }: { readonly on: boolean; readonly onChange: (on: boolean) => void; readonly name: string }) {
  return (
    <label className={s.secrets} title={SECRETS_SWITCH.detail}>
      <Switch on={on} onChange={onChange} label={`${SECRETS_SWITCH.label} for ${name}`} />
      <span aria-hidden>{SECRETS_SWITCH.short}</span>
    </label>
  );
}

/**
 * The share sheets' one way in (BLG-623, BLG-1086): pick a friend and they're in, able to chat.
 * What they can do is changed on their row, where it shows. `none`: why nobody can be added.
 */
export function SharePicker({ candidates, onAdd, none }: { readonly candidates: readonly ShareCandidate[]; readonly onAdd: (peerId: string) => void; readonly none: string }) {
  if (!candidates.length) return <div className={s.addNone}>{none}</div>;
  return (
    <Select
      label="Add a friend"
      placeholder="Add a friend…"
      value=""
      width="full"
      searchable={candidates.length > 6}
      options={candidates.map((c) => ({ value: c.peerId, label: c.name, icon: <Avatar name={c.name} id={c.peerId} size={16} />, ...(c.why ? { description: 'Needs a newer Beluga', disabled: true } : c.detail ? { description: c.detail } : {}) }))}
      onChange={onAdd}
    />
  );
}
