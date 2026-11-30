import { useEffect, useRef, useState } from 'react';
import { Avatar, Button } from '../../components/ui.js';
import { Select } from '../settings-controls.js';
import type { ShareCandidate } from './SharePicker.js';
import s from './sharing.module.css';

/** Asking their Beluga whether it could take this worktree: still asking, yes, or why not (BLG-614). */
type Check = 'checking' | { readonly ok: boolean; readonly why?: string };

/** Sending a worktree to someone (what Hand off was, BLG-967): who may, and whether their Mac has the repository. */
export interface TakeOver {
  readonly candidates: readonly ShareCandidate[];
  readonly check: (peerId: string) => Promise<{ ok: boolean; why?: string }>;
  readonly onTakeOver: (peerId: string) => void;
}

/**
 * The Share sheet's "Send them a copy" (BLG-1086): an action of its own, not a level in the menu.
 * Pick someone, Send: they get the branch, the chat and a handoff note now, and their agent carries
 * on. "Can fork" is the other way round: they copy it themselves, when they like. `focus`: opened
 * from /handoff or the palette, so the picker is where you start.
 */
export function SendCopy({ takeOver, focus }: { readonly takeOver: TakeOver; readonly focus?: boolean }) {
  const [who, setWho] = useState('');
  const [checks, setChecks] = useState<Readonly<Record<string, Check>>>({});
  const start = useRef<HTMLButtonElement>(null);
  const picked = takeOver.candidates.find((c) => c.peerId === who);
  const check = picked ? checks[picked.peerId] : undefined;
  useEffect(() => {
    if (!focus) return;
    start.current?.scrollIntoView({ block: 'nearest' });
    start.current?.focus();
  }, [focus]);
  useEffect(() => {
    if (!picked || picked.why || checks[picked.peerId]) return;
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
  }, [picked?.peerId]);
  if (!takeOver.candidates.length) return <div className={s.addNone}>No one to send it to yet: add a friend, or someone with their agent in your room.</div>;
  const why = picked?.why ?? (check && check !== 'checking' && !check.ok ? (check.why ?? `${picked?.name ?? 'They'} can’t take it`) : undefined);
  const blocked = !picked || Boolean(why) || check === 'checking';
  const send = (): void => {
    if (!picked || blocked) return;
    takeOver.onTakeOver(picked.peerId);
    setWho('');
  };
  const say =
    why ??
    (check === 'checking'
      ? `Checking ${picked?.name} has this repository…`
      : picked
        ? `${picked.name} gets a copy now: the latest branch, this chat and a handoff note. Their agent carries on, and you can follow along.`
        : 'They get a copy now, with a handoff note, and their agent carries on from there.');
  return (
    <div className={s.addWrap}>
      <div className={s.send}>
        <Select
          ref={start}
          label="Send a copy to"
          placeholder="Choose someone…"
          value={picked ? picked.peerId : ''}
          width="full"
          options={takeOver.candidates.map((c) => ({ value: c.peerId, label: c.name, icon: <Avatar name={c.name} id={c.peerId} size={16} />, ...(c.why ? { description: 'Needs a newer Beluga' } : c.detail ? { description: c.detail } : {}) }))}
          onChange={setWho}
        />
        <Button onClick={send} disabled={blocked}>
          Send
        </Button>
      </div>
      <p className={s.addWhy}>{say}</p>
    </div>
  );
}
