import { Icon } from '../../components/Icon.js';
import type { RunSummary } from '@beluga/core/sentinel/model.js';
import { livesWords, runningWords, sharedWords } from '@beluga/core/friend-share/whale-model.js';
import { Dot } from '../../components/ui.js';
import { PersonAvatar } from '../../network/Avatars.js';
import s from './friend.module.css';
import { useShareOf } from './use-whales.js';

/** On a whale's card and page: the friend who has it too, with where it runs when you point at it. `full`: in words, where there is room. */
export function FriendTag({ id, full }: { id: string; full?: boolean }) {
  const share = useShareOf(id);
  if (!share) return null;
  return (
    <span className={s.tag} data-shared={share.name} data-full={full || undefined} title={`${sharedWords(share)}. ${livesWords(share)}`}>
      <PersonAvatar name={share.name} id={share.peerId} size={15} />
      {share.runningThere ? <Dot tone="claude" live /> : <Icon name="people" size={11} />}
      <span>{full ? (share.runningThere ? runningWords(share) : sharedWords(share)) : share.offered ? `${share.name}?` : share.name}</span>
    </span>
  );
}

/** On a whale's row in the sidebar: shared, and with whom when you point at it. */
export function FriendMark({ id }: { id: string }) {
  const share = useShareOf(id);
  if (!share) return null;
  const words = share.runningThere ? runningWords(share) : sharedWords(share);
  return (
    <span className={s.mark} role="img" title={words} aria-label={words} data-shared-mark={share.name}>
      {share.runningThere ? <Dot tone="claude" live /> : <PersonAvatar name={share.name} id={share.peerId} size={14} />}
    </span>
  );
}

/** Beside a report: the friend's computer ran it. */
export const RanBy = ({ run }: { run: Pick<RunSummary, 'ranBy'> | undefined }) =>
  run?.ranBy ? (
    <span className={s.ranBy} data-ran-by={run.ranBy.name}>
      <Icon name="laptop" size={11} />
      {run.ranBy.name}’s computer ran this
    </span>
  ) : null;
