import { useEffect, useState } from 'react';
import { type MenuLevel, SECRETS_SWITCH, type ShareLevel, levelsFor, withSecrets } from '@beluga/shared/share-levels.js';
import { Checkbox } from '../../components/Alert.js';
import type { SelectEntry } from '../../components/Select.js';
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

/** What the add row offers: see, chat, fork, or (a worktree, BLG-967) send them a copy now, for their agent to carry on. */
type Level = MenuLevel | 'takeover';

/**
 * The handoff (BLG-967), set apart from what they can do: "Can fork" lets them copy it when they
 * like, this sends them the copy now and their agent carries on from there.
 */
const SEND_COPY: SelectEntry<Level> = { section: 'Or, right now', options: [{ value: 'takeover', label: 'Send them a copy', description: 'Their agent carries on from there' }] };

/** Asking their Beluga whether it could take this worktree: still asking, yes, or why not (BLG-614). */
type Check = 'checking' | { readonly ok: boolean; readonly why?: string };

/** Share's "take it over" (what Hand off was): who may, and whether their Mac has the repository. */
export interface TakeOver {
  readonly candidates: readonly ShareCandidate[];
  readonly check: (peerId: string) => Promise<{ ok: boolean; why?: string }>;
  readonly onTakeOver: (peerId: string) => void;
}

interface SharePickerProps {
  readonly candidates: readonly ShareCandidate[];
  /** `note`: also have your agent write a handoff note for them. */
  readonly onShare: (peerId: string, level: ShareLevel, note: boolean) => void;
  /** Offer "Can fork" and its secrets switch (a worktree or a project with a folder). */
  readonly forks?: boolean;
  readonly none: string;
  /** A worktree can also be taken over; left out for a chat or a whole project. */
  readonly takeOver?: TakeOver;
  /** Open on "Send them a copy" (from /handoff, or the palette). */
  readonly startTakingOver?: boolean;
  /** Offer "Write a handoff note" (a workspace's sheet, not a project's). */
  readonly canNote?: boolean;
}

/**
 * The share sheets' add row (BLG-623): pick one of your friends who doesn't have it yet, pick what
 * they can do, Share. "Can fork" has a switch for the secrets. For a worktree, "Send them a copy"
 * hands it to them instead (BLG-967), and a handoff note can come with any of them. Who already has it is listed under it, each with their level.
 */
export function SharePicker({ candidates, onShare, none, takeOver, startTakingOver, canNote, forks = false }: SharePickerProps) {
  const LEVELS: ReadonlyArray<SelectEntry<Level>> = levelsFor(forks);
  const [who, setWho] = useState('');
  const [level, setLevel] = useState<Level>(startTakingOver && takeOver ? 'takeover' : 'contribute');
  const [note, setNote] = useState(false);
  const [secrets, setSecrets] = useState(false);
  const [checks, setChecks] = useState<Readonly<Record<string, Check>>>({});
  const taking = level === 'takeover' && Boolean(takeOver);
  const list = taking ? (takeOver?.candidates ?? []) : candidates;
  const picked = list.find((c) => c.peerId === who);
  const check = picked && taking ? checks[picked.peerId] : undefined;
  useEffect(() => {
    if (!taking || !picked || picked.why || checks[picked.peerId] || !takeOver) return;
    let live = true;
    const peerId = picked.peerId;
    setChecks((c) => ({ ...c, [peerId]: 'checking' }));
    void takeOver
      .check(peerId)
      .then((r) => r, () => ({ ok: true }))
      .then((r) => live && setChecks((c) => ({ ...c, [peerId]: r })));
    return () => {
      live = false;
    };
    // Asked once per person while the sheet is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taking, picked?.peerId]);
  if (!list.length && !candidates.length) return <div className={s.addNone}>{none}</div>;
  const why = picked?.why ?? (check && check !== 'checking' && !check.ok ? (check.why ?? `${picked?.name ?? 'They'} can’t take it`) : undefined);
  const blocked = !picked || Boolean(why) || check === 'checking';
  const go = (): void => {
    if (!picked || blocked) return;
    if (taking) takeOver?.onTakeOver(picked.peerId);
    else onShare(picked.peerId, withSecrets(level as MenuLevel, secrets), canNote === true && note);
    setWho('');
  };
  const say = why ?? (check === 'checking' ? `Checking ${picked?.name} has this repository…` : taking && picked ? `${picked.name} gets a copy now: the latest branch, this chat and a note. Their agent carries on, and you can follow along.` : undefined);
  return (
    <div className={s.addWrap}>
      <div className={s.add}>
        <Select
          label="Friend to share with"
          placeholder="Choose a friend…"
          value={picked ? picked.peerId : ''}
          width="full"
          options={list.map((c) => ({ value: c.peerId, label: c.name, icon: <Avatar name={c.name} id={c.peerId} size={16} />, ...(c.why ? { description: 'Needs a newer Beluga' } : c.detail ? { description: c.detail } : {}) }))}
          onChange={setWho}
        />
        <Select<Level> label="What they can do" value={level} options={takeOver ? [...LEVELS, SEND_COPY] : LEVELS} onChange={setLevel} />
        <Button variant={taking ? 'primary' : undefined} onClick={go} disabled={blocked}>
          {taking ? 'Send' : 'Share'}
        </Button>
      </div>
      {say ? <p className={s.addWhy}>{say}</p> : null}
      {level === 'fork' ? (
        <div className={s.addNote}>
          <SecretsSwitch on={secrets} onChange={setSecrets} />
          <p className={s.addWhy}>{SECRETS_SWITCH.detail}</p>
        </div>
      ) : null}
      {canNote || taking ? (
        <div className={s.addNote}>
          <Checkbox
            checked={taking || note}
            disabled={taking}
            onChange={setNote}
            label="Write a handoff note"
            detail={taking ? 'Always written when you send them a copy' : 'Your agent sums up where it stands and what’s left, in the chat and as HANDOFF.md in Scratch'}
          />
        </div>
      ) : null}
    </div>
  );
}
