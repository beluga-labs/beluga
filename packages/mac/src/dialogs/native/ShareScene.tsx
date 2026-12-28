import type { ReactNode } from 'react';
import type { WhaleDef } from '@beluga/core/sentinel/whale-def.js';
import { cx } from '../../components/ui.js';
import { Creature, coatStyle } from '../../sentinel/bot/Creature.js';
import { Water } from '../../sentinel/bot/Water.js';
import { useDark } from '../../lib/use-dark.js';
import s from './share-scene.module.css';

/**
 * What sharing does, as a picture (ShareWhaleSheet.tsx): your water and your friend's. Mirrored, it is one
 * sea and both read the same words. Cloned, the seas are apart, the other whale has a colour of its own,
 * and what it says is for your friend only.
 */
export function ShareScene({ how, mine, theirs, said, friend, face }: { how: 'clone' | 'mirror'; mine: WhaleDef['look']; theirs: WhaleDef['look']; /** What yours said last. */ said: string; friend: string; face?: ReactNode }) {
  const dark = useDark();
  if (how === 'mirror') {
    return (
      <div className={cx(s.scene, s.one)} style={coatStyle(mine.tint, dark)} role="img" aria-label={`One whale: you and ${friend} read the same reports, made with your accounts`}>
        <Says who="You">{said}</Says>
        <Says who={friend} face={face}>
          {said}
        </Says>
        <Swims look={mine} data="One whale, with your accounts and your data" />
      </div>
    );
  }
  return (
    <div className={s.scene} role="img" aria-label={`Two whales: yours, and one of ${friend}’s own with their accounts. Nobody sees the other’s reports`}>
      <div className={s.side} style={coatStyle(mine.tint, dark)}>
        <Says who="You">{said}</Says>
        <Swims look={mine} data="Your accounts, your data" />
      </div>
      <div className={cx(s.side, s.arrives)} style={coatStyle(theirs.tint, dark)}>
        <Says who={friend} face={face}>
          <Unread />
        </Says>
        <Swims look={theirs} data="Their accounts, their data" />
      </div>
    </div>
  );
}

const Says = ({ who, face, children }: { who: string; face?: ReactNode; children: ReactNode }) => (
  <div className={s.reads} aria-hidden="true">
    <span className={s.who}>
      {face}
      <strong>{who}</strong>
    </span>
    <span className={s.says}>{children}</span>
  </div>
);

const Swims = ({ look, data }: { look: WhaleDef['look']; data: string }) => (
  <>
    <span className={s.whale} aria-hidden="true">
      <Creature bot={look} mood="happy" size={92} still />
    </span>
    <Water className={s.water} />
    <span className={s.data} aria-hidden="true">
      {data}
    </span>
  </>
);

/** Words nobody but their owner reads. */
const Unread = () => (
  <span className={s.unread}>
    <i />
    <i />
  </span>
);
