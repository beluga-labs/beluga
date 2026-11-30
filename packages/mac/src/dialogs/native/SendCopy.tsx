import { useEffect, useState } from 'react';
import { Icon } from '../../components/Icon.js';
import { Avatar, Button, cx } from '../../components/ui.js';
import { Sheet } from './parts.js';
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

/** Asks each picked person's Mac once whether it could take the worktree, and keeps the answers. */
function useChecks(takeOver: TakeOver, peerId: string | undefined, skip: boolean): Readonly<Record<string, Check>> {
  const [checks, setChecks] = useState<Readonly<Record<string, Check>>>({});
  useEffect(() => {
    if (!peerId || skip || checks[peerId]) return;
    let live = true;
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
  }, [peerId]);
  return checks;
}

/**
 * Send a copy (BLG-967, BLG-1086): the Share sheet's other page, one choice and one button. Pick
 * who, Send: they get the branch, the chat and a handoff note, and their agent carries on. "Can
 * fork" is the other way round: they copy it themselves, when they like.
 */
export function SendCopySheet({ name, takeOver, back, close }: { readonly name: string; readonly takeOver: TakeOver; readonly back: () => void; readonly close: () => void }) {
  const [who, setWho] = useState('');
  const picked = takeOver.candidates.find((c) => c.peerId === who);
  const checks = useChecks(takeOver, picked?.peerId, Boolean(picked?.why));
  const check = picked ? checks[picked.peerId] : undefined;
  const why = picked?.why ?? (check && check !== 'checking' && !check.ok ? (check.why ?? `${picked?.name ?? 'They'} can’t take it`) : undefined);
  const blocked = !picked || Boolean(why) || check === 'checking';
  const send = (): void => {
    if (!picked || blocked) return;
    takeOver.onTakeOver(picked.peerId);
  };
  return (
    <Sheet
      title={`Send a copy of “${name}”`}
      subtitle="Their agent carries on with it on their computer. You can follow along."
      icon="send"
      close={close}
      onReturn={send}
      footer={
        <>
          <Button variant="quiet" icon="back" onClick={back}>
            Back
          </Button>
          <Button variant="primary" icon="send" onClick={send} disabled={blocked}>
            {picked ? `Send to ${picked.name}` : 'Send'}
          </Button>
        </>
      }
    >
      {takeOver.candidates.length ? (
        <div className={s.list} role="radiogroup" aria-label="Send a copy to">
          {takeOver.candidates.map((c) => {
            const on = c.peerId === who;
            const line = on && check === 'checking' ? 'Checking their Mac…' : on && why ? why : c.why ? 'Needs a newer Beluga' : c.detail;
            return (
              <button key={c.peerId} type="button" role="radio" aria-checked={on} disabled={Boolean(c.why)} className={cx(s.item, s.pick, on && s.picked)} onClick={() => setWho(c.peerId)}>
                <Avatar name={c.name} id={c.peerId} size={24} />
                <span className={s.itemText}>
                  <span className={s.itemTitle}>{c.name}</span>
                  {line ? <span className={cx(s.itemDetail, on && why && s.itemWarn)}>{line}</span> : null}
                </span>
                {on ? <Icon name="check" size={13} className={s.pickMark} /> : null}
              </button>
            );
          })}
        </div>
      ) : (
        <div className={s.empty}>No one to send it to yet. Add a friend, or have someone join your room with their agent.</div>
      )}
      <p className={s.sendWhat}>They get the latest branch, this chat and a handoff note.</p>
    </Sheet>
  );
}
